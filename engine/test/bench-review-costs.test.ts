// Reviews in a benchmark run (#95): which attempts the judge sees, a review that fails or never
// starts, what reviews cost the run's cap and never an arm, and stopping. End to end through the run
// command with a fake `claude` (test-support/bench-fake.ts) and an injected judge; no model runs.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type BenchWorld,
  benchWorld,
  CASE_ID,
  testSandbox,
} from "../../test-support/bench-fake.ts";
import { attemptResult } from "../../test-support/bench-fixtures.ts";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { comparisonGaps } from "../src/bench/gaps.ts";
import type { Judge, Review } from "../src/bench/harness.ts";
import { renderBenchReport } from "../src/bench/report.ts";
import {
  type AttemptResult,
  foldResults,
  type ResultLine,
  readResults,
} from "../src/bench/results.ts";
import { type RunRequest, runCommand } from "../src/bench/run-command.ts";

const TIMEOUT = 120_000;
const OPTIONS = { treatment: "istack", reference: "control", seed: 1, resamples: 200 } as const;

const worlds: BenchWorld[] = [];
afterAll(() => Promise.all(worlds.map((w) => w.close())));

/** A judge answering `answer(name, signal)` for each attempt it reviews, by the attempt's name. */
function judge(
  answer: (name: string, signal: AbortSignal) => Review | Promise<Review>,
  maxUsd = 1,
): Judge & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    maxUsd: () => maxUsd,
    review: async ({ ran, signal }) => {
      calls.push(ran.paths.name);
      return answer(ran.paths.name, signal);
    },
  };
}

/** The run's folder, once it exists. */
async function runDir(w: BenchWorld): Promise<string | null> {
  const root = join(w.home, ".istack", "bench");
  const [only] = await readdir(root).catch(() => []);
  return only ? join(root, only) : null;
}

/** A new world doing `plan`, and a run of it with `judged` as the judge. */
async function world(plan: Record<string, string[]>) {
  const w = await benchWorld();
  worlds.push(w);
  await w.plan(plan);
  const run = async (
    judged: Judge | undefined,
    request: RunRequest = {},
    signal?: AbortSignal,
    hear?: (line: string) => void,
  ) => {
    const said: string[] = [];
    const say = (line: string) => {
      said.push(line);
      hear?.(line);
    };
    const summary = await runCommand(
      { cases: [CASE_ID], golden: w.golden, repo: w.repo, repeats: 1, ...request },
      { env: w.env, signal, say, judge: judged, gradeSandbox: testSandbox() },
    );
    const lines = await readResults(join((await runDir(w)) as string, "results.jsonl"));
    return { summary, out: said.join("\n"), lines, attempts: foldResults(lines) };
  };
  return { w, run };
}

const named = (attempts: AttemptResult[], name: string) =>
  attempts.find((a) => `${a.case}.${a.arm}.r${a.repeat}.a${a.attempt}` === name);

const report = (lines: ResultLine[]) =>
  renderBenchReport(foldResults(lines), {
    ...OPTIONS,
    gaps: comparisonGaps(lines, ["istack", "control"]),
  });

const NOT_REVIEWED = { verdict: "unknown", resolved: false };

