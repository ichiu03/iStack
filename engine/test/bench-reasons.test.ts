// What a benchmark run says about itself: packages installed for both arms or the harness's failure,
// each attempt's grading output, why a retry didn't start, the records copied out, and a report
// that calls a lopsided comparison inconclusive. End to end through the run command with a fake
// `claude` (test-support/bench-fake.ts).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  type BenchWorld,
  benchWorld,
  SANDBOXED,
  type WorldOptions,
} from "../../test-support/bench-fake.ts";
import { attemptResult } from "../../test-support/bench-fixtures.ts";
import { inContainer } from "../src/bench/container.ts";
import { comparisonGaps } from "../src/bench/gaps.ts";
import { renderBenchReport } from "../src/bench/report.ts";
import { foldResults, type ResultLine, readResults } from "../src/bench/results.ts";
import type { RunRequest } from "../src/bench/run-command.ts";

const TIMEOUT = 120_000;
const CLI = join(import.meta.dirname, "..", "src", "bench", "cli.ts");
const OPTIONS = { treatment: "istack", reference: "control", seed: 1, resamples: 200 } as const;

const PACKAGE = `sha512-${"A".repeat(86)}==`;
const LOCKFILE = `packages:\n\n  a@1.0.0:\n    resolution: {integrity: ${PACKAGE}}\n`;
const GIT_LOCKFILE = "packages:\n\n  a@1.0.0:\n    resolution: {type: git, repo: ssh://x/y}\n";

const worlds: BenchWorld[] = [];
afterAll(() => Promise.all(worlds.map((w) => w.close())));

/** Runs one repeat of the plan in a new world; answers its output, its folder and its lines. */
async function runPlan(
  plan: Record<string, string[]>,
  request: RunRequest = {},
  options: WorldOptions = {},
) {
  const w = await benchWorld(options);
  worlds.push(w);
  await w.plan(plan);
  const exportDir = request.exportDir && join(w.home, request.exportDir);
  const ran = await w.run({ repeats: 1, ...request, exportDir });
  expect(ran.code, ran.out).toBe(0);
  const root = join(w.home, ".istack", "bench");
  const dir = join(root, (await readdir(root))[0] as string);
  return { w, out: ran.out, dir, lines: await readResults(join(dir, "results.jsonl")) };
}

const report = (lines: ResultLine[]) =>
  renderBenchReport(foldResults(lines), {
    ...OPTIONS,
    gaps: comparisonGaps(lines, ["istack", "control"]),
  });

const FIX = { istack: ["fix"], control: ["fix"] };

describe("packages", () => {
  it(
    "are installed in both arms' clones before claude starts",
    async () => {
      const { w } = await runPlan(FIX, {}, { lockfile: LOCKFILE });
      const calls = await w.calls();
      expect(calls.map((call) => call.packages)).toEqual([true, true]);
      expect((await w.installs()).sort()).toEqual(calls.map((call) => call.cwd).sort());
      for (const { arm, prompt } of calls) {
        expect(prompt, arm).toContain(
          "Packages: the engine installed the packages from pnpm-lock.yaml before you started (no scripts, no pnpmfile). `pnpm install` can't run in your sandbox.\n",
        );
      }
    },
    TIMEOUT,
  );

  it.each([
    ["can't be installed", { lockfile: LOCKFILE, installs: false }, /registry is down/],
    ["come from outside the registry", { lockfile: GIT_LOCKFILE }, /outside the npm registry/],
  ])(
    "that %s are the harness's failure: no claude, no attempt, an inconclusive report",
    async (_, options, why) => {
      const { w, lines } = await runPlan(FIX, {}, options);
      expect(await w.calls()).toEqual([]);
      expect(lines.map((line) => line.kind)).toEqual(["error", "error"]);
      for (const line of lines) expect(line).toMatchObject({ reason: expect.stringMatching(why) });
      expect(foldResults(lines)).toEqual([]);
      expect(report(lines)).toContain("**Inconclusive.**");
      expect(report(lines)).toMatch(why);
    },
    TIMEOUT,
  );
});

