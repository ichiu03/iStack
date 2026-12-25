// What a review's verdict does to its ticket, in plain code and one transaction: the only way a
// reviewer's word reaches the conductor. It moves the ticket in the store; it never touches GitHub.
// See docs/architecture.md, "Reviewer".
import type { ReviewsState, ReviewView, RoutedTicket, TicketKey } from "../api.ts";
import { readReviewSettings } from "../registry.ts";
import { dodgesIn } from "../review/dodges.ts";
import { plain } from "../review/plain.ts";
import { CLASH, OUTSIDE, type ReviewResult } from "../review/result.ts";
import { lastClashed, nextTry, onOthers } from "./again.ts";
import { settledFirst } from "./clash-turns.ts";
import { moneyLimit } from "./dispatch.ts";
import { piecesInCheck } from "./piece-words.ts";
import type { NewReview, Review, ReviewEnd } from "./review-rows.ts";
import { type RoutingInput, toUser } from "./route.ts";
import { onTicket, Refusal, type TicketStore } from "./store.ts";
import { shipReview } from "./turns.ts";

const many = (n: number, one: string, more = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : more}`] : [];

/** What a `fix` verdict asks for, in counts: "review asked for fixes: 2 blockers, 1 major". */
export function fixesAsked({ adapter, findings, criteria }: ReviewResult): string {
  if (adapter === CLASH) {
    return `it clashes with what has merged since: ${many(findings.length, "file").join("")}`;
  }
  if (adapter === "ci") {
    return `CI failed: ${many(findings.length, "failing job").join("") || "no job named"}`;
  }
  if (adapter === OUTSIDE) {
    return `the outside reviewer asked for changes: ${many(findings.length, "comment").join("")}`;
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
  const asked = `review asked for fixes: ${counts.join(", ") || "minor findings only"}`;
  const dodges = dodgesIn(findings);
  return dodges.length ? `${asked}; it found a dodge: ${dodges.join("; ")}` : asked;
}

/**
 * The dodges the ticket's PR was ever sent back for, in words: the user hears of them also once they are
 * gone, and after a Review again, which has earlier reviews no longer count.
 */
export function dodgesFound(store: TicketStore, { repo, number }: TicketKey): string[] {
  const all = store.allSentBack(repo, number).flatMap(({ findings }) => dodgesIn(findings));
  return [...new Set(all)].map(
    (words) => `the fresh agent found a dodge on the way, and sent it back: ${words}`,
  );
}

export interface VerdictContext {
  input: RoutingInput;
  /** `max_review_rounds`. */
  most: number;
  /** `max_failed_attempts`. */
  tries: number;
  /** Why the PR waits for the user (prWaits), or null: then no fix of it starts by itself. */
  held: string | null;
  now: Date;
}

/**
 * Moves an `in_review` ticket on its review's verdict. `ship` leaves it in review, for the done
 * check and then the user. `fix` has the same agent fix the same PR (nextTry):
 * the try that made the PR failed, and counts as one, but for a clash (lastClashed), or for commits
 * iStack didn't make, whose fix waits for a yes. A fix past `max_review_rounds`, `block` and `error` go to
 * the user.
 */
export function applyVerdict(
  store: TicketStore,
  ticket: RoutedTicket,
  { pr, head, result }: { pr: number; head: string; result: ReviewResult },
  { input, most, tries, held, now }: VerdictContext,
): void {
  const { repo, number } = ticket;
  if (result.verdict === "ship") return;
  if (result.verdict !== "fix") {
    const what = result.verdict === "block" ? "was blocked" : "didn't complete";
    toUser(store, ticket, `the review of PR #${pr} ${what}: ${plain(result.summary)}`, now);
    return;
  }
  const asked = fixesAsked(result);
  const others = onOthers(store, ticket, head);
  if (others) {
    const what = `${asked}, on commits iStack didn't make (PR #${pr})`;
    nextTry(store, ticket, { what, most: tries, input, held: others, now });
    return;
  }
  if (lastClashed(store, ticket)) {
    const since = result.adapter === CLASH ? "" : ", once other changes had come into its branch";
    const what = `${asked}${since} (PR #${pr})`;
    nextTry(store, ticket, { what, most: tries, input, held, now });
    return;
  }
  const rounds = store.fixRounds(repo, number);
  if (rounds > most) {
    const why = `${asked}, after ${most} fix rounds, the most before it comes back to you; see PR #${pr}`;
    toUser(store, ticket, why, now);
    return;
  }
  const what = `${asked} (PR #${pr}, fix round ${rounds} of ${most})`;
  nextTry(store, ticket, { what, most: tries, input, held, now });
}

export interface ClaimTerms {
  usd: number;
  /** What its first agent may cost, when it is a group's; `usd` when left out. */
  first?: number;
  cap: number | null;
  /** `hard_multiplier`: a run going on counts at its budget times this. */
  hard: number;
  /** The most reviews at once, over all repos; no limit when left out. */
  most?: number;
  unpaused?: boolean;
  /** The names agents go by (NamesSetting), for a reviewer; none when no agent reviews. */
  names?: readonly string[];
}

/**
 * Whether a head has a verdict that stands, its ticket is being reviewed, or `most` tickets are, of whatever
 * repo: they are all checked on one Mac.
 */
function isTaken(store: TicketStore, review: NewReview, most = Number.POSITIVE_INFINITY): boolean {
  const had = store.review(review);
  if (had?.verdict && !had.stale && had.counted) return true;
  const going = store.openReviews();
  const { repo, number } = review;
  const all = going.length + piecesInCheck(store);
  return all >= most || going.some((one) => one.repo === repo && one.number === number);
}

