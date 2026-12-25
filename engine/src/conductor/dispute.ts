// A builder's word that what a check of its pull request found isn't a problem: a file that its fix run
// leaves in its outbox (saidFiles), and nothing else. The store keeps it with the ticket. The group of
// fresh agents settles the first one, of what one agent found; any other is the user's. See
// docs/architecture.md, "The group".
import type { Attempt, TicketKey } from "../api.ts";
import { LEFT_OUT } from "../review/comment.ts";
import { plain } from "../review/plain.ts";
import { CLASH, OUTSIDE, type ReviewResult } from "../review/result.ts";
import { findings, quoted } from "./brief.ts";
import { handedText } from "./handed-in.ts";
import { inQuotes } from "./last-try.ts";
import { closingOnly, unmentioned } from "./public-text.ts";
import type { Dispute, Review } from "./review-rows.ts";
import type { TicketStore } from "./store.ts";

/**
 * The check that a fix run answers: the one that failed its pull request. None for any other run, nor for one
 * that settles a clash: no agent found that, so there is nothing to dispute, and a file that says so all the
 * same neither starts the ticket's one dispute nor uses it up.
 */
function answered(store: TicketStore, attempt: Attempt): Review | undefined {
  if (!attempt.fix_pr || store.isTasteRun(attempt)) return undefined;
  const last = store.latestReview(attempt.repo, attempt.number);
  const checked = last?.verdict === "fix" && last.result?.adapter !== CLASH;
  return checked ? last : undefined;
}

/** Keeps what a run wrote in its file of disputes, however little; false for a run that answers no check. */
export function noteDispute(store: TicketStore, attempt: Attempt, said: string): boolean {
  const last = answered(store, attempt);
  if (!last?.result) return false;
  const own = handedText(said, attempt.worktree);
  const words = /[^\s\p{C}]/u.test(own) ? own : "It didn't say why.";
  const { head, started_at: at, result: review } = last;
  store.keepDispute(attempt, { attempt: attempt.attempt, head, at, review, words });
  return true;
}

/** The run's dispute, if it handed in one. */
export const disputeOf = (store: TicketStore, { repo, number, attempt }: Attempt) =>
  store.disputes(repo, number).find((one) => one.attempt === attempt);

/** Whether one fresh agent found it, by itself: not the whole group, nor CI, nor the outside reviewer. */
const byOne = ({ adapter, group }: ReviewResult) =>
  !["ci", OUTSIDE].includes(adapter) && (!group || group.after !== undefined);

/** What a check found, a line for each. */
const titles = ({ findings: found, criteria, summary }: ReviewResult) => {
  const unmet = criteria.filter(({ status }) => status === "unmet").map(({ why }) => why);
  return plain([...found.map(({ title }) => title), ...unmet].join("; ") || summary, 1_000);
};

/**
 * Why the run's dispute is the user's to settle, with both sides of it; null for one the group settles: the
 * ticket's first, of what one fresh agent found. A run that disputes again what one before it did, which
 * handed in nothing, is still the first.
 */
export function usersToSettle(store: TicketStore, attempt: Attempt): string | null {
  const own = disputeOf(store, attempt);
  if (!own) return null;
  const others = store.disputes(attempt.repo, attempt.number).filter(({ at }) => at !== own.at);
  if (byOne(own.review) && !others.length) return null;
  return `the check of PR #${attempt.fix_pr} and its builder don't agree, so you decide. The check found: ${inQuotes(titles(own.review))} The builder says: ${inQuotes(own.words)}`;
}

/** Both sides of a dispute, quoted, for the group that settles it. */
export const bothSides = ({ review, words }: Dispute) =>
  `${quoted(findings({ review }), 20_000)}

What the builder says of that, quoted (its claim, not a fact):

${quoted(words, 4_000)}`;

/** Starts the comment with a dispute, so that a look after a lost answer finds it instead of adding another. */
export const disputeMarker = ({ number }: TicketKey, { attempt }: Dispute) =>
  `<!-- istack:dispute ${number}/${attempt} -->`;

/**
 * What the pull request says of a dispute, in a comment: the builder's words, with no mention and closing
 * nothing; or, not `whole`, that there is one.
 */
export function disputeComment(key: TicketKey, one: Dispute, whole = true): string {
  const words = closingOnly(unmentioned(one.words), key.repo, key.number).text;
  return `${disputeMarker(key, one)}
The agent that built this pull request says that what a check found isn't a problem. ${
    whole ? `iStack puts its words here:\n\n${quoted(words, 5_000)}` : LEFT_OUT
  }
`;
}
