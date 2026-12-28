// Dispatch: an approved ticket claims a run in one write transaction, so two dispatchers can never
// both start it. The run itself is the Runner's (run.ts). See docs/architecture.md, "Conductor".
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Attempt, DailyLimitSetting, Route, RoutedTicket, TicketKey } from "../api.ts";
import { type RunLimits, readCostKind, readRunLimits } from "../registry.ts";
import { LIFT, readDailyLimit, readLimitOfDay } from "../settings.ts";
import { changedSinceYes, isAgain } from "./again.ts";
import { settledFirst, settles } from "./clash-turns.ts";
import { CLOUD_LIMIT } from "./cloud-limits.ts";
import { dateOf, dayStart } from "./day-spend.ts";

export { dayStart } from "./day-spend.ts";

import { planStep } from "./plan.ts";
import { ownWait, settleQuestions } from "./questions.ts";
import { macNeed, type RoutingInput, refreshTerms, toUser, withoutHeard } from "./route.ts";
import type { StartWait } from "./start-rows.ts";
import { type NewAttempt, onTicket, Refusal, type TicketStore } from "./store.ts";
import { changeOf, queuedTastes } from "./taste.ts";
import { judgeWaits } from "./waits.ts";

/** Where runs go: private clones under `workDir` (isolation.ts), logs under `runsDir`. */
export interface RunPlaces {
  workDir: string;
  runsDir: string;
}

/** The engine process supervising runs it starts (see Attempt's `owner_*`). */
export interface Owner {
  pid: number;
  started: string;
}

/** Where runs may go besides the Mac. */
export interface CloudRoom {
  agents: readonly string[];
}

/** The daily limit as the user has it. */
export interface DayLimit {
  /** Null while the user has it off. */
  daily_cap_usd: number | null;
  /** What it is on other days, while the user has given today one of its own. */
  usual_usd?: number;
  /** Why iStack can't tell whether it is reached: then it holds everything up, as if it were. */
  unknown?: string | undefined;
}

/** The registry's limits as the user has them. */
export type StartLimits = Omit<RunLimits, "daily_cap_usd"> & DayLimit;

/** The project's registry and the user's settings, and what work is priced by. */
export interface LimitFiles {
  registryFile: string;
  settingsFile: string;
  prices?: () => Promise<unknown>;
  /** The clock that says which day it is; the Mac's when left out. */
  now?: () => Date;
}

/** The last limits each registry gave, for what is going while it can't be read. */
const lastRead = new Map<string, RunLimits>();

async function readLimits(registryFile: string): Promise<RunLimits> {
  const limits = await readRunLimits(registryFile);
  lastRead.set(registryFile, limits);
  return limits;
}

/** The registry's limits, or while it is wrong the last it gave, with what is `wrong` with it. */
export async function limitsNow(
  registryFile: string,
): Promise<{ limits: RunLimits | null; wrong?: string }> {
  try {
    return { limits: await readLimits(registryFile) };
  } catch (error) {
    const wrong = `iStack can't read its limits: ${(error as Error).message}`;
    return { limits: lastRead.get(registryFile) ?? null, wrong };
  }
}

/** Why what work costs can't be told now: it would then count as nothing, and never reach the limit. */
const unpriced = async ({ prices }: LimitFiles): Promise<string | undefined> =>
  prices?.().then(
    () => undefined,
    (error: Error) => `iStack can't tell what work costs: ${error.message}`,
  );

/**
 * What today may cost while the limit is on: the user's own for today, else the registry's `usual`. The one place
 * that says so, for all that starts, goes on or is shown.
 */
async function todaysLimit(
  { settingsFile, now = () => new Date() }: Pick<LimitFiles, "settingsFile" | "now">,
  usual: number,
): Promise<{ daily_cap_usd: number; usual_usd?: number }> {
  const own = await readLimitOfDay(settingsFile);
  const at = now();
  const tomorrow = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
  const counts = (one: { date: string; usd: number }) =>
    one.date === dateOf(at) ||
    // A journey west can take the clock back to the day before it. A lower limit then holds on, a higher one doesn't.
    (one.date === dateOf(tomorrow) && one.usd < usual);
  return own && own.usd !== usual && counts(own)
    ? { daily_cap_usd: own.usd, usual_usd: usual }
    : { daily_cap_usd: usual };
}

