// The catch-up report (api.ts, CatchUp): what happened since the user last read one, and where the
// project stands, from the store and one look at GitHub for the PRs that wait on the user. Plain code:
// no model is asked, so it costs nothing. Made only when asked for. See docs/architecture.md,
// "Catch-up report".
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import {
  type Attempt,
  type AutoMergeSetting,
  type Board,
  type BoardTicket,
  type CatchUp,
  type CatchUpMerged,
  type CatchUpReason,
  type CatchUpShipped,
  type CatchUpStopped,
  type CatchUpTicket,
  type CatchUpWaiting,
  type CatchUpWorking,
  modelName,
  type RoutedTicket,
  type RunOutcome,
  type TicketKey,
} from "../api.ts";
import type { Gh } from "../gh.ts";
import { readRunLimits } from "../registry.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import { plainNames, readBoard } from "./board.ts";
import { dayStart } from "./dispatch.ts";
import { ghProblem } from "./gh-problem.ts";
import { autoMergeSetting, type Readiness, readiness } from "./merges.ts";
import type { RoutingInput } from "./route.ts";
import { findSecret } from "./secrets.ts";
import type { TicketStore } from "./store.ts";

export interface CatchUpDeps {
  repo: string;
  gh: Gh;
  input: RoutingInput;
  registryFile: string;
  settingsFile: string;
  now: () => Date;
  /** How long to wait for GitHub in all; GITHUB_MS by default. */
  githubMs?: number;
}

/** How long a report waits for GitHub: less as the app quits. */
const GITHUB_MS: Record<CatchUpReason, number> = { requested: 30_000, session_end: 5_000 };
const NOT_READ = "GitHub couldn't be read in time, so some of this is as iStack last saw it.";

/** An absolute path on this Mac, or one from the home folder; never part of a link. */
const LOCAL_PATH =
  /(?<![\w:/.~])(?:~|\/(?:Users|home|private|var|tmp|opt|usr|etc|Library|Applications|Volumes))\/[^\s"'`;,)]+/g;

/** Text for the user: no path of this Mac, nothing that looks like a secret, and gh's errors in words. */
function scrub(text: string): string {
  if (text.startsWith("Command failed")) return ghProblem(new Error(text)).why;
  const secret = findSecret(text);
  if (secret) return `(hidden: it holds what looks like ${secret})`;
  return text.replaceAll(homedir(), "~").replace(LOCAL_PATH, "a local file");
}

/** `scrub` on all of a report's text but its links. */
const scrubbed = <T>(report: T): T =>
  JSON.parse(JSON.stringify(report), (name, value) =>
    typeof value === "string" && !name.endsWith("link") ? scrub(value) : value,
  );

const count = (n: number, one: string, more = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : more}`] : [];

/** Everything the report's parts are read with, once GitHub has been. */
interface Reading {
  store: TicketStore;
  input: RoutingInput;
  board: Board;
  tickets: RoutedTicket[];
  since: string | null;
  until: string;
  auto: AutoMergeSetting;
  /** What GitHub showed of the PRs that may wait on the user, by ticket. */
  live: Map<number, Readiness>;
}

function about(
  store: TicketStore,
  { repo, number, title }: TicketKey & { title: string },
): CatchUpTicket {
  const pr = prOf(store, { repo, number });
  const site = `https://github.com/${repo}`;
  return {
    ...{ number, title: plain(title), link: `${site}/issues/${number}` },
    ...{ pr, pr_link: pr === null ? null : `${site}/pull/${pr}` },
  };
}

/** What the engine merged a PR by, if it did: also one the review watch saw merged first. */
function proofOf(store: TicketStore, repo: string, pr: number | null) {
  const row = pr === null ? undefined : store.merge(repo, pr);
  return row?.state === "waiting" ? null : (row?.proof ?? null);
}

/** The tickets merged in the period: by the engine, with what it went by, and by the user. */
function shipped({ store, board, tickets, since, until }: Reading) {
  const merged: CatchUpMerged[] = [];
  const byUser: CatchUpShipped[] = [];
  const moves = store.moves(board.repo, since, until).filter((one) => one.state === "merged");
  for (const { number, at } of moves) {
    const ticket = tickets.find((one) => one.number === number);
    if (!ticket) continue;
    const entry = { ...about(store, ticket), at };
    const proof = proofOf(store, board.repo, entry.pr);
    if (proof) merged.push({ ...entry, risk: ticket.risk, ...proof });
    else byUser.push(entry);
  }
  return { merged, shipped: byUser };
}

/** The tickets sent to the user in the period that are still with them. */
function stopped({ store, board, since, until }: Reading): CatchUpStopped[] {
  const moves = store.moves(board.repo, since, until).filter((one) => one.state === "needs_user");
  return board.tickets.flatMap((ticket) => {
    const at = moves.findLast((one) => one.number === ticket.number)?.at;
    if (ticket.state !== "needs_user" || !at) return [];
    return [{ ...about(store, ticket), at, why: whyStopped(ticket) }];
  });
}

