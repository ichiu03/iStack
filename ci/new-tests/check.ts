// The new-tests check: the agent that wrote a change says its tests prove it, and this finds out.
// It runs each test a PR adds against the old code, where it must fail; for work where nothing should
// change it must pass there instead, and fail once the code it covers is broken. A test that can't
// fail (skipped, focused with .only, no assertion) proves nothing. AGENTS.md has the rule.
//
// It runs the PR's code, so it lives in its own read-only workflow, never in the test-change guard.
import { BrokenCopy } from "./broken-copy.ts";
import { type Change, Copies, isTestFile } from "./copies.ts";
import type { FileRun, TestRun } from "./results.ts";
import { build, canRun, listTests, RunBroke, runTests } from "./runs.ts";
import { focusedLines, lineOf, type TestCall, testCalls } from "./syntax.ts";
import {
  type Finding,
  inconclusive,
  mustPassOnOld,
  onBrokenCode,
  onOldCode,
  overall,
  provesNothing,
  type Result,
  report,
  type Verdict,
} from "./verdicts.ts";

export interface Ask {
  repo: string;
  /** Where the copies go; emptied after. */
  scratch: string;
  base: string;
  head: string;
  /** Why nothing should change, or null. */
  unchanged: string | null;
}

/** A test file the PR adds or changes, as it is now. */
interface Touched {
  file: string;
  old: string | null;
  source: string;
}

/** The test's own call: the smallest that holds the place the run gave for it. */
function callOf(source: string, calls: TestCall[], test: TestRun): TestCall | undefined {
  const holds = ({ start, end }: TestCall) =>
    lineOf(source, start) <= test.line && lineOf(source, end) >= test.line;
  return calls.filter(holds).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
}

/** The bodies of the tests the PR takes out: a new test with one of these was moved or retitled. */
function takenOut(copies: Copies, changes: Change[]): Set<string> {
  const calls = (at: "base" | "head", files: (string | null)[]) =>
    files
      .filter((file) => file !== null && canRun(file))
      .flatMap((file) => testCalls(copies.read(at, file as string)));
  const old = calls(
    "base",
    changes.map((change) => change.old),
  );
  const now = new Set(
    calls(
      "head",
      changes.map((change) => change.now),
    ).map(said),
  );
  return new Set(old.filter((call) => !now.has(said(call))).map((call) => call.body));
}

const said = ({ title, body }: TestCall) => `${title} ${body}`;

/** The tests in the touched files that the old code doesn't have, and how many were only moved. */
class NewTests {
  readonly byFile = new Map<string, string[]>();
  moved = 0;

  constructor(touched: Touched[], ran: FileRun[], old: FileRun[], gone: Set<string>) {
    for (const { file, old: before, source } of touched) {
      const had = new Set(old.find((one) => one.file === before)?.tests.map((test) => test.name));
      const calls = testCalls(source);
      const added = (ran.find((one) => one.file === file)?.tests ?? []).filter(
        (test) => !had.has(test.name),
      );
      const kept = added.filter((test) => !gone.has(callOf(source, calls, test)?.body ?? ""));
      this.moved += added.length - kept.length;
      this.byFile.set(file, [...new Set(kept.map((test) => test.name))]);
    }
  }
}

interface NewTest {
  file: string;
  name: string;
}

/** Playwright's tests open the built app. */
const needsApp = (files: string[]) => files.some((file) => file.endsWith(".spec.ts"));

class Check {
  readonly #unchanged: string | null;
  readonly #copies: Copies;
  readonly #changes: Change[];
  readonly #touched: Touched[];
  readonly #verdicts: Verdict[] = [];
  #moved = 0;

