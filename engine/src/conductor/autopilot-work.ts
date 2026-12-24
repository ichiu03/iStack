// How far the tickets autopilot covers are, as far as whether anything is left for it: read from the
// store alone at each look (autopilot-watch.ts). See docs/architecture.md, "Autopilot".
import type { RoutedTicket, TicketState } from "../api.ts";
import { prOf } from "./approval.ts";
import {
  type CloudRoom,
  type Limit,
  limitReached,
  moneyWords,
  type StartLimits,
} from "./dispatch.ts";
import type { TicketStore } from "./store.ts";

/**
 * What a covered ticket is at. `works`: a run, a review or a start that is due. `outside`: it waits for
 * GitHub, CI or a network that is gone, which may never answer. `behind`: for another ticket. `tomorrow`:
 * the daily limit is reached. `theirs`: over, or nothing goes on until the user does something.
 */
export type Standing = "works" | "outside" | "behind" | "tomorrow" | "theirs";

/** What it goes by besides the store. */
export interface WorkFacts {
  limits: StartLimits;
  /** Where runs may go besides the Mac; none while that is off. */
  cloud: CloudRoom | undefined;
  /** Automatic reviews are on: with them off or paused no pull request goes on by itself. */
  reviews: boolean;
  /** iStack may merge covered pull requests. */
  merges: boolean;
  now: Date;
}

const GONE: readonly TicketState[] = ["new", "awaiting_approval", "needs_user", "merged"];
/** How merges.ts says that a pull request is the user's to merge. */
const YOURS = /waits for (?:you|your tests-approved label)$/;
const BEHIND = /waits for that one to merge$/;

function limited(limit: Limit | null): Standing {
  if (!limit || "slots" in limit) return "works";
  const { room } = moneyWords(limit);
  if (room === "never") return "theirs";
  return room === "tomorrow" ? "tomorrow" : "works";
}

function starting(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  const start = store.start(ticket.repo, ticket.number);
  if (!start || !ticket.route?.agent) return "theirs"; // nothing will start it
  if (start.wait === "ticket") return "behind";
  if (start.wait === "retrying") return "outside";
  return start.wait === "daily_limit"
    ? limited(limitReached(store, ticket, facts, facts.now))
    : "works";
}

function inReview(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  const { repo, number } = ticket;
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  if (open) return "works";
  if (!facts.reviews) return "theirs";
  const last = store.latestReview(repo, number);
  if (last?.verdict !== "ship" || last.stale) return "outside"; // its checks, then its review
  return merging(store, ticket, last.head, facts);
}

/** A pull request that passed its review at `head`: iStack merges it, or it waits. */
function merging(
  store: TicketStore,
  ticket: RoutedTicket,
  head: string,
  { merges }: WorkFacts,
): Standing {
  const pr = prOf(store, ticket);
  const row = pr === null ? undefined : store.merge(ticket.repo, pr);
  if (row?.state === "merging") return "outside";
  if (!merges) return "theirs";
  const why = (row?.head === head && row.why) || "";
  if (YOURS.test(why)) return "theirs";
  return BEHIND.test(why) ? "behind" : "outside";
}

/** Where a ticket autopilot covers stands. */
export function standing(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  if (GONE.includes(ticket.state)) return "theirs";
  if (ticket.state === "running") return "works";
  return ticket.state === "approved"
    ? starting(store, ticket, facts)
    : inReview(store, ticket, facts);
}
