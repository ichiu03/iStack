import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { attemptRow, tempDir } from "../../test-support/ledger-fixtures.ts";
import type { LedgerLine } from "../src/ledger/ledger.ts";
import { buildReport, renderReport } from "../src/ledger/report.ts";

const NOW = new Date("2026-12-20T00:00:00.000Z");

// Current 7-day window: 10, 11 (reverted later) and 12 (no review minutes). Previous: 5.
// Only "all" reaches 1.
const LEDGER: LedgerLine[] = [
  attemptRow({
    pr: 1,
    ticket: 1,
    type: "docs",
    usd: 1,
    review_minutes: 2,
    ended_at: "2026-12-01T10:00:00.000Z",
  }),
  attemptRow({ pr: 5, ticket: 5, usd: 3, review_minutes: 6, ended_at: "2026-12-10T10:00:00.000Z" }),
  attemptRow({
    pr: 10,
    ticket: 9,
    usd: 4,
    review_minutes: 10,
    ended_at: "2026-12-15T10:00:00.000Z",
  }),
  attemptRow({
    pr: 11,
    ticket: 11,
    type: "bugfix",
    agent: "codex",
    usd: 1.5,
    review_minutes: 5,
    ended_at: "2026-12-16T10:00:00.000Z",
  }),
  attemptRow({
    pr: 12,
    ticket: 12,
    usd: 2,
    outcome: "closed",
    ended_at: "2026-12-17T10:00:00.000Z",
  }),
  { v: 1, kind: "outcome", recorded_at: "2026-12-18T00:00:00.000Z", pr: 11, outcome: "reverted" },
];

const LEGEND = [
  "Shipped: merged and not reverted. Review minutes and dollars: per shipped ticket.",
  "Revert rate: reverted / merged, target 5% or less. unknown: an attempt has no review minutes.",
];

describe("ledger report", () => {
  it("prints the 7-day window against the 7 days before", () => {
    expect(renderReport(LEDGER, "7d", NOW)).toBe(
      [
        "Ledger report: last 7 days (2026-12-13 to 2026-12-20), previous 7 days in brackets",
        ...LEGEND,
        "",
        "Overall",
        "group  attempts  shipped  review min     dollars        revert rate",
        "all    3 (1)     1 (1)    unknown (6.0)  $7.50 ($3.00)  50.0% over (0.0% ok)",
        "",
        "By agent",
        "group        attempts  shipped  review min     dollars        revert rate",
        "claude-code  2 (1)     1 (1)    unknown (6.0)  $6.00 ($3.00)  0.0% ok (0.0% ok)",
        "codex        1 (0)     0 (0)    n/a (n/a)      n/a (n/a)      100.0% over (n/a)",
        "",
        "By ticket type",
        "group    attempts  shipped  review min     dollars        revert rate",
        "bugfix   1 (0)     0 (0)    n/a (n/a)      n/a (n/a)      100.0% over (n/a)",
        "feature  2 (1)     1 (1)    unknown (6.0)  $6.00 ($3.00)  0.0% ok (0.0% ok)",
      ].join("\n"),
    );
  });

  it("prints all time with no previous window", () => {
    expect(renderReport(LEDGER, "all", NOW)).toBe(
      [
        "Ledger report: all time to 2026-12-20, no previous window",
        ...LEGEND,
        "",
        "Overall",
        "group  attempts  shipped  review min  dollars  revert rate",
        "all    5         3        unknown     $3.83    25.0% over",
        "",
        "By agent",
        "group        attempts  shipped  review min  dollars  revert rate",
        "claude-code  4         3        unknown     $3.33    0.0% ok",
        "codex        1         0        n/a         n/a      100.0% over",
        "",
        "By ticket type",
        "group    attempts  shipped  review min  dollars  revert rate",
        "bugfix   1         0        n/a         n/a      100.0% over",
        "docs     1         1        2.0         $1.00    0.0% ok",
        "feature  3         2        unknown     $4.50    0.0% ok",
      ].join("\n"),
    );
  });
});

describe("ledger report as data", () => {
  it("holds the same heading, notes, groups and figures that renderReport prints", () => {
    for (const window of ["7d", "30d", "all"] as const) {
      const report = buildReport(LEDGER, window, NOW);
      const text = renderReport(LEDGER, window, NOW).split("\n");
      expect(report.attempts).toBe(5);
      expect(text.slice(0, 3)).toEqual([report.heading, ...report.notes]);
      expect(report.sections.map((section) => section.title)).toEqual([
        "Overall",
        "By agent",
        "By ticket type",
      ]);
      for (const { title, rows } of report.sections) {
        const start = text.indexOf(title) + 1;
        const printed = text.slice(start, start + rows.length + 1);
        expect(printed.map((line) => line.split(/ {2,}/))).toEqual([report.columns, ...rows]);
      }
    }
  });
});

describe("ledger command", () => {
  const run = promisify(execFile);
  const cli = join(import.meta.dirname, "..", "src", "ledger", "cli.ts");

  it("prints the report for the ledger ISTACK_LEDGER names", async () => {
    const file = join(await tempDir(), "ledger.jsonl");
    await writeFile(file, LEDGER.map((line) => `${JSON.stringify(line)}\n`).join(""));
    const env = { ...process.env, ISTACK_LEDGER: file };
    const { stdout } = await run(process.execPath, [cli, "report", "--window", "all"], { env });
    expect(stdout).toContain("feature  3         2        unknown     $4.50    0.0% ok");
  });

  it("rejects a window it doesn't know", async () => {
    const env = { ...process.env, ISTACK_LEDGER: join(await tempDir(), "ledger.jsonl") };
    await expect(run(process.execPath, [cli, "report", "--window", "9d"], { env })).rejects.toThrow(
      /--window must be 7d, 30d or all/,
    );
  });
});
