// What the ticket and the report say of a PR that iStack merged without the user: that it did, how risky
// the change was, and why that was enough. See docs/architecture.md, "Merging by itself".
import type { MergeProof } from "../api.ts";
import type { TicketStore } from "./store.ts";

/** Whether a merge broke main and is being undone, or was: then nothing calls it merged, nor says why it was. */
export function brokeMain(store: TicketStore, repo: string, pr: number): boolean {
  const state = store.mainWatch(repo, pr)?.state;
  return state === "broke" || state === "undone";
}

/** From what the merge went by; null when that kept no risk, or one that asks for the user's yes (`risky`). */
function wordsOf(proof: MergeProof | null): string | null {
  if (proof?.risk !== "low" && proof?.risk !== "medium") return null;
  const passed = proof.review.findings.length ? "passed it with notes" : "passed it";
  const why = `the final check ${passed}, on the newest code, and every required check was green`;
  return `iStack merged it by itself. It was ${proof.risk} risk, which needs no yes from you once it is proven: ${why}.`;
}

/**
 * Those words, once GitHub showed that the merge is the one iStack asked for (`merged`): until then it may
 * turn out to be the user's, of a commit that nothing checked.
 */
export function whyMerged(
  store: TicketStore,
  repo: string,
  pr: number | null,
): { why_merged?: string } {
  const row = pr === null ? undefined : store.merge(repo, pr);
  if (row?.state !== "merged" || brokeMain(store, repo, row.pr)) return {};
  const why_merged = wordsOf(row.proof);
  return why_merged ? { why_merged } : {};
}
