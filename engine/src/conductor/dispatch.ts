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

/** Why an approved ticket no longer fits its route, or undefined when it still does. */
function misfit(store: TicketStore, ticket: RoutedTicket, input: RoutingInput) {
  const { route } = ticket;
  if (ticket.github !== "open") return `its issue is ${ticket.github}`;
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
function nextAttempt(store: TicketStore, ticket: RoutedTicket, places: RunPlaces, now: Date) {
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
    started_at: now.toISOString(),
  };
  return made;
}

/** A started run, or why the ticket went back to `awaiting_approval`. */
export type Claim = { attempt: Attempt } | { back: string };

/**
 * Moves an approved ticket to `running` and records its attempt, in one `BEGIN IMMEDIATE`
 * transaction that re-reads it first. A ticket that no longer fits its route (issue not open,
 * agent off, labels changed, no budget) goes back to `awaiting_approval` with the reason instead.
 * Refuses (`Refusal`, nothing written) a ticket in another state, an agent at its concurrency,
 * and any run once the day's spend has reached the daily cap.
 */
export function claimRun(
  store: TicketStore,
  key: TicketKey,
  input: RoutingInput,
  limits: RunLimits,
  places: RunPlaces,
  now: Date,
): Claim {
  let claim: Claim = { back: "" };
  onTicket(store, key, "approved", "only an approved ticket can start a run", (ticket) => {
    const { repo, number, route } = ticket;
    const why = misfit(store, ticket, input);
    if (why && route) {
      const reason = `${route.reason}; not started: ${why}`;
      const { agent, model, effort } = route;
      store.updateRoute(repo, number, { agent, model, effort, reason });
    }
    if (why) {
      store.setState(repo, number, "awaiting_approval", now);
      claim = { back: why };
      return;
    }
    checkLimits(store, route?.agent as string, limits, now);
    store.startAttempt(nextAttempt(store, ticket, places, now));
    store.setState(repo, number, "running", now);
    claim = { attempt: store.attempts(repo, number).at(-1) as Attempt };
  });
  return claim;
}
