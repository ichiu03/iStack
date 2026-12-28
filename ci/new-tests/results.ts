// What a test run found, in one shape for Vitest and Playwright, so the rest of the new-tests check
// doesn't care which ran. The two reporters beside this file write it as JSON.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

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
  /** Why its run gave no results of its tests, but for those in `tests` if it was stopped amid them. */
  broke?: string;
  tests: TestRun[];
}

/** Where a reporter writes its results, and the key that shows they are its own. */
export interface Place {
  path: string;
  key: string;
}

export const RESULTS_VARIABLE = "NEW_TESTS_RESULTS";

/** Takes the place out of the environment. A reporter does this as it loads, before any test does,
 * so no test's process is given the key and results written by one are refused. */
export function takePlace(): Place {
  const place = process.env[RESULTS_VARIABLE];
  delete process.env[RESULTS_VARIABLE];
  if (!place) throw new Error(`${RESULTS_VARIABLE} isn't set`);
  return JSON.parse(place) as Place;
}

/** What a reporter knows so far. */
export interface Wrote {
  files: FileRun[];
  /** The files whose tests have all ended; one that isn't here was being run. */
  ended: string[];
}

/** Written whole and then put in place, since the run may be ended at any moment. */
export function writeResults({ path, key }: Place, files: FileRun[], ended?: string[]): void {
  const wrote: Wrote = { files, ended: ended ?? files.map(({ file }) => file) };
  writeFileSync(`${path}.part`, JSON.stringify({ key, ...wrote }));
  renameSync(`${path}.part`, path);
}

/** What the reporter wrote, or null when it wrote nothing or something else did. */
export function readWrote({ path, key }: Place): Wrote | null {
  try {
    const wrote = JSON.parse(readFileSync(path, "utf8")) as { key?: string } & Wrote;
    return wrote.key === key ? wrote : null;
  } catch {
    return null;
  }
}

export const readResults = (place: Place): FileRun[] | null => readWrote(place)?.files ?? null;
