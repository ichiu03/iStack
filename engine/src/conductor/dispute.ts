// A builder's word that what a check of its pull request found isn't a problem: a file that its fix run
// leaves in its outbox (saidFiles), and nothing else. The store keeps it with the ticket. The group of
// fresh agents settles the first one, of what one agent found; any other is the user's. See
// docs/architecture.md, "The group".
import type { Attempt, TicketKey } from "../api.ts";
import { plain } from "../review/plain.ts";
import type { ReviewResult } from "../review/result.ts";
import { findings, quoted } from "./brief.ts";
import { handedText } from "./handed-in.ts";
import { closingOnly, unmentioned } from "./public-text.ts";
import type { Dispute, Review } from "./review-rows.ts";
import type { TicketStore } from "./store.ts";

/** The check that a fix run answers: the one that failed its pull request. None for any other run. */
function answered(store: TicketStore, attempt: Attempt): Review | undefined {
  if (!attempt.fix_pr || store.isTasteRun(attempt)) return undefined;
  const last = store.latestReview(attempt.repo, attempt.number);
  return last?.verdict === "fix" && last.result ? last : undefined;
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

/** Whether one fresh agent found it, by itself: not the whole group, nor CI. */
const byOne = ({ adapter, group }: ReviewResult) =>
  adapter !== "ci" && (!group || group.after !== undefined);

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
  return `the check of PR #${attempt.fix_pr} and its builder don't agree, so you decide. The check found: “${titles(own.review)}” The builder says: “${own.words}”`;
}

/** Both sides of a dispute, quoted, for the group that settles it. */
export const bothSides = ({ review, words }: Dispute) =>
  `${quoted(findings({ review }), 20_000)}

What the builder says of that, quoted (its claim, not a fact):

${quoted(words, 4_000)}`;

const TITLE = "## Disputed";
const SAYS = "What the builder says of what a check found, in its own words:";

/** A pull request's description without the part `withDisputes` added. */
export function withoutDisputes(body: string): string {
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  const at = lines.findIndex((line, i) => line === TITLE && lines[i + 1] === SAYS);
  if (at < 0) return body;
  const after = lines.slice(at + 2);
  const end = after.findIndex((line) => line !== "" && !line.startsWith(">"));
  return [...lines.slice(0, at), ...(end < 0 ? [] : after.slice(end))].join("\n");
}

/** The description with the builder's words in a part of their own, at its end; as it was when they are there. */
export function withDisputes(body: string, { repo, number }: TicketKey, disputes: Dispute[]) {
  if (!disputes.length) return body;
  const words = disputes.map((one) => {
    const own = closingOnly(unmentioned(one.words), repo, number).text;
    return quoted(own, 5_000);
  });
  const part = [TITLE, SAYS, "", words.join("\n\n")].join("\n");
  if (body.replaceAll("\r\n", "\n").includes(part)) return body;
  return `${withoutDisputes(body).trimEnd()}\n\n${part}\n`;
}