/** What a start goes by. Throws while the registry is wrong: nothing starts by an old one. */
export async function startLimits(files: LimitFiles): Promise<StartLimits> {
  const limits = await readLimits(files.registryFile);
  if ((await readDailyLimit(files.settingsFile)) !== "on")
    return { ...limits, daily_cap_usd: null };
  const today = await todaysLimit(files, limits.daily_cap_usd);
  return { ...limits, ...today, unknown: await unpriced(files) };
}

/** The daily limit for what is going, which goes by the last one iStack could read; `wrong` says that it does. */
export async function goingLimit(files: LimitFiles): Promise<DayLimit & { wrong?: string }> {
  const { limits, wrong } = await limitsNow(files.registryFile);
  const said = wrong === undefined ? {} : { wrong };
  if ((await readDailyLimit(files.settingsFile)) !== "on") return { daily_cap_usd: null, ...said };
  if (!limits) return { daily_cap_usd: 0, unknown: wrong, ...said };
  const today = await todaysLimit(files, limits.daily_cap_usd);
  return { ...today, unknown: await unpriced(files), ...said };
}

/** What keeps iStack from telling where the daily limit stands, or what may run, for the user; undefined while nothing does. */
export async function limitTrouble(files: LimitFiles): Promise<string | undefined> {
  const { wrong, unknown } = await goingLimit(files);
  return wrong ?? unknown;
}

/** What a claim checks a ticket against, besides the store. */
export interface ClaimInput {
  input: RoutingInput;
  limits: StartLimits;
  places: RunPlaces;
  owner: Owner;
  /** Who filed the issue (its GitHub login), and who may file issues a worker runs. */
  author: string;
  trusted: string[];
  /**
   * The hash of the issue body as fetched for this run (bodyFacts), the one the worker will get:
   * it must be the body approved, whatever a sync wrote to the store since.
   */
  bodyHash: string;
  /**
   * The queued start this run is for (starts.ts): claimed only while the ticket still has that
   * very one, so never for an approval undone or replaced since. Absent for the user's own Run.
   */
  start?: string;
  /** The agents that can run in the cloud; left out while it is off. */
  cloud?: CloudRoom;
  /** The PR the ticket's next run would fix (pendingFix), as GitHub has it now; null for none. */
  pr?: FixedPr | null;
  /** The names agents go by (NamesSetting); without them the run gets none. */
  names?: readonly string[];
}

/** What a fix run needs to know of its PR: whether it is still open, and at which commit. */
export interface FixedPr {
  state: string;
  headRefOid: string;
  /** CI, whose failure asked for the fix, passes on that commit now. */
  ciPassed?: boolean;
  /** The clash that asked for the fix is gone. */
  unclashed?: boolean;
  /** The outside reviewer, which asked for the fix, has taken that back, or has no seat any more. */
  pleased?: boolean;
  /** Why it waits for the user (prWaits), asked for a fix that would go on by itself; null for not. */
  waits?: string | null;
}

/** Why an approved ticket no longer fits its route, or undefined when it still does. */
export function misfit(
  store: TicketStore,
  ticket: RoutedTicket,
  run: Pick<ClaimInput, "input" | "bodyHash">,
) {
  const { route } = ticket;
  if (ticket.github !== "open") return `its issue is ${ticket.github}`;
  const approved = store.body(ticket.repo, ticket.number)?.approved;
  if (approved !== run.bodyHash) return "the issue changed since you approved it";
  const { input } = run;
  if (!route?.agent || !route.model || !route.effort) return "it has no agent";
  const off = input.unavailable.get(route.agent);
  if (off) return off;
  if (store.routeIsStale(ticket.repo, ticket.number)) return "its labels changed since routing";
}

/** Today's dollars so far. */
export const spentToday = (store: TicketStore, now: Date): number =>
  store.spentSince(dayStart(now));

/** The daily limit as it holds work up. */
export interface MoneyLimit {
  spent: number;
  cap: number;
  /** What it is from tomorrow, when that is another. */
  usual?: number;
  /** What a run in the cloud counts at from its start, when it is that which doesn't fit. */
  usd?: number;
  /** Why nobody can tell whether it is reached (DayLimit). */
  unknown?: string;
}

/**
 * How the daily limit holds up work; null while today has room, or the user has the limit off. `usd` is what
 * a run in the cloud may cost, all of which has to fit (cloud-limits.ts).
 */