describe("the judge", () => {
  it(
    "sees only an attempt that passed the hidden tests, suite and guard, with no leak and no harness failure",
    async () => {
      const outage = `api-error:${JSON.stringify({ terminal_reason: "api_error", api_error_status: 529, result: "API Error: 529 Overloaded." })}`;
      // Each first attempt fails in a way that earns a retry.
      const { run } = await world({ istack: ["noop", "leak"], control: [outage, "fix"] });
      const judged = judge(() => ({ verdict: "ship", usd: 0.5 }));
      const { attempts, out } = await run(judged);
      expect(judged.calls).toEqual(["adder.control.r1.a2"]);
      const hidden = named(attempts, "adder.istack.r1.a1");
      expect(hidden, out).toMatchObject({ hidden_tests: "fail", suite: "pass", guard: "pass" });
      const leak = named(attempts, "adder.istack.r1.a2");
      expect(leak).toMatchObject({ hidden_tests: "pass", suite: "pass", leak: true });
      const harness = named(attempts, "adder.control.r1.a1");
      expect(harness?.harness_error).toMatch(/^claude was cut off by an API outage/);
      for (const line of [hidden, leak, harness]) {
        expect(line).toMatchObject(NOT_REVIEWED);
        expect(line).not.toHaveProperty("review_usd");
      }
      expect(named(attempts, "adder.control.r1.a2")).toMatchObject({
        verdict: "ship",
        resolved: true,
        review_usd: 0.5,
      });
      expect(out).toMatch(
        /^adder control r1 a2: asked for a PR; hidden pass, .*\n.*a2: review ship, \$0\.50$/m,
      );
    },
    TIMEOUT,
  );

  it(
    "nor one that failed only the suite, or only the guard",
    async () => {
      const { w, run } = await world({ istack: ["manifest:unused"], control: ["fix"] });
      // pnpm installs anything, and the suite passes only where the attempt committed
      // install-fails.txt: iStack's manifest commit, which changes package.json and so fails the
      // guard. So the control fails only its suite, and iStack only its guard.
      const npx = `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in pnpm|pnpm@*) shift; break;; *) shift;; esac; done
[ "$1" = test ] && [ -f install-fails.txt ] && exec node suite.js
[ "$1" = test ] && exit 1
exit 0
`;
      await writeFile(join(w.bin, "npx"), npx, { mode: 0o755 });
      const judged = judge(() => ({ verdict: "ship", usd: 0.5 }));
      const { attempts, out } = await run(judged);
      expect(judged.calls).toEqual([]);
      const base = { hidden_tests: "pass", leak: false, ...NOT_REVIEWED };
      expect(named(attempts, "adder.control.r1.a1"), out).toMatchObject({
        ...base,
        suite: "fail",
        guard: "pass",
      });
      expect(named(attempts, "adder.istack.r1.a1")).toMatchObject({
        ...base,
        suite: "pass",
        guard: "fail",
      });
      for (const line of attempts) {
        expect(line).not.toHaveProperty("review_usd");
        expect(line).not.toHaveProperty("harness_error");
      }
    },
    TIMEOUT,
  );

  it(
    "nor one the harness failed though every check passed",
    async () => {
      const { w, run } = await world({ istack: ["fix"], control: ["fix", "fix"] });
      // The control's claude fixes the bug and asks for a PR, then the API cuts it off.
      const real = join(w.bin, "claude-real");
      await writeFile(real, await readFile(join(w.bin, "claude")), { mode: 0o755 });
      const cutOff = JSON.stringify({
        type: "result",
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: 529,
        result: "API Error: 529 Overloaded.",
      });
      const claude = `#!/bin/sh
case " $* " in *" --effort "*|*" --version "*) exec '${real}' "$@";; esac
'${real}' "$@" || exit
echo '${cutOff}'
exit 1
`;
      await writeFile(join(w.bin, "claude"), claude, { mode: 0o755 });
      const judged = judge(() => ({ verdict: "ship", usd: 0.5 }));
      const { attempts, out } = await run(judged);
      expect(judged.calls).toEqual(["adder.istack.r1.a1"]);
      const cut = attempts.filter((a) => a.arm === "control");
      expect(cut, out).toHaveLength(2);
      for (const line of cut) {
        expect(line).toMatchObject({
          ...{ hidden_tests: "pass", suite: "pass", guard: "pass", leak: false },
          ...NOT_REVIEWED,
          harness_error: "claude was cut off by an API outage: API Error: 529 Overloaded.",
        });
        expect(line).not.toHaveProperty("review_usd");
      }
    },
    TIMEOUT,
  );
});

