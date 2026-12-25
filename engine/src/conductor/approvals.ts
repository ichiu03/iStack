// What became of the changes the user approved: how long they looked at each before their yes, and which
// were undone or fixed later. From what the ticket store, the ledger and the engine's mirror already hold;
// what that misses is in docs/architecture.md, "Review time and approvals".
import type { Approvals, ApprovedWrong, ReportWindow, Ticket } from "../api.ts";
import { foldAttempts, type LedgerLine, rowRepo } from "../ledger/ledger.ts";
import type { Commit } from "./history.ts";
import type { LookRow } from "./look-rows.ts";
import type { TicketStore } from "./store.ts";

const DAY_MS = 86_400_000;
/** How long after a yes a fix or an undo still counts against it. */
const LATER_MS = 30 * DAY_MS;

/** A pull request that went in on the user's word: they merged it, or gave it the label it needed. */
interface Approved {
  number: number;
  pr: number;
  /** When the store saw it merged, in ms. */
  at: number;
}

export interface ApprovalsSource {
  store: TicketStore;
  repo: string;
  /** iStack's own repo, whose ledger rows name none; `repo` when left out. */
  own?: string;
  /** The ledger's lines, of whatever repo. */
  lines: LedgerLine[];
  /** The default branch's commits since `since`; null when they can't be read. */
  history: (since: Date) => Promise<Commit[] | null>;
}

/** Whether a merge was the user's: iStack made no merge of it, or only once they had labelled it. */
function theirs(store: TicketStore, repo: string, pr: number, looks: LookRow[]): boolean {
  if (store.merge(repo, pr)?.state !== "merged") return true;
  return looks.some((look) => look.pr === pr && look.waits === "label");
}

/** Every one there has been, first to last. */
function allApproved(store: TicketStore, repo: string, looks: LookRow[]): Approved[] {
  const merged = store.moves(repo, null, "9999").filter(({ state }) => state === "merged");
  const all = merged.flatMap(({ number, at }): Approved[] => {
    const runs = store.attempts(repo, number).filter((run) => run.started_at <= at);
    const pr = runs.findLast((run) => run.pr !== null)?.pr;
    return pr && theirs(store, repo, pr, looks) ? [{ number, pr, at: Date.parse(at) }] : [];
  });
  return [...new Map(all.map((one) => [one.pr, one])).values()];
}

/** The time the user looked at the ticket before this yes, and after the one before it. */
function lookedMs(one: Approved, all: Approved[], looks: LookRow[]): number {
  const before = all.filter(({ number, at }) => number === one.number && at < one.at);
  const from = Math.max(0, ...before.map(({ at }) => at));
  const last = !all.some(({ number, at }) => number === one.number && at > one.at);
  return looks
    .filter(({ number }) => number === one.number)
    .filter(({ at }) => Date.parse(at) > from && (last || Date.parse(at) <= one.at))
    .reduce((sum, { ms }) => sum + ms, 0);
}

/** Whether `text` names the ticket or its pull request: "#12", or a link to it. */
const names = (text: string, { number, pr }: Approved) =>
  new RegExp(`(?:#|/(?:issues|pull)/)(?:${number}|${pr})(?!\\d)`).test(text);

const within = (at: number, one: Approved) => at > one.at && at <= one.at + LATER_MS;

const REVERT = /^revert\b/i;
const FIX = /^(?:revert|fix(?:e[sd])?|bugfix|hotfix)\b/i;

/** The later commit that took it out again, or null. */
function undoneBy(one: Approved, own: Commit | undefined, later: Commit[]): Commit | undefined {
  return later.find(({ title, message, over }) => {
    if (!REVERT.test(title)) return false;
    return names(message, one) || (own && (over.has(own) || message.includes(own.sha)));
  });
}

/** Everything `one` is judged by. */
interface Later {
  store: TicketStore;
  repo: string;
  /** The repo's own. */
  lines: LedgerLine[];
  tickets: Ticket[];
  commits: Commit[];
}

/** That it was undone, by what iStack itself noted or by the branch's own commits; else null. */
function undone(one: Approved, { store, repo, lines, commits }: Later): ApprovedWrong | null {
  const { number, pr } = one;
  const own = commits.find((commit) => commit.pr === pr);
  const by = undoneBy(one, own, laterThan(one, own, commits));
  if (by) return { number, how: "undone", by: by.pr };
  const marked = foldAttempts(lines).some((row) => row.pr === pr && row.outcome === "reverted");
  const watched = store.undoneMerges({ repo, number }).find((merge) => merge.pr === pr);
  if (!marked && !watched) return null;
  return { number, how: "undone", by: watched?.undo_pr ?? null };
}

/** The commits made after its own, in the time that counts. */
const laterThan = (one: Approved, own: Commit | undefined, commits: Commit[]) =>
  commits.filter((commit) => {
    // Its own commit is older than the store's word that it merged, and so may be what came next.
    const from = own ? { ...one, at: Math.min(one.at, own.at) } : one;
    return commit !== own && commit.pr !== one.pr && within(commit.at, from);
  });

/** That a fix of it went in, or a ticket that names it was filed; else null. */
function fixed(one: Approved, { store, repo, tickets, commits }: Later): ApprovedWrong | null {
  const { number, pr } = one;
  const filed = tickets.find(
    (ticket) =>
      ticket.number !== number &&
      within(Date.parse(ticket.filed_at), one) &&
      names(`${ticket.title}\n${store.body(repo, ticket.number)?.text ?? ""}`, one),
  );
  if (filed) return { number, how: "fixed", by: filed.number };
  const own = commits.find((commit) => commit.pr === pr);
  const fix = laterThan(one, own, commits).find((commit) => {
    const ticket = commit.pr === null ? undefined : store.ticketOfPr(repo, commit.pr);
    if (ticket?.number === number) return false;
    if (ticket?.type !== "bugfix" && !FIX.test(commit.title)) return false;
    return names(commit.message, one) || (own !== undefined && commit.over.has(own));
  });
  return fix ? { number, how: "fixed", by: fix.pr } : null;
}

/** Those the user approved in the window up to `now`; undefined when there are none. */
export async function approvals(
  { store, repo, own = repo, lines: rows, history }: ApprovalsSource,
  window: ReportWindow,
  now: Date,
): Promise<Approvals | undefined> {
  const looks = store.looks(repo);
  const all = allApproved(store, repo, looks);
  const from = window === "all" ? 0 : now.getTime() - Number.parseInt(window, 10) * DAY_MS;
  const shown = all.filter(({ at }) => at >= from);
  const [first] = shown;
  if (!first) return undefined;
  // Its commit may be days older than the store's word of it: the engine was off when it merged.
  const commits = await history(new Date(first.at - LATER_MS));
  const tickets = store.tickets().filter((ticket) => ticket.repo === repo);
  const { repo: of } = rowRepo(repo, own);
  const lines = rows.filter((line) => line.repo === of);
  const later: Later = { store, repo, lines, tickets, commits: commits ?? [] };
  const times = shown.map((one) => lookedMs(one, all, looks)).filter((ms) => ms > 0);
  const sum = times.reduce((total, ms) => total + ms, 0);
  return {
    ...{ approved: shown.length, looked: times.length },
    minutes: times.length ? sum / times.length / 60_000 : null,
    wrong: shown.flatMap((one) => undone(one, later) ?? fixed(one, later) ?? []),
    ...(commits === null && { no_history: true as const }),
  };
}
