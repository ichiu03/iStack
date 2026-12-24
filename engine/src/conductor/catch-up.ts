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
import { BLOCK, plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import { plainNames, readBoard } from "./board.ts";
import type { Made } from "./catch-up-rows.ts";
import { settlesItself } from "./clashes.ts";
import { startLimits, today } from "./dispatch.ts";
import { ghProblem } from "./gh-problem.ts";
import { plainWhy } from "./last-try.ts";
import { loosenedNotes, loosens } from "./loosening.ts";
import type { MergeRow } from "./merge-rows.ts";
import {
  autoMergeSetting,
  LABEL_WHY,
  type Readiness,
  readiness,
  SETTLE_MS,
  waitsForLabel,
  withdrawn,
} from "./merges.ts";
import { noPaths } from "./review-words.ts";
import type { RoutingInput } from "./route.ts";
import { findSecret } from "./secrets.ts";
import type { TicketStore } from "./store.ts";
import { checksOff, heldByChecks } from "./switched-off.ts";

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
const NO_SETTINGS =
  "The project's settings (agents.yaml) couldn't be read, so its daily limit isn't shown.";
const NOT_READ = "GitHub couldn't be read in time, so some of this is as iStack last saw it.";

/** The agent and model a text may name besides the registry's, which they may have left. */
type Named = Parameters<typeof plainNames>[1];

/**
 * What iStack or a run said, such as why a run failed, for the user: agents and models named plainly,
 * no path of this Mac, and gh's errors in words. Not for text from GitHub, such as a title: it is
 * public, and may name such things.
 */
function told(text: string, input: RoutingInput, of?: Named): string {
  if (text.startsWith("Command failed")) return ghProblem(new Error(text)).why;
  // Left whole, for `scrub` to hide: cut short, a secret may no longer look like one.
  if (findSecret(text)) return text;
  const home = text.replaceAll(homedir(), "~");
  const named = plainNames(home, of ?? { agent: null, model: null, reason: "" }, input);
  return noPaths(plain(named, BLOCK));
}

/** Any text for the user: nothing that looks like a secret, nor this Mac's home folder. */
function scrub(text: string): string {
  const secret = findSecret(text);
  if (secret) return `(hidden: it holds what looks like ${secret})`;
  return text.replaceAll(homedir(), "~");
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

/**
 * What the engine merged a PR by, if it did. The review watch may have seen it merged `at` a time
 * before the engine settled the merge it asked for: soon enough after, it is that one.
 */
function proofOf(store: TicketStore, repo: string, pr: number | null, at: string) {
  const row = pr === null ? undefined : store.merge(repo, pr);
  if (!row || row.state === "waiting") return null;
  const soon = Date.parse(at) - Date.parse(row.claimed_at ?? "") <= SETTLE_MS;
  return row.state === "merged" || soon ? row.proof : null;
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
    const proof = proofOf(store, board.repo, entry.pr, at);
    if (proof) merged.push({ ...entry, risk: ticket.risk, ...proof });
    else byUser.push(entry);
  }
  return { merged, shipped: byUser };
}

/** The tickets that stopped and came to the user in the period and are still with them. */
function stopped({ store, input, board, since, until }: Reading): CatchUpStopped[] {
  const moves = store.moves(board.repo, since, until).filter((one) => one.state === "needs_user");
  return board.tickets.flatMap((ticket) => {
    const at = moves.findLast((one) => one.number === ticket.number)?.at;
    if (ticket.state !== "needs_user" || ticket.sent_back || !at) return [];
    return [{ ...about(store, ticket), at, why: whyStopped(store, ticket, input) }];
  });
}

/** Why a ticket was sent to the user, which dropped its route: its last run still names its agent. */
function whyStopped(store: TicketStore, ticket: BoardTicket, input: RoutingInput): string {
  const { agent = null, model = null } = store.attempts(ticket.repo, ticket.number).at(-1) ?? {};
  const reason = ticket.reason ?? "it was sent to you, with no reason kept";
  const why = [reason, ticket.last_try?.why].filter(Boolean).join(" ");
  return told(why, input, { agent, model, reason: ticket.route?.reason ?? "" });
}

const FAILED: readonly RunOutcome[] = ["failed", "killed", "orphaned", "unstarted", "outside"];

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

/**
 * Why a run failed, as the board says it; `told` for a reason the engine doesn't write itself. Its
 * ticket's route, which may be gone or another by now, only adds names.
 */
function whyFailed(run: Attempt, { route }: RoutedTicket, input: RoutingInput): string {
  const { agent, model, reason } = run;
  const plainly = plainWhy(reason);
  if (plainly) return plainly;
  const why = reason ?? "it ended without saying why";
  return told(why, input, { agent, model, reason: route?.reason ?? "" });
}

/** Whether a ticket's PR is finished and the user's to look at: by what GitHub shows, if it was read. */
function finished(ticket: BoardTicket, live: Readiness | undefined): boolean {
  if (ticket.state !== "in_review") return false;
  const ready = ticket.category === "ready";
  if (live && live.state !== "OPEN") return false;
  // With reviews off no review makes it done: CI's result does (ticketCategory).
  return live && !ticket.run?.ci ? live.page.done : ready;
}

/** When iStack looks at a PR again, on this Mac's clock. */
const clockTime = (at: string) =>
  new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

const NEXT = "It passed everything: iStack merges it next.";
const ASKED = "iStack asked GitHub to merge it and is waiting for the answer.";
/** Why a PR isn't merged yet when the engine is on it, so there is nothing for the user to do. */
const ON_IT: readonly string[] = [NEXT, ASKED];
/** Whether the engine merges by itself now, so that a clash is its to sort out and not the user's. */
const merges = ({ auto }: Reading) => auto.auto_merge === "on" && !auto.held;
const onIt = (reading: Reading, said: string) =>
  ON_IT.includes(said) || (merges(reading) && settlesItself(said));

/** What came of asking GitHub to merge a PR at its reviewed head, if it was and it hasn't merged it. */
function asked(row: MergeRow | undefined): string | null {
  if (row?.state === "merging") return ASKED;
  if (row?.state !== "waiting" || !row.claimed_at) return null;
  return `iStack asked GitHub to merge it, but it didn't: ${row.why}. iStack tries again at ${clockTime(row.next_at)}.`;
}

/** Why the engine hasn't merged a PR while it may: what GitHub shows, else what it last kept. */
function stuck(reading: Reading, ticket: BoardTicket, row: MergeRow | undefined): string {
  const now = reading.live.get(ticket.number);
  // What came of asking GitHub is told as that, not as why it wasn't asked.
  const kept = row?.claimed_at ? null : row?.why;
  const checks = heldByChecks(checksOff(reading.store, reading.board.repo));
  const why = now ? (now.why ?? checks) : (withdrawn(ticket.github) ?? kept);
  if (why) return `Not merged: ${why}.`;
  return asked(row) ?? (now ? NEXT : "iStack hasn't checked it on GitHub yet.");
}

/** What the user should know before they merge a PR themselves: more risk than its ticket says, or a
 * check it loosens. */
function warning(live: Readiness | undefined): string {
  const { risk, one_way, page } = live ?? {};
  const all = [
    one_way && `it can't be undone (${one_way})`,
    risk?.raised,
    loosens(page?.loosened?.checks ?? []),
  ].filter(Boolean);
  return all.length ? ` Look closely: ${all.join("; ")}.` : "";
}

/** Why a PR that needs the user's label isn't merged: the label, once no clash is the engine's to settle. */
function unlabelled(reading: Reading, ticket: BoardTicket): string {
  const live = reading.live.get(ticket.number);
  const why = live?.why ?? mergeRow(reading, ticket)?.why ?? LABEL_WHY;
  const stays = settlesItself(why) && !merges(reading);
  return `Not merged: ${stays ? (live?.label_why ?? LABEL_WHY) : why}.`;
}

/** That nothing merges by itself for a check that is switched off; null when none is known to be. */
function heldWords({ store, board }: Reading): string | null {
  const checks = checksOff(store, board.repo);
  return checks?.off.length ? `Not merged: ${heldByChecks(checks)}.` : null;
}

/** Why a PR that is ready for the user isn't merged. */
function notMerged(reading: Reading, ticket: BoardTicket, label: boolean): string {
  const { auto } = reading;
  const row = mergeRow(reading, ticket);
  if (row?.state !== "merging") {
    if (label) return unlabelled(reading, ticket);
    if (auto.auto_merge === "off")
      return `Merging by itself is off, so it waits for you to merge it.${warning(reading.live.get(ticket.number))}`;
    const held = auto.held ?? heldWords(reading);
    if (held) return held;
  }
  return asked(row?.state === "merging" ? row : undefined) ?? stuck(reading, ticket, row);
}

/** What the engine last kept of merging a PR, if it is about the commit GitHub shows, or reviewed. */
function mergeRow({ store, board, live }: Reading, { number, pr }: BoardTicket) {
  const row = pr === null ? undefined : store.merge(board.repo, pr);
  const head = live.get(number)?.page.pr.head ?? store.latestReview(board.repo, number)?.head;
  return row?.head === head ? row : undefined;
}

/** CI on a finished PR's head: as GitHub shows it, or as it last was. */
function ciWord({ run }: BoardTicket, live: Readiness | undefined): string {
  if (!live) return `CI ${run?.ci?.passed ? "passed" : "failed"} when iStack last looked`;
  const { state } = live.page.ci;
  if (state === "success") return "CI passed";
  return state === "failure" ? "CI failed" : "CI hasn't finished";
}

/** The done check's flag on a done criterion, as a review's notes keep it. */
const UNPROVEN_NOTE = /^C\d+ is (?:unproven|inconclusive|unmet): /;

/**
 * How a PR that passed was checked: by what GitHub shows, else by the notes the done check last left.
 * The ticket in the window says the same (`checked` in app/src/window/core-finished.ts).
 */
function checked({ run, brief }: BoardTicket, live: Readiness | undefined): string {
  const last = live ? "" : " when iStack last looked";
  const open = live
    ? live.page.criteria.filter((one) => one.status !== "proven")
    : (run?.review?.notes ?? []).filter((note) => UNPROVEN_NOTE.test(note));
  if (!open.length) return `Its checks and its review passed${last}.`;
  const all = (live?.page.criteria ?? brief.done).length;
  const what = all > 1 ? `${open.length} of ${all} parts of the definition` : "its definition";
  const verb = `${live ? "is" : "was"}n't`;
  const verbs = `${live ? "are" : "were"}n't`;
  return `Its review passed, but ${what} of done ${open.length > 1 ? verbs : verb} proven${last}.`;
}

/** Why a finished PR is the user's to look at. */
function whyCheck({ store }: Reading, ticket: BoardTicket, live: Readiness | undefined): string {
  const { repo, number, run } = ticket;
  // While reviews are on, CI's result isn't kept, and only the done check finishes a PR.
  if (live ? live.page.done : run?.review?.done || !run?.ci) {
    return checked(ticket, live);
  }
  const review = store.latestReview(repo, number);
  const head = live?.page.pr.head ?? run?.ci?.head;
  const ci = ciWord(ticket, live);
  return review?.head === head && !review?.stale
    ? `${ci}. Its review passed, but the done check didn't.`
    : `${ci}. Nobody reviewed it: automatic reviews are off.`;
}

/** The done check's flag on a PR that waits for the label, as a review's notes keep it. */
const LABEL_NOTE = /^needs your test approval:/;

/**
 * Whether a finished PR GitHub couldn't be asked about waits for the label: by the engine's last look at
 * merging it, else at whether it is done. A clash is said before the label is, so it tells nothing.
 */
function waitedForLabel(reading: Reading, ticket: BoardTicket): boolean {
  const last = mergeRow(reading, ticket)?.why;
  if (last && !settlesItself(last)) return waitsForLabel(last);
  return (ticket.run?.review?.notes ?? []).some((note) => LABEL_NOTE.test(note));
}

/** A ticket whose PR is finished: for the user to check, or to label. */
function toCheck(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const now = reading.live.get(ticket.number);
  const notes = now
    ? [...now.page.reasons, ...now.page.flags, ...loosenedNotes(now.page)]
    : (ticket.run?.review?.notes ?? []);
  const label = now ? now.label : waitedForLabel(reading, ticket);
  const not_merged = notMerged(reading, ticket, label);
  return {
    ...about(reading.store, ticket),
    for: label ? "label" : "check",
    why: label
      ? `It ${now ? "changes" : "changed"} existing tests or checks${now ? "" : " when iStack last looked"}. Only you can add the tests-approved label.`
      : whyCheck(reading, ticket, now),
    ...{ notes, not_merged, merging: onIt(reading, not_merged) },
  };
}

/** Whether a PR in review can't go on until the user resumes automatic reviews. */
function held({ board, live }: Reading, { number, state, run }: BoardTicket): boolean {
  const open = (live.get(number)?.state ?? "OPEN") === "OPEN";
  return board.reviews.state === "paused" && state === "in_review" && open && !run?.review;
}

/** Why automatic reviews are paused. */
const pausedWhy = ({ board, input }: Reading) =>
  told(board.reviews.why ?? "no reason was kept", input);

/** Why a ticket waits for a yes: how its last run ended, else why it would go to that model. */
function whyYes({ last_try, waiting }: BoardTicket, input: RoutingInput) {
  if (last_try) return { why: last_try.why, again: true };
  return { why: told(waiting?.why ?? "It waits for your yes.", input) };
}

function waiting(reading: Reading): CatchUpWaiting[] {
  const { store, input, board, live } = reading;
  return board.tickets.flatMap((ticket): CatchUpWaiting[] => {
    if (finished(ticket, live.get(ticket.number))) return [toCheck(reading, ticket)];
    const entry = { ...about(store, ticket), notes: [], not_merged: null, merging: false };
    if (held(reading, ticket)) {
      const why = `Its review waits: automatic reviews are paused (${pausedWhy(reading)}). Resume them.`;
      return [{ ...entry, for: "resume", why }];
    }
    if (ticket.category !== "needs_yes") return [];
    if (ticket.state === "needs_user") {
      return [{ ...entry, for: "stopped", why: whyStopped(store, ticket, input) }];
    }
    return [{ ...entry, for: "yes", ...whyYes(ticket, input) }];
  });
}

/** Where an approved ticket is. */
function starting({ start }: BoardTicket, input: RoutingInput): string {
  if (!start) return "Approved. It starts when you press Run.";
  if (!start.why) return "Approved. It is about to start.";
  const why = told(start.why, input);
  return start.state === "ticket" ? `Approved, and ${why}.` : `Approved. Waiting: ${why}.`;
}

/** Where a PR in review that isn't finished is. */
function reviewing({ run }: BoardTicket, live: Readiness | undefined, input: RoutingInput): string {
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
    ? `Its PR's review waits: ${told(review_wait, input)}.`
    : "Its PR waits for CI and a review.";
}

function doing(ticket: BoardTicket, live: Readiness | undefined, input: RoutingInput): string {
  if (ticket.state === "running") return "A run is going.";
  return ticket.state === "approved" ? starting(ticket, input) : reviewing(ticket, live, input);
}

function working(reading: Reading): CatchUpWorking[] {
  const { store, input, board, live } = reading;
  return board.tickets.flatMap((ticket) => {
    const now = live.get(ticket.number);
    const going = ticket.category === "working" || ticket.category === "ready";
    if (!going || finished(ticket, now) || held(reading, ticket)) return [];
    const model = ticket.run?.model ?? ticket.model;
    return [{ ...about(store, ticket), model, doing: doing(ticket, now, input) }];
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

/** What happened in a report's period besides what its lists show. */
interface Period {
  empty: boolean;
  /** No report the user has seen comes before it. */
  first: boolean;
  /** Automatic reviews paused in it, and still are. */
  paused: boolean;
}

/** The report's one line. */
function summed(parts: Parts, usd: number, { empty, first, paused }: Period) {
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
    ...(paused ? ["automatic reviews paused"] : []),
  ];
  const news = happened.length ? happened : ["Nothing shipped, stopped or failed"];
  return `${[...news, ...now, `$${usd.toFixed(2)} spent`].join("; ")}.`;
}

/** The least dollars that show as spent. */
const CENT = 0.005;

/** Whether anything happened after the report `last`: a move, a run's end, a pause, money spent. */
function quiet(now: Reading, last: Made | undefined): boolean {
  const { store, board, until } = now;
  if (pausedSince(now, last?.made_at ?? null)) return false;
  const since = last?.made_at ?? null;
  const spent = store.spentInAll(board.repo) - (last?.spent ?? 0);
  const news = ended({ ...now, since }).length + store.moves(board.repo, since, until).length;
  return spent < CENT && !news;
}

/** Whether automatic reviews are paused, and only since then. */
const pausedSince = ({ store, board }: Reading, since: string | null) =>
  board.reviews.state === "paused" && (store.reviewsPausedAt(board.repo) ?? "") > (since ?? "");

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
  const limits = await startLimits(deps).catch(() => null);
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
  const empty = quiet(reading, last);
  const paused = pausedSince(reading, since);
  const made: CatchUp = scrubbed({
    ...{ id: randomUUID(), reason, since, made_at: until, seen: false, empty },
    summary: summed(parts, usd, { empty, first: since === null, paused }),
    ...parts,
    spent: {
      usd,
      today_usd: today(store, 1, now).spent,
      daily_limit_usd: limits?.daily_cap_usd ?? null,
    },
    ...{
      auto_merge: auto,
      stale: [stale, limits ? null : NO_SETTINGS].filter(Boolean).join(" ") || null,
    },
  });
  return store.transaction(() => {
    const unread = store.lastCatchUp(repo);
    const same = () => quiet(reading, store.lastMade(repo));
    if (reason === "session_end" && unread && !unread.seen && same()) return unread;
    store.keepCatchUp(repo, made, inAll);
    return made;
  });
}
