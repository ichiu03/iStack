// A Playwright reporter that writes a run's results in the check's own shape (results.ts). The check
// runs one spec file at a time, since a file that can't load stops the whole run.
import { stripVTControlCharacters } from "node:util";
import type {
  FullConfig,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestStep,
} from "@playwright/test/reporter";
import { type TestRun, takePlace, writeResults } from "./results.ts";

const said = (error: TestError) =>
  stripVTControlCharacters(error.message ?? error.value ?? "").replace(/^Error: /, "");

/** Every assertion step, in the test or inside its other steps. */
const assertions = (steps: TestStep[]): TestStep[] =>
  steps.flatMap((step) => [
    ...(step.category === "expect" ? [step] : []),
    ...assertions(step.steps),
  ]);

function state(test: TestCase): TestRun["state"] {
  const status = test.results.at(-1)?.status ?? "skipped";
  // Skipped though it was meant to run: something before it failed.
  if (status === "skipped") return test.expectedStatus === "skipped" ? "skipped" : "failed";
  return test.outcome() === "expected" ? "passed" : "failed";
}

function testRun(test: TestCase): TestRun {
  const result = test.results.at(-1);
  const checks = assertions(result?.steps ?? []);
  const assertion = checks.some((step) => step.error);
  const errors = (result?.errors ?? []).map((error) => ({ message: said(error), assertion }));
  const notRun = { message: "it didn't run: something before it failed", assertion: false };
  const ended = state(test);
  // The path starts with the root, the project and the file.
  const titles = test.titlePath().slice(3);
  return {
    name: titles.join(" > "),
    pick: titles.join(" "),
    ms: result?.duration ?? 0,
    line: test.location.line,
    column: test.location.column,
    state: ended,
    asserted: checks.length > 0,
    failures: ended === "failed" && errors.length === 0 ? [notRun] : errors,
  };
}

const PLACE = takePlace();

export default class implements Reporter {
  #suite: Suite | undefined;
  #error: string | null = null;
  readonly #ended: TestRun[] = [];

  onBegin(_config: FullConfig, suite: Suite): void {
    this.#suite = suite;
  }

  onError(error: TestError): void {
    // A file with no test in it isn't one that can't load.
    if (!said(error).startsWith("No tests found")) this.#error ??= said(error);
  }

  onTestEnd(test: TestCase): void {
    this.#ended.push(testRun(test));
    writeResults(PLACE, [{ file: "", loadError: null, tests: this.#ended }], []);
  }

  onEnd(): void {
    const tests = this.#suite?.allTests() ?? [];
    const loadError = tests.length > 0 ? null : this.#error;
    // The check knows which file it asked for.
    writeResults(PLACE, [{ file: "", loadError, tests: tests.map(testRun) }]);
  }
}