const whyStopped = ({ reason }: BoardTicket) => reason ?? "it was sent to you, with no reason kept";

const FAILED: readonly RunOutcome[] = ["failed", "killed", "orphaned", "unstarted"];

/** The runs that ended in the period, oldest first, each with its ticket. */
function ended({ store, tickets, since, until }: Reading) {
  const runs = tickets.flatMap((ticket) =>
    store.attempts(ticket.repo, ticket.number).flatMap((run) => {
      const at = run.ended_at;
      return at && at > (since ?? "") && at <= until ? [{ ticket, run, at }] : [];
    }),
  );
  return runs.sort((a, b) => a.at.localeCompare(b.at));
}

function whyFailed({ reason }: Attempt, { route }: RoutedTicket, input: RoutingInput): string {
  const why = reason ?? "it ended without saying why";
  return plain(route ? plainNames(why, route, input) : why);
}

/** Whether a ticket's PR is finished and the user's to look at: by what GitHub shows, if it was read. */
function finished(ticket: BoardTicket, live: Readiness | undefined): boolean {
  if (ticket.state !== "in_review") return false;
  const ready = ticket.category === "ready";
  if (live && live.state !== "OPEN") return false;
  // With reviews off no review makes it done: CI's result does (ticketCategory).
  return live && !ticket.run?.ci ? live.page.done : ready;
}

/** Why the engine hasn't merged a PR that is ready for the user. */
function notMerged(reading: Reading, { number, pr }: BoardTicket): string {
  const { store, board, auto, live } = reading;
  const now = live.get(number);
  if (now?.label) return `Not merged: ${now.why}.`;
  if (auto.auto_merge === "off")
    return "Merging by itself is off, so it waits for you to merge it.";
  if (auto.held) return auto.held;
  if (now)
    return now.why ? `Not merged: ${now.why}.` : "It passed everything: iStack merges it next.";
  const kept = pr === null ? undefined : store.merge(board.repo, pr)?.why;
  return kept ? `Not merged: ${kept}.` : "iStack hasn't checked it on GitHub yet.";
}

/** Why a finished PR is the user's to look at. */
function whyCheck({ run }: BoardTicket): string {
  if (run?.review?.done || !run?.ci) return "Its checks and its review passed.";
  return run.ci.passed
    ? "CI passed. Nobody reviewed it: automatic reviews are off."
    : "CI failed. Nobody reviewed it: automatic reviews are off.";
}

/** A ticket whose PR is finished: for the user to check, or to label. */
function toCheck(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const label = reading.live.get(ticket.number)?.label === true;
  return {
    ...about(reading.store, ticket),
    for: label ? "label" : "check",
    why: label
      ? "It changes existing tests. Only you can add the tests-approved label."
      : whyCheck(ticket),
    not_merged: notMerged(reading, ticket),
  };
}

function waiting(reading: Reading): CatchUpWaiting[] {
  const { store, board, live } = reading;
  return board.tickets.flatMap((ticket): CatchUpWaiting[] => {
    if (finished(ticket, live.get(ticket.number))) return [toCheck(reading, ticket)];
    if (ticket.category !== "needs_yes") return [];
    const entry = { ...about(store, ticket), not_merged: null };
    return ticket.state === "needs_user"
      ? [{ ...entry, for: "stopped", why: whyStopped(ticket) }]
      : [{ ...entry, for: "yes", why: ticket.waiting?.why ?? "It waits for your yes." }];
  });
}

/** Where an approved ticket is. */
function starting({ start }: BoardTicket): string {
  if (!start) return "Approved. It starts when you press Run.";
  return start.why ? `Approved. Waiting: ${scrub(start.why)}.` : "Approved. It is about to start.";
}

/** Where a PR in review that isn't finished is. */
function reviewing({ run }: BoardTicket, live: Readiness | undefined): string {
  if (live && live.state !== "OPEN") {
    return `Its PR is ${live.state.toLowerCase()} on GitHub; iStack is about to note it.`;
  }
  const { review = null, review_wait = null } = run ?? {};
  if (review?.verdict === "ship") {
    const reasons = (live?.page.reasons ?? review.notes).join("; ");
    return `Its review passed, but it isn't ready: ${reasons || "the done check hasn't run yet"}.`;
  }
  if (review) return "Its PR is being reviewed.";
  return review_wait
    ? `Its PR's review waits: ${scrub(review_wait)}.`
    : "Its PR waits for CI and a review.";
}

function doing(ticket: BoardTicket, live: Readiness | undefined): string {
  if (ticket.state === "running") return "A run is going.";
  return ticket.state === "approved" ? starting(ticket) : reviewing(ticket, live);
}

function working({ store, board, live }: Reading): CatchUpWorking[] {
  return board.tickets.flatMap((ticket) => {
    const now = live.get(ticket.number);
    const going = ticket.category === "working" || ticket.category === "ready";
    if (!going || finished(ticket, now)) return [];
    const model = ticket.run?.model ?? ticket.model;
    return [{ ...about(store, ticket), model, doing: doing(ticket, now) }];
  });
}