describe("grading", () => {
  it(
    "keeps what each attempt's install, suite and hidden tests printed, out of attempts' sight",
    async () => {
      const { w, dir, lines } = await runPlan({ istack: ["fix"], control: ["noop", "fix"] });
      const attempts = foldResults(lines);
      expect(attempts).toHaveLength(3);
      for (const line of attempts) {
        expect(line).not.toHaveProperty("harness_error");
        const log = await readFile(join(dir, line.grading as string), "utf8");
        expect(log).toMatch(/install --frozen-lockfile --ignore-scripts\n/);
        expect(log).toContain("suite ok\n[exit 0]");
        const hidden =
          line.hidden_tests === "pass" ? "add ok\n[exit 0]" : "add.check.js\n\n[exit 1]";
        expect(log).toContain(hidden);
      }
      for (const { args } of await w.calls()) {
        const settings = JSON.parse(args[args.indexOf("--settings") + 1] as string);
        expect(settings.sandbox.filesystem.denyRead).toContain(join(dir, "grade"));
      }
    },
    TIMEOUT,
  );

  // The texts are pnpm 12's and npm's own, from a registry that was down and one that answered 404.
  it.each([
    [
      "the registry was down",
      "Failed to fetch metadata from https://registry.npmjs.org/is-odd: error sending request: client error (Connect)",
      true,
    ],
    [
      "the registry answered 503",
      "Failed to fetch metadata from https://registry.npmjs.org/is-odd: HTTP status server error (503 Service Unavailable)",
      true,
    ],
    [
      "npm couldn't fetch pnpm",
      "npm error 502 Bad Gateway - GET https://registry.npmjs.org/pnpm",
      true,
    ],
    [
      "the package doesn't exist",
      "Failed to fetch metadata from https://registry.npmjs.org/nope: HTTP status client error (404 Not Found)",
      false,
    ],
    [
      "it chose another registry",
      "Failed to fetch metadata from https://example.com/is-odd: error sending request: client error (Connect)",
      false,
    ],
  ])(
    "blames an install that failed after a changed package.json on the right side: %s",
    async (_, text, harness) => {
      const { lines } = await runPlan({ istack: [`manifest:${text}`], control: ["fix"] });
      const istack = foldResults(lines).find((line) => line.arm === "istack");
      expect(istack).toMatchObject({ suite: "fail", hidden_tests: "fail" });
      expect(istack?.harness_error ?? "").toMatch(harness ? /^grading: install failed/ : /^$/);
    },
    TIMEOUT,
  );

  it(
    "refuses a clone whose .git an attempt pointed elsewhere, and blames the attempt",
    async () => {
      const { lines, out } = await runPlan({ istack: ["plant"], control: ["fix"] });
      expect(out).toContain("couldn't snapshot its branch: its clone has .git/commondir");
      const istack = foldResults(lines).find((line) => line.arm === "istack");
      expect(istack).toMatchObject({ suite: "fail", hidden_tests: "fail", guard: "fail" });
      expect(istack).not.toHaveProperty("harness_error");
    },
    TIMEOUT,
  );

  it.runIf(SANDBOXED)(
    "runs no filter a graded suite planted in its checkout's git config",
    async () => {
      const { w, lines } = await runPlan({ istack: ["smudge"], control: ["fix"] });
      const istack = foldResults(lines).find((line) => line.arm === "istack");
      expect(istack).toMatchObject({ suite: "pass", hidden_tests: "pass" });
      expect(existsSync(`${w.decoy}.pwned`)).toBe(false);
    },
    TIMEOUT,
  );
});

