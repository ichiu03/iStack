// The proof the user wants to see, as their ticket says it (`### Proof wanted`), in the worker's brief.
import { saidUnder } from "../review/markdown.ts";
import type { ReviewResult } from "../review/result.ts";
import { PROOF_ASKED } from "../review/shown-files.ts";

/** What the brief says of it; "" for a ticket that doesn't say, as those from before 2026-12-24. */
export const proofRule = (ticket: string): string =>
  saidUnder(ticket, "Proof wanted") === null
    ? ""
    : `- The ticket says what proof the user wants to see, under "Proof wanted". Hand in that kind: show it in
  the PR's "Done criteria and proof", or name its file there. A passing test doesn't stand in for it. Only
  when no agent could make it (it takes the user's own recording, their phone, a paid service), hand in the
  closest you can, and say there what that is and why: your work then waits for the user.
`;

/**
 * Whether proof is all a review sent a PR back for, so that a fix of it needs no commit: every blocker or
 * major finding is of that category, there is one, and no criterion is unmet. Smaller findings hold nothing up.
 */
export function asksOnlyProof({ verdict, findings, criteria }: ReviewResult): boolean {
  const serious = findings.filter(({ severity }) => severity === "blocker" || severity === "major");
  return (
    verdict === "fix" &&
    serious.length > 0 &&
    serious.every(({ category }) => category === PROOF_ASKED) &&
    criteria.every(({ status }) => status !== "unmet")
  );
}