export function moneyLimit(
  store: TicketStore,
  { daily_cap_usd: cap, usual_usd: usual, unknown }: DayLimit,
  now: Date,
  usd = 0,
): MoneyLimit | null {
  if (cap === null) return null;
  const spent = spentToday(store, now);
  const today = { spent, cap, ...(usual !== undefined && { usual }) };
  if (unknown !== undefined) return { ...today, unknown };
  if (spent >= cap) return today;
  return spent + usd > cap ? { ...today, usd } : null;
}

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

function heldWhy({ usd = 0, spent, cap }: MoneyLimit): string {
  if (cap === 0) return "the daily limit is $0, so nothing may run";
  const most = `it may cost up to ${dollars(usd)} in the cloud`;
  if (usd > cap) return `${most} and the daily limit is $${cap}`;
  const today = `${dollars(spent)} is spent today`;
  return usd
    ? `${today} and ${most}, which would pass the daily limit of $${cap}`
    : `${today} and the daily limit is $${cap}`;
}

/**
 * Why the daily limit holds work up, in plain words, and when there is room for it: `righted`, once that is put
 * right; `never`, when it doesn't fit in tomorrow's either.
 */
export function moneyWords(limit: MoneyLimit): {
  why: string;
  room: "never" | "tomorrow" | "righted";
} {
  const { usd = 0, cap, usual = cap, unknown } = limit;
  if (unknown !== undefined) return { why: unknown, room: "righted" };
  return { why: heldWhy(limit), room: usual === 0 || usd > usual ? "never" : "tomorrow" };
}

/**
 * Whether the ticket's next run goes to the cloud: while that is on, all do but those of an agent that
 * can't, those whose ticket says that it needs the Mac, and those GitHub wouldn't run.
 */
function inCloud(
  store: TicketStore,
  ticket: RoutedTicket,
  cloud: CloudRoom | undefined,
): cloud is CloudRoom {
  const able = cloud?.agents.includes(ticket.route?.agent ?? "") ?? false;
  return able && !macNeed(store, ticket) && !store.cloudRefusal(ticket.repo, ticket.number);
}

/** A limit that holds a run up: how many may be on this Mac at once, or the day's dollars. */
export type Limit = { slots: number } | MoneyLimit;

/**
 * The limit that holds the ticket's next run up now, where it would go, or null. iStack sets no number for the
 * cloud: GitHub has those over its own wait for a machine.
 */
export function limitReached(
  store: TicketStore,
  ticket: RoutedTicket,
  { limits, cloud }: Pick<ClaimInput, "limits" | "cloud">,
  now: Date,
): Limit | null {
  const { agent } = ticket.route as Route;
  if (inCloud(store, ticket, cloud)) return moneyLimit(store, limits, now, CLOUD_LIMIT.usd);
  const slots = limits.concurrency[agent as string] ?? 1;
  if (store.runningOnMac(agent as string) >= slots) return { slots };
  return moneyLimit(store, limits, now);
}

/** What is said of a run in the cloud whose most dollars are more than the daily limit. */
export const NEVER_FITS = `can't start before you ${LIFT}`;

const RUN_AGAIN = {
  never: `it ${NEVER_FITS}`,
  tomorrow: "try again tomorrow",
  righted: "try again once that is put right",
};

/** Turns down a run that would break the agent's concurrency or the daily limit. */
function checkLimits(store: TicketStore, ticket: RoutedTicket, run: ClaimInput, now: Date) {
  const limit = limitReached(store, ticket, run, now);
  if (!limit) return;
  if ("slots" in limit) {
    const going = `${ticket.route?.agent} is already running ${limit.slots}`;
    throw new Refusal(409, `${going}, its concurrency; try once one ends`);
  }
  const { spent, cap } = limit;
  const { why, room } = moneyWords(limit);
  if (room === "tomorrow" && cap > 0 && spent >= cap) {
    const full = `${dollars(spent)} spent today, the daily cap is $${cap}`;
    throw new Refusal(409, `${full}: no new runs until tomorrow`);
  }
  throw new Refusal(409, `${why}: ${RUN_AGAIN[room]}`);
}