  constructor(ask: Ask) {
    this.#unchanged = ask.unchanged;
    this.#copies = new Copies(ask.repo, ask.scratch, ask.base, ask.head);
    this.#changes = this.#copies.changes();
    this.#touched = this.#changes.flatMap(({ old, now }) =>
      now && isTestFile(now) ? [{ file: now, old, source: this.#copies.read("head", now) }] : [],
    );
  }

  run(): { result: Result; text: string } {
    try {
      const runnable = this.#touched.filter(({ file }) => canRun(file));
      for (const { file, old } of this.#touched)
        if (!canRun(file) && !old)
          this.#say(file, null, inconclusive("This check can't judge shell tests."));
      if (runnable.length > 0) this.#judge(runnable);
    } catch (error) {
      if (!(error instanceof RunBroke)) throw error;
      this.#say("(the run)", null, inconclusive(error.message));
    } finally {
      this.#copies.remove();
    }
    const scope = { unchanged: this.#unchanged, base: this.#copies.base, moved: this.#moved };
    return { result: overall(this.#verdicts), text: report(this.#verdicts, scope) };
  }

  #say(file: string, test: string | null, finding: Finding): void {
    this.#verdicts.push({ file, test, ...finding });
  }

  #judge(touched: Touched[]): void {
    const files = touched.map((one) => one.file);
    const [now, old] = [this.#copies.make("now", "head"), this.#copies.make("old", "base")];
    const before = touched.flatMap((one) => (one.old && canRun(one.old) ? [one.old] : []));
    const listed = listTests(old, before);
    this.#copies.layTests(this.#changes, now, old);
    if (needsApp(files)) for (const dir of [now, old]) build(dir);

    const ran = runTests(now, files);
    const added = new NewTests(touched, ran, listed, takenOut(this.#copies, this.#changes));
    this.#moved = added.moved;
    const worth = touched.flatMap((one) => {
      const run = ran.find(({ file }) => file === one.file);
      this.#judgeFile(one, run);
      return this.#worthRunning(one, run, added.byFile.get(one.file) ?? []);
    });
    if (worth.length > 0) this.#judgeOnOld(old, worth);
  }

  /** The new tests of a file that could prove something; the others get their verdict here. */
  #worthRunning({ file, source }: Touched, run: FileRun | undefined, names: string[]): NewTest[] {
    const focused = focusedLines(source).length > 0;
    return names.flatMap((name) => {
      const nothing = provesNothing(
        run?.tests.find((test) => test.name === name),
        focused,
      );
      if (nothing) this.#say(file, name, nothing);
      return nothing ? [] : [{ file, name }];
    });
  }

  /** What is wrong with a whole file: it doesn't load, isn't run at all, or is focused. */
  #judgeFile({ file, source }: Touched, run: FileRun | undefined): void {
    const fail = (why: string) => this.#say(file, null, { result: "failed", why });
    if (run?.loadError)
      fail(`It can't load on this PR's own code (${run.loadError.split("\n")[0]}).`);
    else if (!run) fail("Proves nothing: `pnpm test` and `pnpm e2e` don't run it.");
    else if (run.tests.length === 0) fail("Proves nothing: there is no test in it.");
    const [line] = focusedLines(source);
    if (line)
      fail(`Proves nothing: line ${line} focuses it with .only, which skips its other tests.`);
  }

  #judgeOnOld(old: string, worth: NewTest[]): void {
    const ran = runTests(old, [...new Set(worth.map((one) => one.file))]);
    const oldRun = (file: string) => ran.find((one) => one.file === file);
    if (!this.#unchanged) {
      for (const { file, name } of worth) this.#say(file, name, onOldCode(oldRun(file), name));
      return;
    }
    const passing = worth.filter(({ file, name }) => {
      const problem = mustPassOnOld(oldRun(file), name);
      if (problem) this.#say(file, name, problem);
      return !problem;
    });
    if (passing.length > 0) this.#breakCode(passing);
  }

  #breakCode(passing: NewTest[]): void {
    const broken = new BrokenCopy(this.#copies);
    if (needsApp(passing.map((one) => one.file))) build(broken.dir);
    for (const { file, name } of passing) {
      const tries = broken.try(file, name);
      const unfit = "It passes on the old code, but it doesn't run in the copy made to be broken.";
      this.#say(file, name, tries ? onBrokenCode(tries) : inconclusive(unfit));
    }
  }
}

/** Judges every new test between two commits. Only "proved" is a pass. */
export const checkNewTests = (ask: Ask) => new Check(ask).run();
