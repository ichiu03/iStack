// What each new test proves, in plain words, from how it ran on the PR's own code and on the old
// code. Nothing here runs anything.
import { stripVTControlCharacters } from "node:util";
import type { Failure, FileRun, TestRun } from "./results.ts";

/**
 * "inconclusive" is never a pass: the check fails on it too, and says what it couldn't show.
 * "apart" is for a test the old code can't be asked about, though nothing is wrong with it: it
 * doesn't fail the check, and is never counted among the proved.
 */
export type Result = "proved" | "failed" | "inconclusive" | "apart";

export interface Verdict {
  file: string;
  /** The test, or null for the whole file. */
  test: string | null;
  result: Result;
  why: string;
  /** Proved only by its file not loading on the old code, which says little about the test. */
  unloaded?: boolean;
}

export type Finding = Omit<Verdict, "file" | "test">;

const failed = (why: string): Finding => ({ result: "failed", why });
const proved = (why: string): Finding => ({ result: "proved", why });
const apart = (why: string): Finding => ({ result: "apart", why });
export const inconclusive = (why: string): Finding => ({ result: "inconclusive", why });

/** Text as one line, with no colours or other control characters. */
const oneLine = (text: string) =>
  stripVTControlCharacters(text).replace(/[\p{Cc}\u2028\u2029]+/gu, " ");

/** An error's first line, safe to print. */
const firstLine = (text: string) =>
  oneLine(text.trim().split(/[\r\n\u2028\u2029]/)[0]).slice(0, 200);

/** A new test that shares its full name, so no run says which of them did what. */
export const sharesName = (count: number) =>
  failed(
    `Proves nothing: ${count} tests in this file have this name, so none can be told from the others.`,
  );

/** Vitest's and Node's words for code that isn't there. */
const NOT_THERE =
  /Cannot find (module|package)|does not provide an export|is not a (function|constructor)|is not defined|Cannot read properties of undefined|ERR_MODULE_NOT_FOUND/;
const TOO_SLOW = /timed out|Timeout .*exceeded/i;

/** Which kind of failure it was. */
export function kindOf(failures: Failure[]): string {
  const check = failures.find((one) => one.assertion);
  if (check) return `a check in it didn't hold (${firstLine(check.message)})`;
  const [{ message }] = failures;
  if (NOT_THERE.test(message)) return `what it tests isn't there yet (${firstLine(message)})`;
  if (TOO_SLOW.test(message)) return `it ran out of time (${firstLine(message)})`;
  return `it stopped with an error (${firstLine(message)})`;
}

/** Why a test proves nothing whatever the old code does, or null: judged on the PR's own code. */
export function provesNothing(run: FileRun | undefined, name: string, focused: boolean) {
  if (run?.broke)
    return inconclusive(`Its run on this PR's own code broke: ${firstLine(run.broke)}.`);
  const test = testIn(run, name);
  if (!test) return inconclusive("It didn't run on this PR's own code, so nothing is known.");
  if (test.state === "failed")
    return failed(`It fails on this PR's own code too: ${kindOf(test.failures)}.`);
  if (test.state === "skipped")
    return failed(
      focused
        ? "Proves nothing: it is skipped, because the file is focused on other tests with .only."
        : "Proves nothing: it is skipped.",
    );
  if (focused) return failed("Proves nothing yet: it is focused with .only, which skips the rest.");
  return test.asserted ? null : failed("Proves nothing: it has no assertion, so it can't fail.");
}

export const testIn = (run: FileRun | undefined, name: string): TestRun | undefined =>
  run?.tests.find((test) => test.name === name);

/** Why a test has no result on the old code, or null when it has one. */
function notSeen(old: FileRun | undefined, name: string): Finding | null {
  if (old?.broke) return inconclusive(`Its run on the old code broke: ${firstLine(old.broke)}.`);
  if (old?.loadError || testIn(old, name)) return null;
  return inconclusive("The old code has no test by this name, so it wasn't seen failing there.");
}

/** For work that changes something: the test must fail on the old code. */
export function onOldCode(old: FileRun | undefined, name: string): Finding {
  if (old?.loadError) {
    const kind = NOT_THERE.test(old.loadError)
      ? "it can't load there, because what it tests doesn't exist yet"
      : "it can't load there";
    const why = `Fails on the old code: ${kind} (${firstLine(old.loadError)}).`;
    return { ...proved(why), unloaded: true };
  }
  const test = testIn(old, name);
  if (!test) return notSeen(old, name) as Finding;
  if (test.state === "failed") return proved(`Fails on the old code: ${kindOf(test.failures)}.`);
  if (test.state === "skipped")
    return failed("Proves nothing: it skips itself on the old code instead of failing there.");
  return failed("Passes on the old code, so it doesn't show that this PR changed anything.");
}

/** A new row of a table whose list is in the code: the old code has other rows, not this one. */
export const newRow = () =>
  apart("The old code's list has no such row, so there is nothing there to compare it with.");