/** Resolves to `work`'s answer, or null when it fails or the time is up. */
const inTime = <T>(work: Promise<T>, up: Promise<null>): Promise<T | null> =>
  Promise.race([work.catch(() => null), up]);

/** The PRs in review something has finished on, so they may wait on the user: their tickets. */
const finishedOn = (store: TicketStore, repo: string): TicketKey[] =>
  store.tickets().filter(({ repo: of, number, state }) => {
    if (of !== repo || state !== "in_review" || prOf(store, { repo, number }) === null)
      return false;
    const reviewed = store.latestReview(repo, number)?.verdict === "ship";
    return reviewed || store.ciResult(repo, number) !== null;
  });

/** What GitHub shows now of those PRs, for as long as there is time: one at a time, as each asks a lot. */
async function look(store: TicketStore, { repo, gh }: CatchUpDeps, ms: number) {
  const live = new Map<number, Readiness>();
  let late = false;
  let over = () => {};
  const up = new Promise<null>((done) => {
    over = () => done(null);
  });
  const timer = setTimeout(() => {
    late = true;
    over();
  }, ms);
  const all = finishedOn(store, repo);
  for (const { number } of all) {
    if (late) break;
    const pr = prOf(store, { repo, number }) as number;
    const now = await inTime(readiness(store, gh, { repo, number }, pr), up);
    if (now) live.set(number, now);
  }
  clearTimeout(timer);
  return { live, stale: live.size < all.length ? NOT_READ : null };
}

type Parts = Pick<CatchUp, "merged" | "shipped" | "stopped" | "failed" | "waiting" | "working">;

/** The report's one line. */
function summed(parts: Parts, usd: number, { empty, first }: { empty: boolean; first: boolean }) {
  const { merged, shipped: byUser, waiting: yours, working: going } = parts;
  const now = [
    ...count(yours.length, "waits for you", "wait for you"),
    ...count(going.length, "in progress", "in progress"),
  ];
  if (empty) {
    const nothing = first ? "Nothing has happened yet" : "Nothing happened since your last report";
    return `${[nothing, ...now].join("; ")}.`;
  }
  const happened = [
    ...count(merged.length, "merged by iStack", "merged by iStack"),
    ...count(byUser.length, "merged by you", "merged by you"),
    ...count(parts.stopped.length, "stopped", "stopped"),
    ...count(parts.failed.length, "run failed", "runs failed"),
  ];
  const news = happened.length ? happened : ["Nothing shipped, stopped or failed"];
  return `${[...news, ...now, `$${usd.toFixed(2)} spent`].join("; ")}.`;
}

/** Makes a report and keeps it; answers the one that then stands (api.ts, `POST catchUp`). */
export async function makeCatchUp(
  store: TicketStore,
  reason: CatchUpReason,
  deps: CatchUpDeps,
): Promise<CatchUp> {
  const { repo, input, registryFile } = deps;
  const ours = () => store.routedTickets().filter((ticket) => ticket.repo === repo);
  const { live, stale } = await look(store, deps, deps.githubMs ?? GITHUB_MS[reason]);
  // GitHub first, so the rest is as it is now, not as it was before a wait.
  const now = deps.now();
  const board = await readBoard(store, repo, input, registryFile, now);
  const auto = await autoMergeSetting(store, repo, deps);
  const { daily_cap_usd } = await readRunLimits(registryFile);
  const last = store.caughtUp(repo);
  const since = last?.made_at ?? null;
  const until = now.toISOString();
  const reading: Reading = { store, input, board, tickets: ours(), since, until, auto, live };
  const runs = ended(reading);
  const parts: Parts = {
    ...shipped(reading),
    stopped: stopped(reading),
    failed: runs
      .filter(({ run }) => FAILED.includes(run.outcome))
      .map(({ ticket, run, at }) => ({
        ...about(store, ticket),
        at,
        why: `${modelName(run.model)}: ${whyFailed(run, ticket, input)}`,
      })),
    waiting: waiting(reading),
    working: working(reading),
  };
  const inAll = store.spentInAll(repo);
  const usd = Math.max(0, inAll - (last?.spent ?? 0));
  const empty = usd < 0.005 && !runs.length && !store.moves(repo, since, until).length;
  const made: CatchUp = scrubbed({
    ...{ id: randomUUID(), reason, since, made_at: until, seen: false, empty },
    summary: summed(parts, usd, { empty, first: since === null }),
    ...parts,
    spent: { usd, today_usd: store.spentSince(dayStart(now)), daily_limit_usd: daily_cap_usd },
    ...{ auto_merge: auto, stale },
  });
  return store.transaction(() => {
    const unread = store.lastCatchUp(repo);
    if (reason === "session_end" && empty && unread && !unread.seen) return unread;
    store.keepCatchUp(repo, made, inAll);
    return made;
  });
}