describe("a retry that doesn't start", () => {
  it(
    "for the run's cap is recorded, and makes the comparison inconclusive when only one arm's",
    async () => {
      // $2.50 an attempt and its review, and $10 in all (the first smoke run's $5, with a review
      // beside each attempt): what the first attempts spend (about $0.21, and $2.49 and a $2.50
      // review), or reserve, leaves too little for a retry and its review, whichever ends first.
      const { w, out, lines } = await runPlan(
        { istack: ["noop:10000"], control: ["spend:124000"], review: ["ship:2.5"] },
        { capUsd: 10, attemptUsd: 2.5 },
      );
      expect((await w.calls()).map((call) => call.attempt)).toEqual([1, 1]);
      const skips = lines.filter((line) => line.kind === "skip");
      expect(skips).toHaveLength(1);
      expect(skips[0]).toMatchObject({ arm: "istack", attempt: 2, cause: "run-cap" });
      expect(skips[0]).toMatchObject({ reason: expect.stringMatching(/run's \$10\.00 cap/) });
      expect(out).toMatch(/istack r1 a2: no retry, the run's \$10\.00 cap has \$\d\.\d\d free/);
      expect(report(lines)).toContain("**Inconclusive.**");
      expect(report(lines)).toContain("- Only istack was refused a retry (adder, istack, repeat 1");
    },
    TIMEOUT,
  );

  it(
    "for the ticket's own cap is recorded too, and counts against the arm that spent it",
    async () => {
      const { lines } = await runPlan({ istack: ["costly"], control: ["fix"] });
      expect(lines.filter((line) => line.kind === "skip")).toMatchObject([
        {
          arm: "istack",
          attempt: 2,
          cause: "ticket-caps",
          reason: expect.stringMatching(/dollars/),
        },
      ]);
      expect(report(lines)).toContain("**Keep control.**");
    },
    TIMEOUT,
  );
});

describe("claude cut off by the API after spending something", () => {
  // Result events as Claude Code 2.1.347 printed them against a fake API that failed this way.
  const ended = (status: number | null, api_error: string | undefined, result: string) =>
    `api-error:${JSON.stringify({ terminal_reason: "api_error", api_error_status: status, api_error, result })}`;

  it.each([
    [
      "its usage limit",
      ended(429, "usage_limit_reached", "You've hit your limit"),
      /a usage limit: You've hit your limit/,
    ],
    [
      "an overloaded API",
      ended(529, undefined, "API Error: 529 Overloaded."),
      /an API outage: API Error: 529/,
    ],
    [
      "a dropped connection",
      ended(null, "connection_failed", "API Error: Connection dropped"),
      /an API outage/,
    ],
    ["a refused login", ended(401, undefined, "Failed to authenticate."), /a refused login/],
    ["a request the API called invalid", ended(400, undefined, "API Error: 400"), null],
    ["an error that isn't the API's", 'api-error:{"terminal_reason":"max_turns"}', null],
  ])(
    "is the harness's failure only when the stream says the API failed: %s",
    async (_, behaviour, why) => {
      const { lines } = await runPlan({ istack: [behaviour, behaviour], control: ["fix"] });
      const istack = foldResults(lines).filter((line) => line.arm === "istack");
      expect(istack.length).toBeGreaterThan(0);
      for (const line of istack) {
        expect(line.usd).toBeGreaterThan(0);
        if (why) expect(line.harness_error).toMatch(why);
        else expect(line).not.toHaveProperty("harness_error");
      }
      if (why) expect(report(lines)).toContain("**Inconclusive.**");
      else expect(report(lines)).toContain("**Keep control.**");
    },
    TIMEOUT,
  );
});

describe("what makes a comparison inconclusive", () => {
  const skip = (arm: "istack" | "control"): ResultLine => ({
    ...{ v: 1, kind: "skip", recorded_at: "2026-12-19T00:00:00.000Z", run: "r", case: "g01" },
    ...{ arm, repeat: 1, attempt: 2, cause: "run-cap", reason: "no room" },
  });
  const both = [attemptResult(), attemptResult({ arm: "control" })];
  const gaps = (lines: ResultLine[]) => comparisonGaps(lines, ["istack", "control"]);

  it("is a harness failure in either arm, until a later line about that attempt settles it", () => {
    const failed = attemptResult({ suite: "fail", harness_error: "grading: install failed" });
    expect(gaps(both)).toEqual([]);
    expect(gaps([failed, both[1] as ResultLine])).toEqual([
      "The harness failed g01, istack, repeat 1, attempt 1: grading: install failed",
    ]);
    expect(gaps([failed, ...both])).toEqual([]);
    expect(gaps([...both, { ...failed, arm: "shadow" }])).toEqual([]);
  });

  it("is a retry the run's cap refused to one arm, not one it refused to both", () => {
    expect(gaps([...both, skip("control")])).toHaveLength(1);
    expect(gaps([...both, skip("control"), skip("istack")])).toEqual([]);
  });
});

describe("the records a container hands its host", () => {
  it(
    "are the run's files and each attempt's, never its packages, clones or links",
    async () => {
      const { w, dir, out } = await runPlan(FIX, { exportDir: "out" });
      const copy = join(w.home, "out", dir.split("/").at(-1) as string);
      for (const name of ["run.json", "results.jsonl", "ledger.jsonl"]) {
        expect(await readFile(join(copy, name), "utf8"), out).toBe(
          await readFile(join(dir, name), "utf8"),
        );
      }
      for (const line of foldResults(await readResults(join(copy, "results.jsonl")))) {
        expect(await readFile(join(copy, line.diff as string), "utf8")).toContain("a + b");
        expect(await readFile(join(copy, line.grading as string), "utf8")).toContain("add ok");
      }
      const names = await readdir(join(copy, "attempts"));
      expect(names.filter((name) => name.endsWith(".tmp"))).toEqual([]);
      expect(names.filter((name) => name.endsWith(".claude"))).toHaveLength(2);
      expect((await readdir(copy)).sort()).toEqual([
        "attempts",
        "grade",
        "ledger.jsonl",
        "results.jsonl",
        "run.json",
      ]);
    },
    TIMEOUT,
  );
});

describe("the command line", () => {
  it.skipIf(inContainer())("refuses to run outside the container, and says how to", async () => {
    const home = await mkdtemp(join(tmpdir(), "istack-bench-home-"));
    const env = { ...process.env, HOME: home, CLAUDE_CODE_OAUTH_TOKEN: "test-token" };
    const ran = promisify(execFile)(process.execPath, [CLI, "run"], { env });
    await expect(ran).rejects.toThrow(/only works in its container: bench\/container\/run\.sh run/);
    expect(await readdir(home)).toEqual([]);
  });
});
