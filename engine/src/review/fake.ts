// The fake reviewer: answers whatever it is told, for tests and for `pnpm review --adapter fake`,
// which tries the whole flow (gathering, the verdict rule, the comment) without spending a review.
import type { AdapterAnswer, Reviewer, ReviewInput } from "./port.ts";

/** What the fake answers for a PR: its raw answer (checked like any adapter's) and its cost. */
export type FakeScript = (input: ReviewInput) => unknown;

/** By default: `ship`, no findings, every criterion not judged, and a summary saying so. */
export const judgesNothing: FakeScript = (input) => ({
  verdict: "ship",
  findings: [],
  criteria: (input.ticket?.criteria ?? []).map(({ id }) => ({
    id,
    status: "not-judged",
    proof: "",
    why: "the fake reviewer judges nothing",
  })),
  summary: "The fake reviewer read nothing: it tries the flow without spending a review.",
});

/** A reviewer that answers `script(input)`, recording each input it was given in `seen`. */
export function fakeReviewer(
  script: FakeScript = judgesNothing,
  seen: ReviewInput[] = [],
): Reviewer {
  return {
    name: "fake",
    review: async (input): Promise<AdapterAnswer> => {
      seen.push(input);
      return { raw: script(input), model: null, costUsd: 0 };
    },
  };
}