/** The daily limit as the window shows it; `agents` are those whose dollars it counts. */
export async function dailyLimitSetting(
  store: TicketStore,
  { registryFile, settingsFile }: LimitFiles,
  agents: readonly string[],
  now: Date,
): Promise<DailyLimitSetting> {
  const [limits, daily_limit, cost] = await Promise.all([
    readRunLimits(registryFile),
    readDailyLimit(settingsFile),
    readCostKind(registryFile, agents),
  ]);
  const { daily_cap_usd: limit_usd, ...usual } = await todaysLimit(
    { settingsFile, now: () => now },
    limits.daily_cap_usd,
  );
  return { daily_limit, limit_usd, ...usual, today_usd: spentToday(store, now), cost };
}

/**
 * The ticket's next attempt: its own number, branch, clone, log and session.
 */
function nextAttempt(
  store: TicketStore,
  ticket: RoutedTicket,
  { places, owner, cloud }: ClaimInput,
  now: Date,
) {
  const { repo, number } = ticket;
  const route = ticket.route as NonNullable<RoutedTicket["route"]>;
  const agent = route.agent as string;
  const attempt = (store.attempts(repo, number).at(-1)?.attempt ?? 0) + 1;
  const fix = changeOf(store, ticket);
  const slug = `issue-${number}-${attempt}`;
  const most = inCloud(store, ticket, cloud) ? CLOUD_LIMIT : { minutes: 0, usd: 0 };
  const made: NewAttempt = {
    repo,
    number,
    attempt,
    agent,
    model: route.model as string,
    effort: route.effort as NonNullable<typeof route.effort>,
    minutes: most.minutes,
    usd_budget: most.usd,
    // AGENTS.md's branch convention; the ledger joins on it. A fix run works on its PR's branch.
    branch:
      fix?.branch ??
      store.ticketBranch(ticket)?.branch ?? // where its small pull requests go
      `istack/${number}/${agent}/${attempt}`,
    fix_pr: fix?.pr ?? null,
    // The run's private clone (the column keeps its first name).
    worktree: join(places.workDir, repo, slug),
    log: join(places.runsDir, repo, `${slug}.log`),
    session: randomUUID(),
    owner_pid: owner.pid,
    owner_started: owner.started,
    started_at: now.toISOString(),
  };
  return made;
}

/**
 * A started run, or why the ticket went back: for approval, to the user, or to review. One that
 * stays `approved` waits for other tickets.
 */
export type Claim =
  | { attempt: Attempt }
  | { back: string; to: "awaiting_approval" | "needs_user" | "in_review" | "approved" };

/** Why a fix can't run, where its ticket goes, and the commit whose review no longer counts. */
interface Moved {
  back: string;
  to: "awaiting_approval" | "in_review";
  withdraw?: string;
}

/** Why a PR can't be changed to what the user picked: while it is open, it can at any commit (launch.ts). */
const picksMoved = (pr?: FixedPr | null): Moved | undefined =>
  pr?.state === "OPEN"
    ? undefined
    : { back: `its PR is ${pr?.state.toLowerCase() ?? "gone"}`, to: "in_review" };

/** Whether what asked for a fix of an open PR is gone on the same commit: CI's failure, a clash, or the outside reviewer. */
function nothingToFix(pr: FixedPr, name: string): Moved | undefined {
  const gone = [
    pr.unclashed && `${name} no longer clashes`,
    pr.pleased && `the outside reviewer asks for no change to ${name} any more`,
    pr.ciPassed && `CI passes on ${name} now`,
  ];
  const now = gone.find(Boolean);
  if (!now) return undefined;
  return {
    ...{ back: `${now}, so there is nothing to fix`, to: "in_review" },
    withdraw: pr.headRefOid,
  };
}

/**
 * Why an approved fix can't run on its PR, and where its ticket goes, or undefined when it can: in
 * review again when the PR merged, has commits the review never saw, or what asked for it is gone after all; waiting, for the user to send back and requeue, when it was closed.
 */
function fixMoved(
  store: TicketStore,
  { repo, number }: TicketKey,
  pr?: FixedPr | null,
): Moved | undefined {
  const picks = queuedTastes(store, { repo, number }).length > 0;
  if (picks) return picksMoved(pr);
  const fix = store.pendingFix(repo, number);
  if (!fix) return undefined;
  const name = `PR #${fix.pr}`;
  if (pr?.state === "CLOSED") {
    const back = `${name} is closed, so there is nothing to fix; send the ticket back and requeue it for a new run`;
    return { back, to: "awaiting_approval" };
  }
  if (pr?.state === "OPEN" && pr.headRefOid === fix.head) return nothingToFix(pr, name);
  const back = pr?.state === "MERGED" ? `${name} is merged` : `${name} changed since its review`;
  return { back, to: "in_review" };
}

