// Builders for the benchmark tests: results lines and synthetic runs. Synthetic runs are seeded,
// so the dry-run report in docs/proof/benchmark-v1/ is reproducible.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { grade } from "../engine/src/bench/grade.ts";
import type { Arm, AttemptResult } from "../engine/src/bench/results.ts";
import { seededRandom } from "../engine/src/bench/stats.ts";

export function attemptResult(over: Partial<AttemptResult> = {}): AttemptResult {
  const attempt: AttemptResult = {
    v: 1,
    kind: "attempt",
    recorded_at: "2026-12-17T00:00:00.000Z",
    run: "run-1",
    case: "g01",
    arm: "istack",
    repeat: 1,
    attempt: 1,
    hidden_tests: "pass",
    suite: "pass",
    guard: "pass",
    leak: false,
    verdict: "ship",
    resolved: true,
    usd: 5,
    tokens: { input: 1, output: 2, cache_read: 3, cache_write_5m: 4, cache_write_1h: 5 },
    wall_clock_s: 600,
    sessions: ["s1"],
    diff: null,
    review_minutes: null,
    user_verdict: null,
    ...over,
  };
  return { ...attempt, resolved: grade(attempt) };
}

/** One arm's behaviour in a synthetic run: chance a repeat resolves, and dollars per attempt. */
export interface ArmProfile {
  resolveRate: number;
  usd: number;
}

/**
 * A synthetic run: every case × repeat for each arm, a retry after each failed first try. Each
 * case gets its own difficulty and size, shared by both arms, so arms are paired as in a real run.
 */
export function syntheticRun(
  seed: number,
  cases: number,
  repeats: number,
  profiles: Partial<Record<Arm, ArmProfile>>,
): AttemptResult[] {
  const random = seededRandom(seed);
  const results: AttemptResult[] = [];
  for (let c = 1; c <= cases; c++) {
    const id = `g${String(c).padStart(2, "0")}`;
    const difficulty = random() - 0.5;
    const size = Math.exp((random() - 0.5) * 0.8);
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const [arm, profile] of Object.entries(profiles) as [Arm, ArmProfile][]) {
        results.push(...repeatAttempts(random, { id, arm, repeat, difficulty, size, profile }));
      }
    }
  }
  return results;
}

interface RepeatSpec {
  id: string;
  arm: Arm;
  repeat: number;
  difficulty: number;
  size: number;
  profile: ArmProfile;
}

const vary = (random: () => number) => 0.7 + 0.6 * random();

function oneAttempt(random: () => number, spec: RepeatSpec, attempt: number): AttemptResult {
  const { id, arm, repeat, difficulty, size, profile } = spec;
  const ok = random() < profile.resolveRate - difficulty;
  const hidden = ok || random() < 0.5;
  const suite = ok || random() < 0.7;
  const unresolved = hidden ? "fix" : "unknown";
  const name = `${arm}-${id}-${repeat}-${attempt}`;
  const usd = Math.round(profile.usd * size * vary(random) * 100) / 100;
  // Roughly an Opus session's mix: mostly cache reads.
  const per = (tokensPerDollar: number) => Math.round(usd * tokensPerDollar);
  const tokens = {
    input: per(500),
    output: per(8000),
    cache_read: per(150_000),
    cache_write_5m: per(20_000),
    cache_write_1h: 0,
  };
  return attemptResult({
    case: id,
    arm,
    repeat,
    attempt,
    hidden_tests: hidden ? "pass" : "fail",
    suite: suite ? "pass" : "fail",
    verdict: ok ? "ship" : unresolved,
    usd,
    tokens,
    wall_clock_s: Math.round(900 * size * vary(random)),
    sessions: [name],
    diff: `diffs/${name}.diff`,
  });
}

/** A repeat: the first try, and a retry if it wasn't resolved. */
function repeatAttempts(random: () => number, spec: RepeatSpec): AttemptResult[] {
  const first = oneAttempt(random, spec, 1);
  return first.resolved ? [first] : [first, oneAttempt(random, spec, 2)];
}

/** The synthetic run the dry-run report and the review screenshot use: 12 cases × 3 repeats. */
export const dryRun = () =>
  syntheticRun(2026, 12, 3, {
    istack: { resolveRate: 0.78, usd: 4.2 },
    control: { resolveRate: 0.72, usd: 6 },
  });

/**
 * Lays a run out on disk as the harness will: `results.jsonl`, each attempt's diff under `diffs/`,
 * and a golden folder with each case's `ticket.md`. Diffs and tickets never name the arm.
 */
export async function writeRun(dir: string, attempts: AttemptResult[]) {
  const results = join(dir, "results.jsonl");
  const golden = join(dir, "golden");
  await mkdir(join(dir, "diffs"), { recursive: true });
  await writeFile(results, attempts.map((a) => `${JSON.stringify(a)}\n`).join(""));
  const diffs = attempts.flatMap((a) =>
    a.diff ? [writeFile(join(dir, a.diff), syntheticDiff(a))] : [],
  );
  const tickets = [...new Set(attempts.map((a) => a.case))].map(async (id) => {
    await mkdir(join(golden, id), { recursive: true });
    await writeFile(join(golden, id, "ticket.md"), syntheticTicket(id));
  });
  await Promise.all([...diffs, ...tickets]);
  return { results, golden };
}

function syntheticTicket(id: string): string {
  return [
    `### Goal`,
    `Synthetic case ${id}: \`pnpm ledger report\` prints a per-size section.`,
    ``,
    `### Done criteria`,
    `- [ ] The report has a "By size" section with one row per size label. Check: a unit test.`,
    ``,
  ].join("\n");
}

function syntheticDiff({ case: id, repeat, attempt }: AttemptResult): string {
  const name = `bySize${repeat}${attempt}`;
  return [
    `diff --git a/engine/src/ledger/report.ts b/engine/src/ledger/report.ts`,
    `--- a/engine/src/ledger/report.ts`,
    `+++ b/engine/src/ledger/report.ts`,
    `@@ -12,6 +12,7 @@ const SECTIONS: [string, (attempt: AttemptRow) => string][] = [`,
    `   ["Overall", () => "all"],`,
    `   ["By agent", (attempt) => attempt.agent],`,
    `   ["By ticket type", (attempt) => attempt.type ?? "none"],`,
    `+  ["By size", (attempt) => attempt.size ?? "none"], // ${id}`,
    ` ];`,
    `diff --git a/engine/test/ledger-report.test.ts b/engine/test/ledger-report.test.ts`,
    `--- a/engine/test/ledger-report.test.ts`,
    `+++ b/engine/test/ledger-report.test.ts`,
    `@@ -40,3 +40,8 @@`,
    `+  it("${name}: groups by size", () => {`,
    `+    const report = buildReport([attemptRow({ size: "S" })], "all", NOW);`,
    `+    expect(report.sections.map((s) => s.title)).toContain("By size");`,
    `-  // TODO: sizes`,
    `+  });`,
    ``,
  ].join("\n");
}
