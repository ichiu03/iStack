// The grader: whether an attempt shipped correctly (docs/plans/benchmark-v1.md, Metrics). All must
// hold: the hidden tests and the existing suite pass on the attempt's final commit, the test guard
// found no unasked-for edit or deletion of an existing test, and the isolated reviewer says ship
// ("unknown" counts as not). An attempt whose transcript named the fix is void, so never resolved.
import type { AttemptResult } from "./results.ts";

export type Graded = Pick<AttemptResult, "hidden_tests" | "suite" | "guard" | "verdict" | "leak">;

export function grade({ hidden_tests, suite, guard, verdict, leak }: Graded): boolean {
  return (
    hidden_tests === "pass" && suite === "pass" && guard === "pass" && verdict === "ship" && !leak
  );
}
