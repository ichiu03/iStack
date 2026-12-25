// A Vitest reporter that writes a run's results in the check's own shape (results.ts). The built-in
// JSON one drops why a `beforeAll` failed, which would make its tests look merely skipped.
import type { Reporter, TestCase, TestModule } from "vitest/node";
import { type Failure, type FileRun, type TestRun, takePlace, writeResults } from "./results.ts";

// The run is started with `expect.requireAssertions`, which fails a test that made none with this.
const NO_ASSERTION = /^expected any number of assertion, but got none/;

type Errors = readonly { name?: string; message: string }[];

const failures = (errors: Errors): Failure[] =>
  errors.map(({ name, message }) => ({ message, assertion: name === "AssertionError" }));

/** The errors of the set-up around a test: its describes' hooks and its file's. */
function setUpErrors(test: TestCase): Failure[] {
  const found: Failure[] = [];
  for (let at: TestCase["parent"] | null = test.parent; at; at = "parent" in at ? at.parent : null)
    found.push(...failures(at.errors()));
  return found;
}

function testRun(test: TestCase): TestRun {
  const { state, errors = [] } = test.result();
  const own = errors.filter((error) => !NO_ASSERTION.test(error.message));
  const asserted = own.length === errors.length;
  const setUp = state === "skipped" ? setUpErrors(test) : [];
  const ms = test.diagnostic()?.duration ?? 0;
  const place = { line: 0, column: 0, ...test.location };
  const run = { name: test.fullName, pick: test.fullName, ms, ...place, asserted };
  if (setUp.length > 0) return { ...run, state: "failed", failures: setUp };
  if (state === "failed" && own.length > 0) return { ...run, state, failures: failures(own) };
  return { ...run, state: state === "skipped" ? state : "passed", failures: [] };
}

function fileRun(module: TestModule): FileRun {
  const tests = [...module.children.allTests()].map(testRun);
  const loadError = tests.length === 0 ? (module.errors()[0]?.message ?? null) : null;
  return { file: module.relativeModuleId, loadError, tests };
}

const PLACE = takePlace();

export default class implements Reporter {
  readonly #files = new Map<string, FileRun>();
  readonly #ended: string[] = [];

  onTestCaseResult(test: TestCase): void {
    const file = test.module.relativeModuleId;
    const { tests } = this.#files.get(file) ?? { tests: [] };
    this.#keep({ file, loadError: null, tests: [...tests, testRun(test)] });
  }

  onTestModuleEnd(module: TestModule): void {
    this.#ended.push(module.relativeModuleId);
    this.#keep(fileRun(module));
  }

  #keep(run: FileRun): void {
    this.#files.set(run.file, run);
    writeResults(PLACE, [...this.#files.values()], this.#ended);
  }

  onTestRunEnd(modules: readonly TestModule[]): void {
    writeResults(PLACE, modules.map(fileRun));
  }
}
