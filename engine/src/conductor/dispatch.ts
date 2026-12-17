// Dispatch: an approved ticket claims a run in one write transaction, so two dispatchers can never
// both start it. The run itself is the Runner's (run.ts). See docs/architecture.md, "Conductor".
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Attempt, RoutedTicket, TicketKey } from "../api.ts";
import type { RunLimits } from "../registry.ts";
import type { RoutingInput } from "./route.ts";
import { type NewAttempt, onTicket, Refusal, type TicketStore } from "./store.ts";

/** Where runs go: worktrees under the checkout's `.worktrees/`, logs under `runsDir`. */
export interface RunPlaces {
  /** The local git checkout of the conductor's repo. */
  checkout: string;
  runsDir: string;
}

/** The engine process supervising runs it starts (see Attempt's `owner_*`). */
export interface Owner {
  pid: number;
  started: string;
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
}

/** Why an approved ticket no longer fits its route, or undefined when it still does. */
function misfit(store: TicketStore, ticket: RoutedTicket, run: ClaimInput) {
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

/** Turns down a run that would break the agent's concurrency or the daily cap. */
function checkLimits(store: TicketStore, agent: string, limits: RunLimits, now: Date) {
  const most = limits.concurrency[agent] ?? 1;
  if (store.runningCount(agent) >= most) {
    throw new Refusal(
      409,
      `${agent} is already running ${most}, its concurrency; try once one ends`,
    );
  }
  const spent = store.spentSince(dayStart(now));
  if (spent >= limits.daily_cap_usd) {
    const sums = `$${spent.toFixed(2)} spent today, the daily cap is $${limits.daily_cap_usd}`;
    throw new Refusal(409, `${sums}: no new runs until tomorrow`);
  }
}

/** The ticket's next attempt: its own number, branch, worktree, log and session. */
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
    // AGENTS.md's branch convention; the ledger joins on it.
    branch: `istack/${number}/${agent}/${attempt}`,
    worktree: join(places.checkout, ".worktrees", slug),
    log: join(places.runsDir, repo, `${slug}.log`),
    session: randomUUID(),
    owner_pid: owner.pid,
    owner_started: owner.started,
    started_at: now.toISOString(),
  };
  return made;
}

/** A started run, or why the ticket went back to `awaiting_approval` or to the user. */
export type Claim = { attempt: Attempt } | { back: string; to: "awaiting_approval" | "needs_user" };

/**
 * Sends a ticket whose issue someone else filed to the user. The repo is public: anyone can
 * file an issue, and its body becomes a worker's instructions.
 */
function untrusted(store: TicketStore, ticket: RoutedTicket, run: ClaimInput, now: Date) {
  const who = run.trusted.join(" or ");
  const why = `its issue was filed by ${run.author || "someone unknown"}, not ${who}; a worker only runs issues you filed: file it again yourself to run it`;
  const none = { agent: null, model: null, effort: null, minutes: null, usd: null };
  store.setRoute(ticket.repo, ticket.number, {
    ...none,
    reason: why,
    routed_at: now.toISOString(),
  });
  store.setState(ticket.repo, ticket.number, "awaiting_approval", now);
  store.setState(ticket.repo, ticket.number, "needs_user", now);
  return why;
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
 * Moves an approved ticket to `running` and records its attempt, in one `BEGIN IMMEDIATE`
 * transaction that re-reads it first. An issue filed by someone the conductor doesn't trust goes
 * to the user; a ticket that no longer fits its route (issue not open or edited since approval,
 * agent off, labels changed, no budget) goes back to `awaiting_approval`; both with the reason.
 * Refuses (`Refusal`, nothing written) a ticket in another state, an agent at its concurrency,
 * and any run once the day's spend has reached the daily cap.
 */
export function claimRun(store: TicketStore, key: TicketKey, run: ClaimInput, now: Date): Claim {
  let claim: Claim = { back: "", to: "awaiting_approval" };
  onTicket(store, key, "approved", "only an approved ticket can start a run", (ticket) => {
    const { repo, number, route } = ticket;
    if (!run.trusted.includes(run.author)) {
      claim = { back: untrusted(store, ticket, run, now), to: "needs_user" };
      return;
    }
    const why = misfit(store, ticket, run);
    if (why) {
      sendBack(store, ticket, why, now);
      claim = { back: why, to: "awaiting_approval" };
      return;
    }
    checkLimits(store, route?.agent as string, run.limits, now);
    store.startAttempt(nextAttempt(store, ticket, run, now));
    store.setState(repo, number, "running", now);
    claim = { attempt: store.attempts(repo, number).at(-1) as Attempt };
  });
  return claim;
}