/** For work where nothing should change: why the test isn't passing on the old code, or null. */
export function mustPassOnOld(old: FileRun | undefined, name: string): Finding | null {
  const must = "Nothing should change here, so it must pass on the old code, but";
  if (old?.loadError) return failed(`${must} it can't load there (${firstLine(old.loadError)}).`);
  const test = testIn(old, name);
  if (!test) return notSeen(old, name);
  if (test.state === "failed") return failed(`${must} it fails there: ${kindOf(test.failures)}.`);
  return test.state === "skipped" ? failed(`${must} it is skipped there.`) : null;
}

/** How a test met the breaks tried on code it covers. */
export interface Tries {
  /** The break it noticed, as "<file>:<line>, <what>", or null. */
  noticed: string | null;
  /** How many breakable places it reaches, and how many breaks that changed something it saw. */
  reached: number;
  tried: number;
  /** Breaks that only crashed it or ran out its time. */
  crashed: number;
  /** Whether time or the limit on tries ran out first. */
  stopped: boolean;
}

/**
 * For work where nothing should change: whether the test catches the code it covers breaking.
 * `fresh` is what it tests that the old code doesn't have, so it wasn't run there, or null.
 */
export function onBrokenCode(tries: Tries | null, fresh: string | null): Finding {
  const start = fresh
    ? `The old code has no ${fresh}, so it can't be run there`
    : "It passes on the old code";
  if (!tries) return inconclusive(`${start}, and it doesn't pass in the copy made to be broken.`);
  const { noticed, reached, tried, crashed, stopped } = tries;
  if (noticed) {
    const why = `${start}, and it fails once the code is broken: ${noticed}.`;
    return fresh ? apart(why) : proved(why);
  }
  const cant = `${start}, but whether it can catch anything isn't shown:`;
  if (stopped)
    return inconclusive(
      `${cant} it noticed none of ${tried} breaks, and there wasn't time for the rest of ${reached}.`,
    );
  if (tried === 0)
    return inconclusive(`${cant} there was no sensible way to break the code it covers.`);
  if (crashed > 0)
    return inconclusive(`${cant} breaking the code only crashed it, and no check in it noticed.`);
  return failed(`Proves nothing: it still passes with the code it covers broken, ${tried} ways.`);
}

const HEADLINES: Record<Result, string> = {
  proved: "Every new test proves something.",
  apart: "Nothing is wrong, but some new tests couldn't be compared with the old code: see APART.",
  failed: "Failed: some new tests don't prove anything.",
  inconclusive: "Inconclusive, which isn't a pass: some new tests couldn't be judged.",
};
const MARKS: Record<Result, string> = {
  proved: "ok",
  apart: "APART",
  failed: "FAILED",
  inconclusive: "UNPROVEN",
};
const WORST_FIRST: Result[] = ["failed", "inconclusive", "apart", "proved"];

/** The worst result there is. */
export const overall = (verdicts: Verdict[]): Result =>
  WORST_FIRST.find((result) => verdicts.some((one) => one.result === result)) ?? "proved";

/** What the check looked at, for the report's top. */
export interface Scope {
  /** Why nothing should change ("this PR's title says refactor"), or null when something should. */
  unchanged: string | null;
  base: string;
  /** Tests that were only moved or retitled. */
  moved: number;
}

/** Each finding once, worst first, with the tests of the file it is about under it. */
function findings(verdicts: Verdict[]): string[] {
  const sorted = WORST_FIRST.flatMap((result) => verdicts.filter((one) => one.result === result));
  const tests = new Map<string, string[]>();
  for (const { file, test, result, why } of sorted) {
    const finding = `${MARKS[result]}: ${JSON.stringify(file)}: ${oneLine(why)}`;
    const name = test === null ? "the whole file" : JSON.stringify(test);
    tests.set(finding, [...(tests.get(finding) ?? []), `    ${name}`]);
  }
  return [...tests].flatMap(([finding, names]) => [finding, ...names]);
}

/** The report. Names come from the PR, so they are JSON-quoted, and what is said of one is a
 * single line: nothing of the PR's can start a line and become a workflow command. */
export function report(verdicts: Verdict[], scope: Scope): string {
  const rule = scope.unchanged
    ? `Nothing should change (${scope.unchanged}), so each new test must pass on the old code and fail on a broken copy.`
    : "Each new test must fail on the old code.";
  const [worst, moved] = [overall(verdicts), scope.moved];
  const unloaded = verdicts.filter((verdict) => verdict.unloaded).length;
  const hint =
    worst === "failed" && !scope.unchanged
      ? ["If nothing was meant to change, say refactor in the PR's title or on its ticket."]
      : [];
  return [
    verdicts.length > 0
      ? HEADLINES[worst]
      : "No new tests in this PR, so there is nothing to check.",
    `${rule} The old code is ${scope.base.slice(0, 7)}.`,
    ...(moved > 0 ? [`${moved} moved or retitled, not new.`] : []),
    ...(unloaded > 0
      ? [
          `${unloaded} only couldn't load there: that shows their code is new, not that they check it.`,
        ]
      : []),
    ...findings(verdicts),
    ...hint,
  ].join("\n");
}
