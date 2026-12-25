// The new-tests check: the agent that wrote a change says its tests prove it, and this finds out.
// It runs each test a PR adds against the old code, where it must fail; for work where nothing should
// change it must pass there instead. One that could have failed there for checking nothing must also
// fail once the PR's code is broken. A test that can't fail (skipped, focused with .only, no
// assertion) proves nothing. AGENTS.md has the rule.
//
// It runs the PR's code, so it lives in its own read-only workflow, never in the test-change guard.
import { BrokenCopy, type Group } from "./broken-copy.ts";
import { Clock, OUT_OF_TIME } from "./clock.ts";
import { type Change, Copies, canRun, isTestFile, onlyTests } from "./copies.ts";
import { newCode } from "./new-code.ts";
import type { Failure, FileRun, TestRun } from "./results.ts";
import { build, listTests, needsApp, runTests, type Where } from "./runs.ts";
import { focusedLines, lineOf, type TestCall, testCalls } from "./syntax.ts";
import {
  cantLoad,
  type Finding,
  failsThere,
  inconclusive,
  mustPassOnOld,
  needsNew,
  newRow,
  notReached,
  onBrokenCode,
  onlyNotThere,
  onOldCode,
  overall,
  passesThere,
  provesNothing,
  type Result,
  report,
  sharesName,
  testIn,
  type Verdict,
  type Why,
} from "./verdicts.ts";

export interface Ask {
  repo: string;
  /** Where the copies go; emptied after. */
  scratch: string;
  base: string;
  head: string;
  /** Why nothing should change, or null. */
  unchanged: string | null;
  /** How long it may all take. */
  ms: number;
  /** What ends that time instead, for the check's own tests. */
  ended?: AbortSignal;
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
      .flatMap((file) => testCalls(copies.read(at, file as string), file as string));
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

/** A test that has to be seen noticing broken code, and why. */
interface Doubted {
  one: NewTest;
  why: Why;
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
  readonly #clock: Clock;
  /** The new tests, once they are listed. */
  #new: NewTest[] = [];
  #moved = 0;
  /** The tests listed in the old files, and in the PR's, before anything ran. */
  #had: FileRun[] = [];
  #has: FileRun[] = [];