/** Puts a ticket waiting on a fix (`awaiting_approval` or `approved`) back in review. */
export function backToReview(store: TicketStore, { repo, number }: TicketKey, now: Date) {
  if (store.ticket(repo, number)?.state === "approved") {
    store.setState(repo, number, "awaiting_approval", now);
  }
  store.setState(repo, number, "in_review", now);
}

/**
 * Why a ticket whose issue someone else filed goes to the user. The repo is public: anyone can
 * file an issue, and its body becomes a worker's instructions.
 */
function untrusted({ trusted, author }: ClaimInput) {
  const who = trusted.join(" or ");
  return `its issue was filed by ${author || "someone unknown"}, not ${who}; a worker only runs issues you filed: file it again yourself to run it`;
}

/** Sends an approved ticket to the user, saying why. */
function giveToUser(store: TicketStore, ticket: RoutedTicket, why: string, now: Date): Claim {
  store.setState(ticket.repo, ticket.number, "awaiting_approval", now);
  toUser(store, ticket, why, now);
  return { back: why, to: "needs_user" };
}

/**
 * Leaves a ticket waiting for others, for its own small pull requests or for the user's answer, with a start
 * that goes by itself, also when Run asked.
 */
function hold(
  store: TicketStore,
  { repo, number }: TicketKey,
  why: string,
  now: Date,
  wait: StartWait["wait"] = "ticket",
): Claim {
  const queued = store.start(repo, number);
  const id = queued?.id ?? randomUUID();
  if (!queued) store.queueStart({ repo, number, id, due_at: now.toISOString() });
  store.setStartWait(id, { wait, why });
  return { back: why, to: "approved" };
}

/** Sends a ticket that no longer fits its route back for approval, saying why on its route. */
function sendBack(store: TicketStore, ticket: RoutedTicket, why: string, now: Date) {
  const { repo, number, route } = ticket;
  if (route) {
    const { agent, model, effort } = route;
    store.updateRoute(repo, number, {
      agent,
      model,
      effort,
      reason: `${withoutHeard(route.reason)}; not started: ${why}`,
    });
  }
  store.setState(repo, number, "awaiting_approval", now);
}

/**
 * What becomes of a ticket that no longer fits its route: it waits for a new yes, or goes to the user
 * when only its last look was left.
 */
function waitAgain(store: TicketStore, ticket: RoutedTicket, why: string, now: Date): Claim {
  const look = store.lastLook(ticket.repo, ticket.number);
  if (look) return giveToUser(store, ticket, look.why, now);
  const again = isAgain(store, ticket);
  sendBack(store, ticket, why, now);
  if (again || queuedTastes(store, ticket).length) store.setYesWaits(ticket, why);
  return { back: why, to: "awaiting_approval" };
}

/** Puts a ticket whose fix can't run (fixMoved) where it goes instead. */
function putBack(store: TicketStore, ticket: RoutedTicket, moved: Moved, now: Date): Claim {
  const { back, to, withdraw } = moved;
  // It asked for a fix of nothing: not a round, and the commit still needs its review.
  if (withdraw) store.withdrawReview({ repo: ticket.repo, number: ticket.number, head: withdraw });
  if (to !== "in_review") return waitAgain(store, ticket, back, now);
  store.missTastes(ticket, null);
  backToReview(store, ticket, now);
  return { back, to };
}

/** Why a run without a yes of its own can't go on by itself after all; null when it can. */
function stopsAgain(store: TicketStore, ticket: RoutedTicket, { input, pr }: ClaimInput) {
  const looks = store.lastLook(ticket.repo, ticket.number) !== undefined; // it changes no PR
  return changedSinceYes(store, ticket, input) ?? (looks ? null : (pr?.waits ?? null));
}

/** Moves a ticket that can't run now where it belongs, and says why; null when only a limit may stop it. */
function keptBack(
  store: TicketStore,
  ticket: RoutedTicket,
  run: ClaimInput,
  now: Date,
): Claim | null {
  if (!run.trusted.includes(run.author)) return giveToUser(store, ticket, untrusted(run), now);
  const moved = fixMoved(store, ticket, run.pr);
  if (moved) return putBack(store, ticket, moved, now);
  const why =
    misfit(store, ticket, run) ?? (isAgain(store, ticket) ? stopsAgain(store, ticket, run) : null);
  if (why) return waitAgain(store, ticket, why, now);
  if (planStep(store, ticket) === "okay") {
    return waitAgain(store, ticket, "its plan waits for your okay", now);
  }
  return heldBack(store, ticket, now);
}

