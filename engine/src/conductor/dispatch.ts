// Dispatch: an approved ticket claims a run in one write transaction, so two dispatchers can never
// both start it. The run itself is the Runner's (run.ts). See docs/architecture.md, "Conductor".
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Attempt, RoutedTicket, TicketKey } from "../api.ts";
import type { RunLimits } from "../registry.ts";
import { changedSinceYes, isAgain } from "./again.ts";
import { fullUsd } from "./cloud-kept.ts";
import { macNeed, type RoutingInput, toUser } from "./route.ts";
import { type NewAttempt, onTicket, Refusal, type TicketStore } from "./store.ts";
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
  at_once: number;
}

/** What a claim checks a ticket against, besides the store. */
export interface ClaimInput {
  input: RoutingInput;
  limits: RunLimits;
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
  /** The agents that can run in the cloud, and how many runs at once; left out while it is off. */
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
  if (route.minutes === null || route.usd === null) return "its route has no budget";
}

/** The start of the local day containing `now`, as an ISO time: the daily cap's day. */
export function dayStart(now: Date): string {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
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

/** A limit that holds a run up: how many may be where it goes at once, or the day's dollars. */
export type Limit = { slots: number; cloud: boolean } | { spent: number; cap: number };

/** The limit the ticket's next run would break now, where it would go, or null. */
export function limitReached(
  store: TicketStore,
  ticket: RoutedTicket,
  { limits, cloud }: Pick<ClaimInput, "limits" | "cloud">,
  now: Date,
): Limit | null {
  const agent = ticket.route?.agent as string;
  const there = inCloud(store, ticket, cloud);
  const slots = there ? cloud.at_once : (limits.concurrency[agent] ?? 1);
  if (store.runningIn(there ? "cloud" : "mac", agent) >= slots) return { slots, cloud: there };
  const [spent, cap] = [store.spentSince(dayStart(now)), limits.daily_cap_usd];
  return spent >= cap ? { spent, cap } : null;
}

/** Turns down a run that would break the agent's concurrency or the daily cap. */
function checkLimits(store: TicketStore, ticket: RoutedTicket, run: ClaimInput, now: Date) {
  const limit = limitReached(store, ticket, run, now);
  if (!limit) return;
  const why =
    "slots" in limit
      ? `${ticket.route?.agent} is already running ${limit.slots}${limit.cloud ? " in the cloud" : ""}, its concurrency; try once one ends`
      : `$${limit.spent.toFixed(2)} spent today, the daily cap is $${limit.cap}: no new runs until tomorrow`;
  throw new Refusal(409, why);
}

/** The ticket's next attempt: its own number, branch, clone, log and session. */
function nextAttempt(
  store: TicketStore,
  ticket: RoutedTicket,
  { places, owner }: ClaimInput,
  now: Date,
) {
  const { repo, number } = ticket;
  const route = ticket.route as NonNullable<RoutedTicket["route"]>;
  const agent = route.agent as string;
  const attempt = (store.attempts(repo, number).at(-1)?.attempt ?? 0) + 1;
  const fix = store.pendingFix(repo, number);
  const slug = `issue-${number}-${attempt}`;
  const made: NewAttempt = {
    repo,
    number,
    attempt,
    agent,
    model: route.model as string,
    effort: route.effort as NonNullable<typeof route.effort>,
    minutes: route.minutes as number,
    usd_budget: route.usd as number,
    // AGENTS.md's branch convention; the ledger joins on it. A fix run works on its PR's branch.
    branch: fix?.branch ?? `istack/${number}/${agent}/${attempt}`,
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

/**
 * Why an approved fix can't run on its PR, and where its ticket goes, or undefined when it can: in
 * review again when the PR merged, has commits the review never saw, or CI passes after all;
 * waiting, for the user to
 * send back and requeue, when it was closed.
 */
function fixMoved(
  store: TicketStore,
  { repo, number }: TicketKey,
  pr?: FixedPr | null,
): Moved | undefined {
  const fix = store.pendingFix(repo, number);
  if (!fix) return undefined;
  const name = `PR #${fix.pr}`;
  if (pr?.state === "CLOSED") {
    const back = `${name} is closed, so there is nothing to fix; send the ticket back and requeue it for a new run`;
    return { back, to: "awaiting_approval" };
  }
  if (pr?.state === "OPEN" && pr.headRefOid === fix.head) {
    const back = `CI passes on ${name} now, so there is nothing to fix`;
    return pr.ciPassed ? { back, to: "in_review", withdraw: fix.head } : undefined;
  }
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

/** Leaves a ticket waiting for others, with a start that goes by itself, also when Run asked. */
function hold(store: TicketStore, { repo, number }: TicketKey, why: string, now: Date): Claim {
  const queued = store.start(repo, number);
  const id = queued?.id ?? randomUUID();
  if (!queued) store.queueStart({ repo, number, id, due_at: now.toISOString() });
  store.setStartWait(id, { wait: "ticket", why });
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
      reason: `${route.reason}; not started: ${why}`,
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
  if (again) store.setYesWaits(ticket, why);
  return { back: why, to: "awaiting_approval" };
}

/** Puts a ticket whose fix can't run (fixMoved) where it goes instead. */
function putBack(store: TicketStore, ticket: RoutedTicket, moved: Moved, now: Date): Claim {
  const { back, to, withdraw } = moved;
  // It asked for a fix of nothing: not a round, and the commit still needs its review.
  if (withdraw) store.withdrawReview({ repo: ticket.repo, number: ticket.number, head: withdraw });
  if (to !== "in_review") return waitAgain(store, ticket, back, now);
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
  const waits = judgeWaits(store, ticket);
  return waits && (waits.stuck ? giveToUser : hold)(store, ticket, waits.why, now);
}

/**
 * Moves an approved ticket to `running` and records its attempt, in one `BEGIN IMMEDIATE`
 * transaction that re-reads it first. An issue filed by someone the conductor doesn't trust goes
 * to the user; a ticket that no longer fits its route (issue not open or edited since approval,
 * agent off, labels changed, no budget) goes back to `awaiting_approval`; both with the reason. One
 * whose run would fix a PR that has moved on (fixMoved) goes back to `in_review`. One that waits for
 * tickets that haven't merged (waits.ts) stays `approved`, with a start queued if it had none, or goes
 * to the user when it could never start.
 * Refuses (`Refusal`, nothing written) a ticket in another state or whose queued start (`run.start`)
 * is gone, an agent at its concurrency where the run would go (inCloud), and any run once the day's spend has reached the daily cap.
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
    const next = nextAttempt(store, ticket, run, now);
    // The same agent goes on under the name it had.
    const before = isAgain(store, ticket) ? store.attempts(repo, number).at(-1) : undefined;
    store.startAttempt(next);
    if (inCloud(store, ticket, run.cloud)) {
      store.startCloudRun(next);
      // From here on, so that two starts at once see each other's.
      store.setAttemptUsd(next, Number(fullUsd(next.usd_budget, run.limits.hard_multiplier)));
    }
    store.nameAgent(next, run.names ?? [], before);
    store.claimLastLook(next);
    store.setState(repo, number, "running", now);
    claim = { attempt: store.attempts(repo, number).at(-1) as Attempt };
  });
  return claim;
}
