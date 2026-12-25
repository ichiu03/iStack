// What the ticket and the report say of a PR that iStack merged without the user: that it did, how risky
// the change was, and why that was enough. See docs/architecture.md, "Merging by itself".
import type { MergeProof } from "../api.ts";

/**
 * Those words, from what the merge went by; nothing for a merge that kept no risk, or one that isn't
 * low or medium, as only those need no yes of the user's (`risky`, pr-waits.ts).
 */
export function whyMerged(proof: MergeProof | null | undefined): { why_merged?: string } {
  if (proof?.risk !== "low" && proof?.risk !== "medium") return {};
  const passed = proof.review.findings.length ? "passed it with notes" : "passed it";
  const why = `the final check ${passed}, on the newest code, and every required check was green`;
  return {
    why_merged: `iStack merged it by itself. It was ${proof.risk} risk, which needs no yes from you once it is proven: ${why}.`,
  };
}