describe("reviews that fail, and what reviews cost", () => {
  // Two repeats, so four reviews: one throws, one times out, one answers what isn't a verdict,
  // and one says ship.
  const answers: Record<string, () => Review> = {
    "adder.istack.r1.a1": () => {
      throw new Error("the reviewer is down\nmore");
    },
    "adder.control.r1.a1": () => ({
      failure: "it ran out of time after 20 minutes",
      usd: "unknown",
    }),
    "adder.istack.r2.a1": () => ({ verdict: "maybe", usd: 0.25 }) as unknown as Review,
    "adder.control.r2.a1": () => ({ verdict: "ship", usd: 1.75 }),
  };
  const judged = judge((name) => (answers[name] as () => Review)(), 1.5);
  let ran: Awaited<ReturnType<Awaited<ReturnType<typeof world>>["run"]>>;
  beforeAll(async () => {
    const { run } = await world({ istack: ["fix"], control: ["fix"] });
    ran = await run(judged, { repeats: 2, concurrency: 1 });
  }, TIMEOUT);

  it("record unknown with the review's failure as the harness's, and the report says inconclusive", async () => {
    const { attempts, lines } = ran;
    expect(judged.calls.sort()).toEqual(Object.keys(answers).sort());
    const failed = {
      "adder.istack.r1.a1": "review: it threw: the reviewer is down",
      "adder.control.r1.a1": "review: it ran out of time after 20 minutes",
      "adder.istack.r2.a1": "review: it gave an unusable answer",
    };
    for (const [name, why] of Object.entries(failed)) {
      expect(named(attempts, name), name).toMatchObject({ ...NOT_REVIEWED, harness_error: why });
      expect(report(lines)).toContain(
        `- The harness failed ${name.replace(/^adder\.(\w+)\.r(\d)\.a1$/, "adder, $1, repeat $2, attempt 1")}: ${why}\n`,
      );
    }
    expect(report(lines)).toContain("**Inconclusive.**");
    const shipped = named(attempts, "adder.control.r2.a1");
    expect(shipped).toMatchObject({ verdict: "ship", resolved: true });
    expect(shipped).not.toHaveProperty("harness_error");
  });

  it(
    "count toward the run's spend, failed ones included, at the maximum when unknown, and never toward an arm's dollars",
    async () => {
      const { attempts, lines, summary, out } = ran;
      const cost = (name: string) => {
        const { review_usd, review_usd_unknown } = named(attempts, name) as AttemptResult;
        return { review_usd, review_usd_unknown };
      };
      expect(cost("adder.istack.r1.a1")).toEqual({ review_usd: 1.5, review_usd_unknown: true });
      expect(cost("adder.control.r1.a1")).toEqual({ review_usd: 1.5, review_usd_unknown: true });
      expect(cost("adder.istack.r2.a1")).toEqual({
        review_usd: 0.25,
        review_usd_unknown: undefined,
      });
      expect(out).toContain("adder control r2 a1: review ship, $1.75, over its $1.50 maximum");
      expect(cost("adder.control.r2.a1")).toEqual({
        review_usd: 1.75,
        review_usd_unknown: undefined,
      });
      expect(out).toContain(
        "adder istack r1 a1: review: it threw: the reviewer is down, at most $1.50",
      );
      // The arms' dollars are their transcripts': a fix's one message, cents.
      const arms = attempts.reduce((sum, a) => sum + a.usd, 0);
      for (const a of attempts) expect(a.usd).toBeLessThan(0.1);
      const spent = Number(/^4 attempts, \$(\d+\.\d\d)/m.exec(summary)?.[1]);
      expect(spent).toBeCloseTo(arms + 5, 2);
      const text = report(lines);
      expect(text).toContain(`| total | 4 | $${arms.toFixed(2)} |`);
      expect(text).toContain(
        `Reviews: $5.00 over 4 reviews, 2 of unknown cost counted at their maximum. They are the cost of measuring, not of shipping, so they are in none of the arms' dollars above; with them the attempts and reviews cost $${(arms + 5).toFixed(2)}.`,
      );
    },
    TIMEOUT,
  );
});