  constructor(ask: Ask) {
    this.#clock = new Clock(ask.ms, ask.ended);
    this.#copies = new Copies(ask.repo, ask.scratch, ask.base, ask.head);
    this.#changes = this.#copies.changes();
    const testsOnly = "this PR changes only tests, their helpers and docs";
    this.#unchanged = ask.unchanged ?? (onlyTests(this.#changes) ? testsOnly : null);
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
      if (this.#clock.over) this.#nameUnreached();
    } finally {
      this.#copies.remove();
    }
    const { minutes } = this.#clock;
    const { base } = this.#copies;
    const scope = { unchanged: this.#unchanged, base, moved: this.#moved, minutes };
    return { result: overall(this.#verdicts), text: report(this.#verdicts, scope) };
  }

  #say(file: string, test: string | null, finding: Finding): void {
    this.#verdicts.push({ file, test, ...finding });
  }

  #nameUnreached(): void {
    const judged = new Set(this.#verdicts.map(({ file, test }) => JSON.stringify([file, test])));
    for (const { file, test } of this.#new)
      if (!judged.has(JSON.stringify([file, test.name])))
        this.#say(file, test.name, notReached("it was judged"));
  }

  #in = (dir: string): Where => ({ dir, clock: this.#clock });

  async #judge(touched: Touched[]): Promise<void> {
    const [now, old] = [this.#copies.make("now", "head"), this.#copies.make("old", "base")];
    const before = touched.flatMap((one) => (one.old && canRun(one.old) ? [one.old] : []));
    this.#had = await listTests(this.#in(old), before);
    this.#copies.layTests(this.#changes, now, old);
    const files = touched.map((one) => one.file);
    this.#has = await listTests(this.#in(now), files);
    const added = this.#added(touched);
    this.#new = added;
    if (needsApp(added) && !(await this.#built([now, old]))) return;

    // Only the new tests run, alike on both copies: one that needs its neighbours fails here too.
    const asked = files.flatMap((file) => {
      const tests = added.filter((one) => one.file === file).map((one) => one.test);
      return tests.length > 0 ? [{ file, tests }] : [];
    });
    const ran = await runTests(this.#in(now), asked);
    const worth = added.flatMap((one) => this.#worthRunning(one, runOf(ran, one.file)));
    if (worth.length > 0) await this.#judgeOnOld(old, worth);
  }

  async #built(dirs: string[]): Promise<boolean> {
    for (const dir of dirs) {
      const problem = await build(this.#in(dir));
      if (this.#clock.over) return false; // each test is named as not reached
      if (problem) this.#say("(the app)", null, inconclusive(problem));
      if (problem) return false;
    }
    return true;
  }

  /** The tests the old files don't have, less the ones only moved and the ones that share a name. */
  #added(touched: Touched[]): NewTest[] {
    const gone = takenOut(this.#copies, this.#changes);
    return touched.flatMap((one) => {
      const run = runOf(this.#has, one.file);
      this.#judgeFile(one, run);
      const [calls, tests] = [testCalls(one.source, one.file), run?.tests ?? []];
      const old = this.#before(one);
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

  #before = ({ old }: Touched) => (old && runOf(this.#had, old)?.tests) || [];

  /** The test, if it could prove something; if not, it gets its verdict here. */
  #worthRunning(one: NewTest, run: FileRun | undefined): NewTest[] {
    const { file, source, test } = one;
    const nothing = provesNothing(run, test.name, focusedLines(source, file).length > 0);
    if (nothing) this.#say(file, test.name, nothing);
    return nothing ? [] : [{ ...one, test: testIn(run, test.name) ?? test }];
  }

  /** What is wrong with a whole file: it doesn't load, isn't run at all, or is focused. */
  #judgeFile({ file, source }: Touched, run: FileRun | undefined): void {
    const fail = (why: string) => this.#say(file, null, { result: "failed", why });
    if (run?.broke === OUT_OF_TIME) this.#say(file, null, notReached("its tests were listed"));
    else if (run?.broke)
      this.#say(file, null, inconclusive(`Its tests can't be listed: ${run.broke}.`));
    else if (run?.loadError)
      fail(`It can't load on this PR's own code (${run.loadError.split("\n")[0]}).`);
    else if (!run?.tests.length)
      fail("Proves nothing: neither `pnpm test` nor `pnpm e2e` runs a test in it.");
    const [line] = focusedLines(source, file);
    if (line)
      fail(`Proves nothing: line ${line} focuses it with .only, which skips its other tests.`);
  }

  async #judgeOnOld(old: string, worth: NewTest[]): Promise<void> {
    const files = [...new Set(worth.map((one) => one.file))];
    const asked = files.map((file) => {
      const tests = worth.filter((one) => one.file === file).map((one) => one.test);
      return { file, tests, testMs: patience(tests) };
    });
    const ran = await runTests(this.#in(old), asked);
    const missing = files.filter((file) =>
      asked.some((one) => one.file === file && one.tests.some((t) => isMissing(ran, file, t))),
    );
    const listed = await listTests(this.#in(old), missing);
    const toBreak: Doubted[] = [];
    for (const one of worth) {
      const verdict = this.#onOldOrRow(one, ran, listed);
      if ("start" in verdict) toBreak.push({ one, why: verdict });
      else this.#say(one.file, one.test.name, verdict);
    }
    if (toBreak.length > 0) await this.#breakCode(toBreak);
  }

  /** The same, for a test that may only be a new row there; `listed` has the files it isn't in. */
  #onOldOrRow(one: NewTest, ran: FileRun[], listed: FileRun[]): Finding | Why {
    const run = runOf(ran, one.file);
    if (!isMissing(ran, one.file, one.test)) return this.#onOld(one, run);
    if (this.#clock.over) return notReached("it was known why the old code doesn't have it");
    const isRow = this.#isNewRow(one, run, runOf(listed, one.file));
    return isRow ? newRow(needsApp([one])) : this.#onOld(one, run);
  }

  /** What the test's run on the old code shows, or why it has to run on broken code too. */
  #onOld(one: NewTest, run: FileRun | undefined): Finding | Why {
    const failures = testIn(run, one.test.name)?.failures ?? [];
    if (this.#unchanged) return this.#asBefore(one, run, failures);
    if (run?.loadError) return cantLoad(run.loadError);
    if (failures.length === 0) return onOldCode(run, one.test.name);
    const code = this.#newCodeIn(one);
    const heard = failures.some((failure) => failure.assertion);
    return heard && !code
      ? onOldCode(run, one.test.name)
      : failsThere(failures, needsApp([one]), code);
  }

  /** The same for work where nothing should change. */
  #asBefore(one: NewTest, run: FileRun | undefined, failures: Failure[]): Finding | Why {
    const problem = mustPassOnOld(run, one.test.name);
    if (!problem) return passesThere;
    // Only for want of the new code: a check that failed there is a change, whatever else it names.
    if (run?.loadError) return this.#excuse([...this.#newCode(one).values()][0], problem);
    return this.#excuse(onlyNotThere(failures) ? this.#newCodeIn(one) : null, problem);
  }

  #excuse = (code: string | null | undefined, problem: Finding) =>
    code ? needsNew(code) : problem;

  /**
   * Whether a test the old copy doesn't have is a new row of a table built from a list in the code:
   * the same call must give both copies another row alike, one that was there before the PR or that
   * ran on the old code. Any test can have a name that differs from copy to copy.
   */
  #isNewRow(one: NewTest, ran: FileRun | undefined, listed: FileRun | undefined): boolean {
    const rows = (run: FileRun | undefined) =>
      (run?.tests ?? []).filter((row) => sameCall(row, one.test)).map((row) => row.name);
    const there = new Set(rows(listed));
    const alike = rows(runOf(this.#has, one.file)).filter((name) => there.has(name));
    return alike.some((name) => testIn(ran, name) || times(this.#before(one), name) > 0);
  }

  #newCode = ({ file, source }: NewTest) => newCode(this.#copies, file, source);

  /** The code the old one lacks that the test itself names, or null. */
  #newCodeIn(one: NewTest): string | null {
    const words = wordsOf(one.call?.body ?? "");
    return [...this.#newCode(one)].find(([local]) => words.includes(wordsOf(local)))?.[1] ?? null;
  }

  async #breakCode(tests: Doubted[]): Promise<void> {
    const broken = new BrokenCopy(this.#copies, this.#clock);
    if (needsApp(tests.map(({ one }) => one)) && !(await this.#built([broken.dir]))) return;
    // Each has its share of the time; what others leave of theirs goes to those that need more.
    let waiting = tests;
    while (waiting.length > 0) waiting = await this.#breakFor(waiting, broken);
  }

  /** One round of that; gives the tests whose share ran out while there is time left. */
  async #breakFor(tests: Doubted[], broken: BrokenCopy): Promise<Doubted[]> {
    const groups = Object.values(
      Object.groupBy(tests, ({ one, why }) => JSON.stringify([one.file, why.own])),
    ) as Doubted[][];
    let left = tests.length;
    const cut: Doubted[] = [];
    for (const group of groups) {
      const runs = group.map(({ one }) => one.test);
      const [{ one, why }] = group;
      const ask: Group = { file: one.file, tests: runs, testMs: patience(runs), own: why.own };
      const found = await broken.try(ask, left);
      left -= group.length;
      for (const doubted of group) {
        const { file, test } = doubted.one;
        const tries = found.get(test.name) ?? null;
        if (tries?.stopped === "time" && !this.#clock.over) cut.push(doubted);
        else this.#say(file, test.name, onBrokenCode(tries, doubted.why));
      }
    }
    return cut;
  }
}

/** A text's words, each between spaces, so that `price.tax` is found where the two are side by side. */
const wordsOf = (text: string) =>
  ` ${text
    .split(/[^\w$]+/)
    .filter(Boolean)
    .join(" ")} `;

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
