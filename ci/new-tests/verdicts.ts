// What each new test proves, in plain words, from how it ran on the PR's own code and on the old
// code. Nothing here runs anything.
import { stripVTControlCharacters } from "node:util";
import { OUT_OF_TIME } from "./clock.ts";
import type { Failure, FileRun, TestRun } from "./results.ts";

/**
 * "inconclusive" is never a pass: the check fails on it too, and says what it couldn't show.
 * "apart" is for a test nothing is known to be wrong with, though something about it wasn't shown,
 * which its words say: it doesn't fail the check, and is never counted among the proved.
 */
export type Result = "proved" | "failed" | "inconclusive" | "apart";

export interface Verdict {
  file: string;
  /** The test, or null for the whole file. */
  test: string | null;
  result: Result;
  why: string;
  /** Whether the check's time ran out before it was judged. */
  unreached?: boolean;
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
  /Cannot find (module|package)|does not provide an export|is not a (function|constructor)|is not iterable|is not defined|Cannot read properties of undefined|ERR_MODULE_NOT_FOUND/;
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

/** A test this check never got to the end of. */
export const notReached = (what: string): Finding => ({
  ...inconclusive(`Not reached: ${OUT_OF_TIME} before ${what}.`),
  unreached: true,
});

/** A test whose run gave no result, for want of time or by breaking. */
const noResult = (broke: string, where: string) =>
  broke === OUT_OF_TIME
    ? notReached(`it had run on ${where}`)
    : inconclusive(`Its run on ${where} broke: ${firstLine(broke)}.`);

/** Why a test proves nothing whatever the old code does, or null: judged on the PR's own code. */
export function provesNothing(run: FileRun | undefined, name: string, focused: boolean) {
  const test = testIn(run, name);
  if (!test && run?.broke) return noResult(run.broke, "this PR's own code");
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
  if (old?.loadError || testIn(old, name)) return null;
  if (old?.broke) return noResult(old.broke, "the old code");
  return inconclusive("The old code has no test by this name, so it wasn't seen failing there.");
}

/** Whether a test failed there only for want of new code, so not one check in it was heard. */
export const onlyNotThere = (failures: Failure[]) =>
  failures.length > 0 && failures.every((one) => !one.assertion && NOT_THERE.test(one.message));

/** For work that changes something, where the test must fail on the old code and that is enough. */
export function onOldCode(old: FileRun | undefined, name: string): Finding {
  const test = testIn(old, name);
  if (!test) return notSeen(old, name) as Finding;
  if (test.state === "failed") return proved(`Fails on the old code: ${kindOf(test.failures)}.`);
  if (test.state === "skipped")
    return failed("Proves nothing: it skips itself on the old code instead of failing there.");
  return failed("Passes on the old code, so it doesn't show that this PR changed anything.");
}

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
  /** What ran out first, if anything: the whole check's time, the time for all the breaks, or this
   * test's number of tries. */
  stopped: "deadline" | "time" | "tries" | null;
}

/** Why a test runs on broken code: what the old code did with it, and what a break it notices then
 * makes it. */
export interface Why {
  start: string;
  noticed: "proved" | "apart";
  /** Whether only a break on a line the PR wrote counts, since only that shows what is new. */
  own: boolean;
  /** What honest work may leave unshown here without a red check: it is then "apart". Null tries
   * mean that it doesn't pass in the copy at all. */
  excused: (tries: Tries | null) => boolean;
}

const never = () => false;

/** Refactor work: the test passes on the old code, as it must. */
export const passesThere: Why = {
  start: "It passes on the old code",
  noticed: "proved",
  own: false,
  excused: never,
};

/** Refactor work: `code` is new, so the test can't run on the old code. */
export const needsNew = (code: string): Why => ({
  start: `The old code has no ${code}, so it can't run there, and whatever else it checks wasn't compared`,
  noticed: "apart",
  own: false,
  excused: never,
});

/** Out of time, or a test of the whole app, which reaches far more code than there are tries for. */
const tooMuch = (app: boolean) => (tries: Tries | null) =>
  tries?.stopped === "time" || (tries?.stopped === "tries" && app);

/** A new row of a table whose list is in the code: the old code has other rows, not this one. */
export const newRow = (app: boolean): Why => ({
  start: "The old code's list has no such row, so there is nothing there to compare it with",
  noticed: "apart",
  own: false,
  excused: tooMuch(app),
});