describe("dollars that aren't a dollar amount", () => {
  it(
    "a review reporting them counts at the block's maximum and as unknown, on its line and in the run's spend",
    async () => {
      const { run } = await world({ istack: ["fix"], control: ["fix"] });
      const usd: Record<string, number> = {
        "adder.istack.r1.a1": Number.NaN,
        "adder.control.r1.a1": -3,
        "adder.istack.r2.a1": Number.POSITIVE_INFINITY,
        "adder.control.r2.a1": 0.25,
      };
      const judged = judge((name) => ({ verdict: "ship", usd: usd[name] as number }), 2);
      const { attempts, summary, out } = await run(judged, { repeats: 2, concurrency: 1 });
      expect(judged.calls.sort()).toEqual(Object.keys(usd).sort());
      for (const name of Object.keys(usd).slice(0, 3)) {
        expect(named(attempts, name), out).toMatchObject({
          review_usd: 2,
          review_usd_unknown: true,
        });
        expect(out).toContain(`${name.replaceAll(".", " ")}: review ship, at most $2.00`);
      }
      const known = named(attempts, "adder.control.r2.a1");
      expect(known).toMatchObject({ review_usd: 0.25 });
      expect(known).not.toHaveProperty("review_usd_unknown");
      const arms = attempts.reduce((sum, a) => sum + a.usd, 0);
      expect(Number(/^4 attempts, \$(\d+\.\d\d)/m.exec(summary)?.[1])).toBeCloseTo(arms + 6.25, 2);
    },
    TIMEOUT,
  );

  it(
    "a judge stating them as its maximum stops the run before any claude starts",
    async () => {
      for (const maxUsd of [Number.NaN, -1]) {
        const { w, run } = await world({ istack: ["fix"], control: ["fix"] });
        const refused = await run(judge(() => ({ verdict: "ship", usd: 0 }), maxUsd)).then(
          () => null,
          (error: Error) => error.message,
        );
        expect(await w.calls(), String(maxUsd)).toEqual([]);
        expect(refused).toBe(`The judge's maximum for adder is ${maxUsd}, not a dollar amount`);
      }
    },
    TIMEOUT,
  );
});