/** Holds a ticket that waits for something of its own or for another ticket; null when it needn't. */
function heldBack(store: TicketStore, ticket: RoutedTicket, now: Date): Claim | null {
  const own = ownWait(store, ticket);
  if (own) return hold(store, ticket, own.why, now, own.wait);
  const waits = judgeWaits(store, ticket);
  if (waits) return (waits.stuck ? giveToUser : hold)(store, ticket, waits.why, now);
  const turn = waitsItsTurn(store, ticket);
  return turn === null ? null : hold(store, ticket, turn, now);
}

/** Why a run that settles a clash waits for the one that does so now; null when it needn't, or is no such run. */
export const waitsItsTurn = (store: TicketStore, ticket: TicketKey): string | null =>
  settles(store, ticket) ? settledFirst(store, ticket, ["running"]) : null;

/** The run whose agent goes on under the name it had: the last try's, or the one's that planned or built the work. */
function sameAgent(store: TicketStore, ticket: RoutedTicket): Attempt | undefined {
  const last = store.attempts(ticket.repo, ticket.number).at(-1);
  const same = isAgain(store, ticket) || queuedTastes(store, ticket).length > 0;
  return last && (same || store.isPlanRun(last)) ? last : undefined;
}

/** Records an attempt that starts: its row, what it is for, where it goes and its agent's name. */
function noteRun(store: TicketStore, ticket: RoutedTicket, next: NewAttempt, run: ClaimInput) {
  const plans = planStep(store, ticket) === "plan";
  const before = sameAgent(store, ticket);
  // Autopilot asks for no answer: its agent's own stands from here on.
  if (store.isCovered(ticket)) settleQuestions(store, ticket, new Date(next.started_at));
  store.startAttempt(next);
  if (!store.lastLook(next.repo, next.number)) store.tellAnswers(next);
  if (plans) store.startPlan(next);
  if (queuedTastes(store, ticket).length) store.noteTasteRun(next);
  if (inCloud(store, ticket, run.cloud)) {
    store.startCloudRun(next);
    // From here on, so that two starts at once see each other's.
    store.setAttemptUsd(next, next.usd_budget);
  }
  store.nameAgent(next, run.names ?? [], before);
  store.claimLastLook(next);
}

/**
 * Moves an approved ticket to `running` and records its attempt, in one `BEGIN IMMEDIATE`
 * transaction that re-reads it first. An issue filed by someone the conductor doesn't trust goes
 * to the user; a ticket that no longer fits its route (issue not open or edited since approval,
 * agent off, labels changed) goes back to `awaiting_approval`; both with the reason. One
 * whose run would fix a PR that has moved on (fixMoved) goes back to `in_review`. One that waits for
 * tickets that haven't merged (waits.ts), or for another's clash to be settled, stays `approved`, with a
 * start queued if it had none, or goes to the user when it could never start. The run of a high-risk
 * ticket with no okayed plan only plans (plan.ts), which its attempt's row in `plans` says from this
 * moment on.
 * Refuses (`Refusal`, nothing written) a ticket in another state or whose queued start (`run.start`)
 * is gone, an agent at its concurrency where the run would go (inCloud), and a run whose most dollars
 * don't fit in the daily limit.
 */
export function claimRun(store: TicketStore, key: TicketKey, run: ClaimInput, now: Date): Claim {
  let claim: Claim = { back: "", to: "awaiting_approval" };
  onTicket(store, key, "approved", "only an approved ticket can start a run", (ticket) => {
    const { repo, number } = ticket;
    if (run.start && store.start(repo, number)?.id !== run.start) {
      throw new Refusal(409, `ticket ${repo}#${number}'s start was cancelled`);
    }
    const kept = keptBack(store, ticket, run, now);
    if (kept) {
      claim = kept;
      return;
    }
    checkLimits(store, ticket, run, now);
    const set = refreshTerms(store, ticket, run.input);
    noteRun(store, set, nextAttempt(store, set, run, now), run);
    store.setState(repo, number, "running", now);
    claim = { attempt: store.attempts(repo, number).at(-1) as Attempt };
  });
  return claim;
}
