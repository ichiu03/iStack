// What a test run found, in one shape for Vitest and Playwright, so the rest of the new-tests check
// doesn't care which ran. The two reporters beside this file write it as JSON.
import { writeFileSync } from "node:fs";

/** One reason a test failed; `assertion` when a check in the test didn't hold, not a crash. */
export interface Failure {
  message: string;
  assertion: boolean;
}

export interface TestRun {
  /** Its describes and title, joined by " > ". */
  name: string;
  /** What its tool's filter matches its name against: Playwright joins the same words by spaces. */
  pick: string;
  /** How long it ran. */
  ms: number;
  line: number;
  column: number;
  /** A test whose set-up broke counts as failed, not skipped. */
  state: "passed" | "failed" | "skipped";
  /** Whether it ran any assertion. */
  asserted: boolean;
  failures: Failure[];
}

export interface FileRun {
  /** From the root of the copy it ran in. */
  file: string;
  /** Why the file couldn't be loaded, or null. */
  loadError: string | null;
  /** Why its run gave no results at all, so nothing is known of its tests. */
  broke?: string;
  tests: TestRun[];
}

/** Where a reporter writes its results: the path the check put in the run's environment. */
export const RESULTS_VARIABLE = "NEW_TESTS_RESULTS";

export function writeResults(files: FileRun[]): void {
  const path = process.env[RESULTS_VARIABLE];
  if (!path) throw new Error(`${RESULTS_VARIABLE} isn't set`);
  writeFileSync(path, JSON.stringify(files));
}
