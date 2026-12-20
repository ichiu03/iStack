// What a review's verdict does to its ticket, in plain code and one transaction: the only way a
// reviewer's word reaches the conductor. It moves the ticket in the store; it never touches GitHub.
// See docs/architecture.md, "Reviewer".
import type { ReviewView, Ticket, TicketKey } from "../api.ts";
import { plain } from "../review/plain.ts";
import type { ReviewResult } from "../review/result.ts";
import { dayStart } from "./dispatch.ts";
import type { NewReview, Review } from "./review-rows.ts";
import { decideRoute, type RoutingInput, toUser } from "./route.ts";
import type { TicketStore } from "./store.ts";

const many = (n: number, one: string, more = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : more}`] : [];

/** What a `fix` verdict asks for, in counts: "review asked for fixes: 2 blockers, 1 major". */
export function fixesAsked({ adapter, findings, criteria }: ReviewResult): string {
  if (adapter === "ci") {
    return `CI failed: ${many(findings.length, "failing job").join("") || "no job named"}`;
  }
  const severe = (severity: string) => findings.filter((one) => one.severity === severity).length;
  const counts = [
    ...many(severe("blocker"), "blocker"),
    ...many(severe("major"), "major"),
    ...many(
      criteria.filter((one) => one.status === "unmet").length,
      "unmet criterion",
      "unmet criteria",
    ),
  ];
  return `review asked for fixes: ${counts.join(", ") || "minor findings only"}`;
}

export interface VerdictContext {
  input: RoutingInput;
  /** `max_review_rounds`. */
  most: number;
  now: Date;
}

/**
 * Moves an `in_review` ticket on its review's verdict. `ship` leaves it in review, for the done
 * check and then the user. `fix` sends it for approval of a run on the same PR, at the retry
 * effort, until its fix verdicts pass `max_review_rounds`; that one, `block` and `error` go to the
 * user. A fix round is never a failed attempt: the run it judged made a PR.
 */
export function applyVerdict(
  store: TicketStore,
  ticket: Ticket,
  { pr, result }: { pr: number; result: ReviewResult },
  { input, most, now }: VerdictContext,
): void {
  const { repo, number } = ticket;
  if (result.verdict === "ship") return;
  if (result.verdict !== "fix") {
    const what = result.verdict === "block" ? "was blocked" : "didn't complete";
    toUser(store, ticket, `the review of PR #${pr} ${what}: ${plain(result.summary)}`, now);
    return;
  }
  const asked = fixesAsked(result);
  const rounds = store.fixRounds(repo, number);
  if (rounds > most) {
    const why = `${asked}, after ${most} fix rounds, the most before it comes back to you; see PR #${pr}`;
    toUser(store, ticket, why, now);
    return;
  }
  const { route, state } = decideRoute(ticket, input, true);
  const reason = `${asked} (PR #${pr}, fix round ${rounds} of ${most}); ${route.reason}`;
  store.setRoute(repo, number, { ...route, reason, routed_at: now.toISOString() });
  store.setState(repo, number, state, now);
}

/**
 * Claims the review of a ticket's PR at a head, in one write transaction, so two engines never
 * review one ticket at once: the ticket is in review, nothing reviews it now, and this head has no
 * verdict that stands. `cap` is the daily cap, for a review that will cost something.
 */
export function claimReview(
  store: TicketStore,
  review: NewReview,
  cap: number | null,
  now: Date,
): "claimed" | "busy" | "capped" {
  const { repo, number } = review;
  return store.transaction(() => {
    const had = store.review(review);
    const judged = had?.verdict && !had.stale;
    const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
    if (store.ticket(repo, number)?.state !== "in_review" || judged || open) return "busy";
    if (cap !== null && store.spentSince(dayStart(now)) >= cap) return "capped";
    store.startReview(review);
    return "claimed";
  });
}

/** Where an `in_review` ticket's review stands, or null while it waits for CI on its PR's head. */
export function reviewView(store: TicketStore, { repo, number }: TicketKey): ReviewView | null {
  const view = ({ head, adapter, done, notes }: Review, verdict: ReviewView["verdict"]) => ({
    ...{ verdict, head, adapter, done, notes },
  });
  const open = store.openReviews().find((one) => one.repo === repo && one.number === number);
  if (open) return view(open, null);
  const last = store.latestReview(repo, number);
  return last?.verdict === "ship" && !last.stale ? view(last, "ship") : null;
}