/** Its file can't load on the old code. That counts as failing there, so what isn't shown of it is
 * said, never held against it. */
export const cantLoad = (error: string): Why => ({
  start: `Can't load on the old code${NOT_THERE.test(error) ? ", because what it tests doesn't exist yet" : ""} (${firstLine(error)})`,
  noticed: "proved",
  own: true,
  excused: () => true,
});

/**
 * It fails on the old code in a way that could come of checking nothing: no check in it failed, or
 * it names new `code`, which any use of fails there. It may run none of the code (a test of a new
 * workflow, say), unless it names new code and never runs it.
 */
export function failsThere(failures: Failure[], app: boolean, code: string | null): Why {
  const heard = failures.some((one) => one.assertion);
  return {
    start: `Fails on the old code${heard ? "" : " before any check in it"}: ${kindOf(failures)}`,
    noticed: "proved",
    own: code !== null || onlyNotThere(failures),
    excused: (tries) => tooMuch(app)(tries) || (tries?.tried === 0 && !code),
  };
}

/** What the breaks a test noticed none of say of it, and whether it is only that nothing is known. */
function unnoticed({ reached, tried, crashed, stopped }: Tries, own: boolean): [string, boolean] {
  const code = own ? "this PR's own code" : "the code it covers";
  if (stopped === "time") return [`it noticed none of ${tried} breaks before time ran out`, true];
  if (stopped) return [`it noticed none of ${tried} breaks, out of ${reached}`, true];
  if (tried === 0)
    return [`it runs nothing of ${code} that there is a sensible way to break`, true];
  if (crashed > 0) return [`breaking ${code} only crashed it, and no check in it noticed`, true];
  return [`it still passes with ${code} broken, ${tried} ways`, false];
}

/** Whether a check in the test notices the code it covers breaking. */
export function onBrokenCode(tries: Tries | null, why: Why): Finding {
  const { start } = why;
  if (tries?.noticed) {
    const shown = `${start}, and it fails once the code is broken: ${tries.noticed}.`;
    return why.noticed === "apart" ? apart(shown) : proved(shown);
  }
  if (tries?.stopped === "deadline")
    return notReached(`it was seen noticing broken code. ${start}`);
  const unshown = why.excused(tries) ? apart : inconclusive;
  if (!tries) return unshown(`${start}, and it doesn't pass in the copy made to be broken.`);
  const [what, unknown] = unnoticed(tries, why.own);
  return unknown || why.excused(tries)
    ? unshown(`${start}, but whether it can catch anything isn't shown: ${what}.`)
    : failed(`Proves nothing. ${start}, but ${what}.`);
}

const HEADLINES: Record<Result, string> = {
  proved: "Every new test proves something.",
  apart: "Not everything is proved: APART says what wasn't shown, for a person to look at.",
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

const worstOf = (verdicts: Verdict[]): Result =>
  WORST_FIRST.find((result) => verdicts.some((one) => one.result === result)) ?? "proved";

/** The worst result there is, or "inconclusive" when time ran out before all were judged. */
export const overall = (verdicts: Verdict[]): Result =>
  verdicts.some((one) => one.unreached) ? "inconclusive" : worstOf(verdicts);

/** What the check looked at, for the report's top. */
export interface Scope {
  /** Why nothing should change ("this PR's title says refactor"), or null when something should. */
  unchanged: string | null;
  base: string;
  /** Tests that were only moved or retitled. */
  moved: number;
  /** The minutes there were for it all. */
  minutes?: number;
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
  const hint =
    worst === "failed" && !scope.unchanged
      ? ["If nothing was meant to change, say refactor in the PR's title or on its ticket."]
      : [];
  return [
    verdicts.length > 0
      ? HEADLINES[worst]
      : "No new tests in this PR, so there is nothing to check.",
    `${rule} The old code is ${scope.base.slice(0, 7)}.`,
    ...(verdicts.some((one) => one.unreached)
      ? [`It stopped itself when its ${scope.minutes} minutes were up, before it was done.`]
      : []),
    ...(moved > 0 ? [`${moved} moved or retitled, not new.`] : []),
    ...findings(verdicts),
    ...hint,
  ].join("\n");
}
