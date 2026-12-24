// The new-tests check: the agent that wrote a change says its tests prove it, and this finds out.
// It runs each test a PR adds against the old code, where it must fail; for work where nothing should
// change it must pass there instead, and fail once the code it covers is broken. A test that can't
// fail (skipped, focused with .only, no assertion) proves nothing. AGENTS.md has the rule.
//
// It runs the PR's code, so it lives in its own read-only workflow, never in the test-change guard.
import { BrokenCopy, type OneTest } from "./broken-copy.ts";
import { type Change, Copies, canRun, isTestFile } from "./copies.ts";
import { newCode } from "./new-code.ts";
import type { FileRun, TestRun } from "./results.ts";
import { build, listTests, needsApp, runTests } from "./runs.ts";
import { focusedLines, lineOf, type TestCall, testCalls } from "./syntax.ts";
import {
  type Finding,
  inconclusive,
  mustPassOnOld,
  newRow,
  onBrokenCode,
  onOldCode,
  overall,
  provesNothing,
  type Result,
  report,
  sharesName,
  testIn,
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

/** A test the old files don't have, and the call that defines it. */
interface NewTest extends Touched {
  test: TestRun;
  call: TestCall | undefined;
}

/** The least time a test gets on another copy, and how much longer than on the PR's own code. */
const LEAST_MS = 15_000;
const TIMES_LONGER = 3;

const runOf = (runs: FileRun[], file: string) => runs.find((run) => run.file === file);
const times = (tests: TestRun[], name: string) => tests.filter((test) => test.name === name).length;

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

  async run(): Promise<{ result: Result; text: string }> {
    try {
      const runnable = this.#touched.filter(({ file }) => canRun(file));
      for (const { file, old } of this.#touched)
        if (!canRun(file) && !old)
          this.#say(file, null, inconclusive("This check can't judge shell tests."));
      if (runnable.length > 0) await this.#judge(runnable);
    } finally {
      this.#copies.remove();
    }
    const scope = { unchanged: this.#unchanged, base: this.#copies.base, moved: this.#moved };
    return { result: overall(this.#verdicts), text: report(this.#verdicts, scope) };
  }

  #say(file: string, test: string | null, finding: Finding): void {
    this.#verdicts.push({ file, test, ...finding });
  }

  async #judge(touched: Touched[]): Promise<void> {
    const [now, old] = [this.#copies.make("now", "head"), this.#copies.make("old", "base")];
    const before = touched.flatMap((one) => (one.old && canRun(one.old) ? [one.old] : []));
    const had = await listTests(old, before);
    this.#copies.layTests(this.#changes, now, old);
    const files = touched.map((one) => one.file);
    const has = await listTests(now, files);
    const added = this.#added(touched, had, has);
    if (needsApp(added) && !(await this.#built([now, old]))) return;

    // Only the new tests run, alike on both copies: one that needs its neighbours fails here too.
    const asked = files.flatMap((file) => {
      const tests = added.filter((one) => one.file === file).map((one) => one.test);
      return tests.length > 0 ? [{ file, tests }] : [];
    });
    const ran = await runTests(now, asked);
    const worth = added.flatMap((one) => this.#worthRunning(one, runOf(ran, one.file)));
    if (worth.length > 0) await this.#judgeOnOld(old, worth);
  }

  async #built(dirs: string[]): Promise<boolean> {
    for (const dir of dirs) {
      const problem = await build(dir);
      if (problem) this.#say("(the app)", null, inconclusive(problem));
      if (problem) return false;
    }
    return true;
  }

  /** The tests the old files don't have, less the ones only moved and the ones that share a name. */
  #added(touched: Touched[], had: FileRun[], has: FileRun[]): NewTest[] {
    const gone = takenOut(this.#copies, this.#changes);
    return touched.flatMap((one) => {
      const run = runOf(has, one.file);
      this.#judgeFile(one, run);
      const [calls, tests] = [testCalls(one.source), run?.tests ?? []];
      const old = (one.old && runOf(had, one.old)?.tests) || [];
      const fresh = tests.filter(({ name }) => times(tests, name) > times(old, name));
      const kept = fresh.filter((test) => !gone.has(callOf(one.source, calls, test)?.body ?? ""));
      this.#moved += fresh.length - kept.length;
      const shared = new Set(kept.map(({ name }) => name).filter((name) => times(tests, name) > 1));
      for (const name of shared) this.#say(one.file, name, sharesName(times(tests, name)));
      return kept
        .filter(({ name }) => !shared.has(name))
        .map((test) => ({ ...one, test, call: callOf(one.source, calls, test) }));
    });
  }

  /** The test, if it could prove something; if not, it gets its verdict here. */
  #worthRunning(one: NewTest, run: FileRun | undefined): NewTest[] {
    const { file, source, test } = one;
    const nothing = provesNothing(run, test.name, focusedLines(source).length > 0);
    if (nothing) this.#say(file, test.name, nothing);
    return nothing ? [] : [{ ...one, test: testIn(run, test.name) ?? test }];
  }

  /** What is wrong with a whole file: it doesn't load, isn't run at all, or is focused. */
  #judgeFile({ file, source }: Touched, run: FileRun | undefined): void {
    const fail = (why: string) => this.#say(file, null, { result: "failed", why });
    if (run?.broke) this.#say(file, null, inconclusive(`Its tests can't be listed: ${run.broke}.`));
    else if (run?.loadError)
      fail(`It can't load on this PR's own code (${run.loadError.split("\n")[0]}).`);
    else if (!run?.tests.length)
      fail("Proves nothing: neither `pnpm test` nor `pnpm e2e` runs a test in it.");
    const [line] = focusedLines(source);
    if (line)
      fail(`Proves nothing: line ${line} focuses it with .only, which skips its other tests.`);
  }

  async #judgeOnOld(old: string, worth: NewTest[]): Promise<void> {
    const files = [...new Set(worth.map((one) => one.file))];
    const asked = files.map((file) => {
      const tests = worth.filter((one) => one.file === file).map((one) => one.test);
      return { file, tests, testMs: patience(tests) };
    });
    const ran = await runTests(old, asked);
    const missing = files.filter((file) =>
      asked.some((one) => one.file === file && one.tests.some((t) => isMissing(ran, file, t))),
    );
    const listed = await listTests(old, missing);
    const toBreak: { one: NewTest; fresh: string | null }[] = [];
    for (const one of worth) {
      const { file, test } = one;
      const run = runOf(ran, file);
      const otherRows = runOf(listed, file)?.tests.some((row) => sameCall(row, test)) ?? false;
      if (isMissing(ran, file, test) && otherRows) this.#say(file, test.name, newRow());
      else if (!this.#unchanged) this.#say(file, test.name, onOldCode(run, test.name));
      else toBreak.push(...this.#passingThere(one, run));
    }
    if (toBreak.length > 0) await this.#breakCode(toBreak);
  }

  /** The test, if it passes on the old code or `fresh` says why it couldn't; if not, its verdict. */
  #passingThere(one: NewTest, run: FileRun | undefined) {
    const problem = mustPassOnOld(run, one.test.name);
    const fresh = problem ? this.#freshCode(one, run) : null;
    if (!problem || fresh) return [{ one, fresh }];
    this.#say(one.file, one.test.name, problem);
    return [];
  }

  /** What the old code lacks that kept this test from running there: anything its file imports when
   * the file can't load, or what the test itself names. */
  #freshCode({ file, source, call }: NewTest, run: FileRun | undefined): string | null {
    const fresh = [...newCode(this.#copies, file, source)];
    if (run?.loadError) return fresh[0]?.[1] ?? null;
    const used = fresh.find(([local]) => call?.body.split(/[^\w$]+/).includes(local));
    return used?.[1] ?? null;
  }

  async #breakCode(tests: { one: NewTest; fresh: string | null }[]): Promise<void> {
    const broken = new BrokenCopy(this.#copies);
    if (needsApp(tests.map(({ one }) => one)) && !(await this.#built([broken.dir]))) return;
    for (const { one, fresh } of tests) {
      const { file, test } = one;
      const ask: OneTest = { file, tests: [test], testMs: patience([test]), name: test.name };
      this.#say(file, test.name, onBrokenCode(await broken.try(ask), fresh));
    }
  }
}

/** How long each of these tests may take on another copy, where what they wait for may never come. */
const patience = (tests: TestRun[]) =>
  Math.round(Math.max(LEAST_MS, ...tests.map(({ ms }) => ms * TIMES_LONGER)));

/** Whether a file ran, but not this test of it. */
function isMissing(runs: FileRun[], file: string, test: TestRun): boolean {
  const run = runOf(runs, file);
  return run !== undefined && !run.broke && !run.loadError && !testIn(run, test.name);
}

/** Whether two tests came from the same call, so they are rows of one table. */
const sameCall = (a: TestRun, b: TestRun) => a.line === b.line && a.column === b.column;

/** Judges every new test between two commits. */
export const checkNewTests = (ask: Ask) => new Check(ask).run();
