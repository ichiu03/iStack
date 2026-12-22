// C7: the results the window shows are the ledger report's own numbers.
import { describe, expect, it } from "vitest";
import { attemptRow } from "../../test-support/ledger-fixtures.ts";
import { REPORT_WINDOWS, type ReportWindow, type ResultNumbers, type Results } from "../src/api.ts";
import type { LedgerLine } from "../src/ledger/ledger.ts";
import { buildReport, results } from "../src/ledger/report.ts";

const NOW = new Date("2026-12-20T00:00:00.000Z");
const DAY = 86_400_000;

/** The numbers written as the report's "Overall" row writes them. */
function asReported({ attempts, shipped, ...rest }: ResultNumbers): string[] {
  const { review_minutes: minutes, usd_per_shipped: usd, undone_rate: undone } = rest;
  const percent = (undone ?? 0) * 100;
  return [
    String(attempts),
    String(shipped),
    minutes === null ? "n/a" : minutes === "unknown" ? minutes : minutes.toFixed(1),
    usd === null ? "n/a" : `$${usd.toFixed(2)}`,
    undone === null ? "n/a" : `${percent.toFixed(1)}% ${percent <= 5 ? "ok" : "over"}`,
  ];
}

/** Ledgers of every shape: a few attempts each, by a small seeded generator. */
function ledger(seed: number): LedgerLine[] {
  let s = seed;
  const next = (below: number) => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((s / 2 ** 31) * below);
  };
  const outcomes = ["merged", "merged", "reverted", "closed", "open", "failed"] as const;
  return Array.from({ length: next(8) }, (_, i) => {
    const outcome = outcomes[next(outcomes.length)] ?? "open";
    return attemptRow({
      pr: outcome === "failed" ? null : i + 1,
      ticket: next(4) === 0 ? null : next(5),
      outcome,
      usd: next(4000) / 100,
      review_minutes: next(6) === 0 ? null : next(30),
      ended_at: new Date(NOW.getTime() - next(70) * DAY).toISOString(),
    });
  });
}

/** The report's "Overall" cells for these results: the window before in brackets, if there is one. */
function overall({ current, previous }: Results): string[] {
  const before = previous && asReported(previous);
  return asReported(current).map((cell, i) => (before ? `${cell} (${before[i]})` : cell));
}

/** A ledger's results as the report's cells, checked against the report's own; adds them to `seen`. */
function check(seed: number, window: ReportWindow, seen: Set<string>): void {
  const lines = ledger(seed);
  const got = results(lines, window, NOW);
  const [row] = buildReport(lines, window, NOW).sections[0]?.rows ?? [];
  // The report has no row when neither window has an attempt.
  const none = !got.current.attempts && !got.previous?.attempts;
  expect(row?.slice(1), `seed ${seed}`).toEqual(none ? undefined : overall(got));
  for (const cell of asReported(got.current)) seen.add(cell);
}

describe("results", () => {
  it.each(REPORT_WINDOWS)(
    "match the report's overall row on the same ledger, over %s",
    (window) => {
      const seen = new Set<string>();
      for (let seed = 1; seed <= 200; seed++) check(seed, window, seen);
      for (const cell of ["n/a", "unknown", "0.0% ok", "100.0% over"]) expect(seen).toContain(cell);
    },
  );

  it("give plain numbers: shipped, dollars, undone and review minutes", () => {
    const lines = [
      attemptRow({ pr: 1, ticket: 1, usd: 4, review_minutes: 10 }),
      attemptRow({ pr: 2, ticket: 2, usd: 2, review_minutes: 5, outcome: "reverted" }),
      attemptRow({ pr: 3, ticket: 3, usd: 3, review_minutes: 3 }),
      attemptRow({ pr: null, ticket: 3, usd: 1, review_minutes: 2, outcome: "failed" }),
    ];
    expect(results(lines, "7d", NOW)).toEqual({
      window: "7d",
      current: {
        ...{ attempts: 4, shipped: 2, usd_per_shipped: 5, review_minutes: 10 },
        ...{ merged: 3, undone: 1, undone_rate: 1 / 3 },
      },
      previous: {
        ...{ attempts: 0, shipped: 0, usd_per_shipped: null, review_minutes: null },
        ...{ merged: 0, undone: 0, undone_rate: null },
      },
    });
  });
});
