import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { attemptResult, dryRun, writeRun } from "../../test-support/bench-fixtures.ts";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { renderBenchReport } from "../src/bench/report.ts";

const run = promisify(execFile);
const OPTIONS = { treatment: "istack", reference: "control", seed: 1, resamples: 2000 } as const;

describe("benchmark report", () => {
  it("has the decision with its numbers, the comparison, per-arm and per-case tables and cost totals", () => {
    const report = renderBenchReport(dryRun(), OPTIONS);
    for (const heading of [
      "## Decision",
      "## Comparison",
      "## Per arm",
      "## Per case",
      "## The reviewer against the user",
      "## Cost totals",
    ]) {
      expect(report).toContain(heading);
    }
    expect(report).toMatch(/\*\*(Adopt istack|Keep control)\.\*\* Decided on dollars/);
    expect(report).toMatch(
      /Resolved count at least the reference's minus 1 \| (yes|no) \| \d+ of 12 against \d+ of 12/,
    );
    expect(report).toMatch(
      /Dollars per correctly shipped ticket: \$\d+\.\d\d against \$\d+\.\d\d, ratio \d\.\d\d \(90% interval/,
    );
    expect(report).toContain("not timed yet");
    expect(report).toMatch(/\| g12 \| \d\/3 \|/);
    expect(report).toMatch(/\| total \| \d+ \| \$\d+\.\d\d \|/);
    expect(renderBenchReport(dryRun(), OPTIONS)).toBe(report);
  });

  it("says when too few tickets are discordant to tell, and lists hard regressions", () => {
    const attempts = [1, 2, 3].flatMap((repeat) => [
      attemptResult({ case: "g01", arm: "istack", repeat, verdict: "fix" }),
      attemptResult({ case: "g01", arm: "control", repeat }),
    ]);
    const report = renderBenchReport(attempts, OPTIONS);
    expect(report).toContain("fewer than 6 discordant tickets no split can reach p < 0.05");
    expect(report).toContain("read their transcripts): g01.");
    expect(report).toContain("| g01 | 0/3 | $15.00 | 3/3 | $15.00 | hard regression |");
    expect(report).toContain("**Keep control.**");
  });

  it("reports the reviewer's agreement with the user on timed reviews", () => {
    const attempts = [
      attemptResult({ review_minutes: 4, user_verdict: "ship" }),
      attemptResult({ arm: "control", review_minutes: 6, user_verdict: "reject" }),
    ];
    const report = renderBenchReport(attempts, OPTIONS);
    expect(report).toContain(
      "On 2 timed reviews the user said 1 ship, 0 fix, 1 reject. The reviewer agreed on ship or not ship in 1 (50%).",
    );
    expect(report).toContain("Decided on minutes");
  });

  // Spawns node on the TypeScript sources twice: slow on a busy machine.
  it("is written from a results file by the command line", { timeout: 20_000 }, async () => {
    const dir = await tempDir();
    const { results } = await writeRun(dir, dryRun());
    const out = join(dir, "report.md");
    const cli = join(import.meta.dirname, "../src/bench/cli.ts");
    const { stdout } = await run(process.execPath, [
      cli,
      "report",
      "--results",
      results,
      "--out",
      out,
    ]);
    expect(stdout).toContain(`Wrote ${out}`);
    await expect(
      run(process.execPath, [cli, "report", "--results", results, "--treatment", "codex"]),
    ).rejects.toThrow(/unknown arm "codex"/);
  });
});