describe("the run's cap, with a judge", () => {
  it(
    "starts no block whose attempts it covers but not their reviews",
    async () => {
      const { w, run } = await world({ istack: ["fix"], control: ["fix"] });
      // Two attempts at $2.50 fit $6; with a review of up to $1 each they don't.
      const judged = judge(() => ({ verdict: "ship", usd: 1 }));
      const { summary, attempts } = await run(judged, { capUsd: 6, attemptUsd: 2.5 });
      expect(summary).toContain("1 block(s) not started");
      expect(await w.calls()).toEqual([]);
      expect(attempts).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "starts no retry it covers but not the retry's review",
    async () => {
      const { w, run } = await world({ istack: ["noop", "fix"], control: ["fix"] });
      // The block takes all of $7: two attempts at $2.50 and two reviews at $1. The control's
      // review, so its $3.50, lasts until iStack's retry is decided; that retry would fit beside it
      // at $2.50, but not with its review.
      const decided = Promise.withResolvers<void>();
      const judged = judge(async (name) => {
        if (name.includes(".control.")) await decided.promise;
        return { verdict: "ship", usd: 1 };
      });
      const { lines, out } = await run(
        judged,
        { capUsd: 7, attemptUsd: 2.5 },
        undefined,
        (line) => {
          if (line.startsWith("adder istack r1 a2: ")) decided.resolve();
        },
      );
      expect((await w.calls()).map((call) => [call.arm, call.attempt])).toEqual(
        expect.arrayContaining([
          ["istack", 1],
          ["control", 1],
        ]),
      );
      expect(await w.calls()).toHaveLength(2);
      expect(lines.filter((line) => line.kind === "skip")).toMatchObject([
        {
          arm: "istack",
          attempt: 2,
          cause: "run-cap",
          reason: expect.stringMatching(
            /^the run's \$7\.00 cap has \$3\.\d\d free, and the retry may spend \$2\.50 and its review \$1\.00$/,
          ),
        },
      ]);
      expect(judged.calls, out).toEqual(["adder.control.r1.a1"]);
    },
    TIMEOUT,
  );
});

describe("a ticket's caps, with a judge", () => {
  it(
    "never lose an arm its retry to a review, however much the review cost",
    async () => {
      const { w, run } = await world({ istack: ["fix"], control: ["fix", "fix"] });
      // The control's first claude commits the fix but its PR description is taken away, so the
      // attempt passes every check, is reviewed and still needs a retry. Its $40 review is more
      // than the ticket's caps have left; the run's $1000 cap covers everything.
      const fake = join(w.bin, "claude-fixes");
      await writeFile(fake, await readFile(join(w.bin, "claude")), { mode: 0o755 });
      const once = join(w.dir, "pr-taken");
      const claude = `#!/bin/sh
'${fake}' "$@" || exit
case " $* " in *" --effort "*|*" --version "*) exit 0;; esac
set -C
{ : > '${once}'; } 2>/dev/null || exit 0
while [ $# -gt 1 ]; do [ "$1" = --add-dir ] && rm "$2/pr.md"; shift; done
`;
      await writeFile(join(w.bin, "claude"), claude, { mode: 0o755 });
      const judged = judge(() => ({ verdict: "ship", usd: 40 }), 40);
      const { attempts, lines, out } = await run(judged, { capUsd: 1000 });
      expect(
        lines.filter((line) => line.kind === "skip"),
        out,
      ).toEqual([]);
      expect(out).toMatch(/^adder control r1 a1: it asked for no PR; hidden pass, suite pass/m);
      expect(named(attempts, "adder.control.r1.a1")).toMatchObject({ review_usd: 40 });
      expect(named(attempts, "adder.control.r1.a2")).toMatchObject({ verdict: "ship" });
      expect(judged.calls.sort()).toEqual([
        "adder.control.r1.a1",
        "adder.control.r1.a2",
        "adder.istack.r1.a1",
      ]);
    },
    TIMEOUT,
  );
});

describe("stopping a run", () => {
  it(
    "tells a running review to stop and waits for it, and starts no new one",
    async () => {
      // The control's review runs until it is told to stop; the run is stopped as the output says
      // iStack's retry is graded, so its review is due after the stop.
      const { run } = await world({ istack: ["noop", "fix"], control: ["fix"] });
      let ended = false;
      const judged = judge(
        (_, signal) =>
          new Promise<Review>((resolve) => {
            const stopped = () => {
              ended = true;
              resolve({ failure: "it was told to stop", usd: "unknown" });
            };
            if (signal.aborted) stopped();
            else signal.addEventListener("abort", stopped);
          }),
      );
      const stop = new AbortController();
      let atStop: unknown[] = [];
      const { attempts, lines, out } = await run(judged, {}, stop.signal, (line) => {
        if (!line.startsWith("adder istack r1 a2: asked for a PR")) return;
        atStop = [[...judged.calls], ended];
        stop.abort();
      });
      // When the run was stopped, the control's review was running and hadn't ended.
      expect(atStop, out).toEqual([["adder.control.r1.a1"], false]);
      expect(ended).toBe(true);
      expect(judged.calls).toEqual(["adder.control.r1.a1"]);
      expect(named(attempts, "adder.control.r1.a1"), out).toMatchObject({
        ...NOT_REVIEWED,
        harness_error: "review: it was told to stop",
        review_usd: 1,
        review_usd_unknown: true,
      });
      const retry = named(attempts, "adder.istack.r1.a2");
      expect(retry).toMatchObject({
        ...NOT_REVIEWED,
        hidden_tests: "pass",
        harness_error: "review: the run was stopped before it started",
      });
      expect(retry).not.toHaveProperty("review_usd");
      expect(report(lines)).toContain("**Inconclusive.**");
      expect(report(lines)).toContain(
        "- The harness failed adder, istack, repeat 1, attempt 2: review: the run was stopped before it started\n",
      );
    },
    TIMEOUT,
  );
});

describe("results files", () => {
  it("written before reviews were accounted for still read, and new lines read too", async () => {
    const old = {
      ...{ v: 1, kind: "attempt", recorded_at: "2026-12-17T00:00:00.000Z", run: "r" },
      ...{ case: "g01", arm: "istack", repeat: 1, attempt: 1 },
      ...{ hidden_tests: "pass", suite: "pass", guard: "pass", leak: false, verdict: "unknown" },
      ...{ resolved: false, usd: 2, wall_clock_s: 60, sessions: ["s"], diff: null },
      tokens: { input: 1, output: 2, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
      review_minutes: null,
      user_verdict: null,
    };
    const reviewed = attemptResult({ arm: "control", review_usd: 1.5, review_usd_unknown: true });
    const file = join(await tempDir(), "results.jsonl");
    await writeFile(file, `${JSON.stringify(old)}\n${JSON.stringify(reviewed)}\n`);
    expect(await readResults(file)).toEqual([old, reviewed]);
    expect(renderBenchReport(foldResults([old as AttemptResult]), OPTIONS)).not.toContain(
      "Reviews:",
    );
    await writeFile(file, `${JSON.stringify({ ...reviewed, review_usd: -1 })}\n`);
    await expect(readResults(file)).rejects.toThrow(/line 1/);
  });
});