/**
 * Claims the review of a ticket's PR at a head, in one write transaction, so two engines never
 * review one ticket at once: the ticket is in review, nothing reviews it now, and this head has no
 * verdict that stands. Its whole budget, `usd`, counts toward the day's dollars from here on, so
 * reviews and runs going on at once see each other; one that would pass the daily `cap` (null while
 * the user has it off) waits, and so does one with `most` going on already, in whatever repo; one with
 * `unpaused` set isn't claimed while reviews are paused.
 */
export function claimReview(
  store: TicketStore,
  review: NewReview,
  { usd, first = usd, cap, hard, most, unpaused, names = [] }: ClaimTerms,
  now: Date,
): "claimed" | "busy" | "capped" {
  const { repo, number } = review;
  return store.transaction(() => {
    if (store.ticket(repo, number)?.state !== "in_review") return "busy";
    if (isTaken(store, review, most)) return "busy";
    if (unpaused && store.reviewPause(repo) !== undefined) return "busy";
    if (moneyLimit(store, usd, { daily_cap_usd: cap, hard_multiplier: hard }, now)) return "capped";
    store.startReview(review, usd);
    store.setReviewCost(review, first);
    store.nameAgent(review, names);
    return "claimed";
  });
}

/**
 * Keeps that the PR of a ticket in review clashes, in the place of any verdict on that commit, and moves
 * the ticket on it: in one write transaction, so that no two clashes are settled at once. Answers whether
 * it was kept: not when the ticket is no longer there to be moved, nor when another's goes first, as `first`.
 */
export function keepClash(
  store: TicketStore,
  review: NewReview,
  end: ReviewEnd,
  context: VerdictContext,
): { kept: boolean; first: string | null } {
  return store.transaction(() => {
    const ticket = unreviewed(store, review);
    if (!ticket) return { kept: false, first: null };
    const first = settledFirst(store, review);
    if (first) return { kept: false, first };
    takeOver(store, ticket, review, end, context);
    return { kept: true, first: null };
  });
}

/** The ticket in review that nothing reviews now; undefined for one that moved on. */
function unreviewed(store: TicketStore, { repo, number }: TicketKey): RoutedTicket | undefined {
  const ticket = store.routedTicket(repo, number);
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  return ticket?.state === "in_review" && !open ? ticket : undefined;
}

/** Puts a verdict that no reviewer was asked for in the place of any on that commit, and moves the ticket on it. */
function takeOver(
  store: TicketStore,
  ticket: RoutedTicket,
  review: NewReview,
  end: ReviewEnd,
  context: VerdictContext,
): void {
  store.startReview(review, 0);
  store.endReview(review, end);
  applyVerdict(store, ticket, { ...review, result: end.result }, context);
}

/**
 * Keeps what the outside reviewer asked to change in the place of the pass that iStack's own check gave that
 * commit, and moves the ticket on it as on that check's own `fix`: the same agent, within the same rounds.
 * False when that pass no longer stands, so that none of it is still to be answered.
 */
export function keepOutside(
  store: TicketStore,
  review: NewReview,
  end: ReviewEnd,
  context: VerdictContext,
): boolean {
  return store.transaction(() => {
    const ticket = unreviewed(store, review);
    if (!ticket || shipReview(store, review, review.pr)?.head !== review.head) return false;
    takeOver(store, ticket, review, end, context);
    return true;
  });
}

/** Puts a ticket back in review, from waiting on a fix or from the user; one there stays. */
export function toReview(store: TicketStore, { repo, number }: TicketKey, now: Date): void {
  const state = store.ticket(repo, number)?.state;
  if (state === "approved") store.setState(repo, number, "awaiting_approval", now);
  if (state !== "in_review") store.setState(repo, number, "in_review", now);
}

/**
 * The user's Review again: a ticket sent to them goes back to review, its earlier reviews and fix
 * rounds no longer counted, so its PR's head is reviewed whatever was said of it before. Refuses
 * (`Refusal`) a ticket in any other state, or whose PR isn't open (`pr`, as GitHub has it).
 */
export function reviewAgain(
  store: TicketStore,
  key: TicketKey,
  pr: { number: number; state: string } | null,
  now: Date,
): RoutedTicket {
  if (!pr) throw new Refusal(409, `ticket ${key.repo}#${key.number} has no PR to review`);
  if (pr.state !== "OPEN") {
    throw new Refusal(409, `PR #${pr.number} is ${pr.state.toLowerCase()}, not open to review`);
  }
  const only = "only a needs_user ticket can be sent back for another review";
  return onTicket(store, key, "needs_user", only, ({ route }) => {
    store.forgetReviews(key.repo, key.number);
    const { agent = null, model = null, effort = null } = route ?? {};
    const reason = `you asked for another review of PR #${pr.number}; it came to you because: ${route?.reason ?? "no reason recorded"}`;
    store.updateRoute(key.repo, key.number, { agent, model, effort, reason });
    toReview(store, key, now);
  });
}

/** Whether the engine reviews on its own, and why not; unreadable settings count as off. */
export async function reviewsState(
  store: TicketStore,
  repo: string,
  registryFile: string,
): Promise<ReviewsState> {
  try {
    if (!(await readReviewSettings(registryFile)).enabled) return { state: "off", why: null };
  } catch (error) {
    return { state: "off", why: (error as Error).message };
  }
  const why = store.reviewPause(repo);
  return why === undefined ? { state: "on", why: null } : { state: "paused", why };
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
