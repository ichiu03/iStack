// `ledger report`: the user's minutes and dollars per correctly shipped ticket, and the revert
// rate against the 5% target, by agent and ticket type, for a time window against the one before.
// The engine serves the same report as data (buildReport) and its overall numbers (results);
// renderReport prints it as text.
import type { LedgerReport, ReportWindow, ResultNumbers, Results } from "../api.ts";
import { type AttemptRow, foldAttempts, type LedgerLine } from "./ledger.ts";

const DAY_MS = 86_400_000;
const REVERT_TARGET_PERCENT = 5;
const HEADINGS = ["group", "attempts", "shipped", "review min", "dollars", "revert rate"];

const SECTIONS: [string, (attempt: AttemptRow) => string][] = [
  ["Overall", () => "all"],
  ["By agent", (attempt) => attempt.agent],
  ["By ticket type", (attempt) => attempt.type ?? "none"],
];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** What a group of attempts comes to: every figure the report prints and the window shows. */
function numbers(attempts: AttemptRow[]): ResultNumbers {
  const merged = attempts.filter((attempt) => attempt.outcome === "merged");
  const what = ({ repo = "", ticket, pr }: AttemptRow) => `${repo} ${ticket ?? `pr ${pr}`}`;
  const shipped = new Set(merged.map(what)).size;
  const undone = attempts.filter((attempt) => attempt.outcome === "reverted").length;
  const everMerged = merged.length + undone;
  const minutes = attempts.map((attempt) => attempt.review_minutes);
  const perShipped = (values: number[]) => (shipped > 0 ? sum(values) / shipped : null);
  const unknown = shipped > 0 && minutes.includes(null);
  return {
    attempts: attempts.length,
    shipped,
    usd_per_shipped: perShipped(attempts.map((attempt) => attempt.usd)),
    merged: everMerged,
    undone,
    undone_rate: everMerged > 0 ? undone / everMerged : null,
    review_minutes: unknown ? "unknown" : perShipped(minutes as number[]),
  };
}

/** Those numbers as the report's cells: attempts, shipped, minutes, dollars, reverts. */
function figures(attempts: AttemptRow[]): string[] {
  const { shipped, usd_per_shipped, undone_rate, review_minutes } = numbers(attempts);
  const rate = (undone_rate ?? 0) * 100;
  return [
    String(attempts.length),
    String(shipped),
    typeof review_minutes === "number" ? review_minutes.toFixed(1) : (review_minutes ?? "n/a"),
    usd_per_shipped === null ? "n/a" : `$${usd_per_shipped.toFixed(2)}`,
    undone_rate === null
      ? "n/a"
      : `${rate.toFixed(1)}% ${rate <= REVERT_TARGET_PERCENT ? "ok" : "over"}`,
  ];
}

function table(rows: string[][]): string {
  const widths = HEADINGS.map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const last = HEADINGS.length - 1;
  return rows
    .map((row) => row.map((cell, i) => (i < last ? cell.padEnd(widths[i] ?? 0) : cell)).join("  "))
    .join("\n");
}

function rowsOf(
  groupOf: (attempt: AttemptRow) => string,
  current: AttemptRow[],
  previous: AttemptRow[] | null,
): string[][] {
  const groups = [...new Set([...current, ...(previous ?? [])].map(groupOf))].sort();
  return groups.map((group) => {
    const now = figures(current.filter((attempt) => groupOf(attempt) === group));
    if (!previous) return [group, ...now];
    const before = figures(previous.filter((attempt) => groupOf(attempt) === group));
    return [group, ...now.map((figure, i) => `${figure} (${before[i]})`)];
  });
}

/** The window's attempts, and those of the window of the same length before it (null for `all`). */
function split(attempts: AttemptRow[], window: ReportWindow, now: Date) {
  if (window === "all") return { current: attempts, previous: null };
  const span = Number.parseInt(window, 10) * DAY_MS;
  const start = now.getTime() - span;
  const endedFrom = (from: number, to: number) => (attempt: AttemptRow) => {
    const at = Date.parse(attempt.ended_at);
    return at >= from && at < to;
  };
  return {
    // No end: one that ended this millisecond, or before the clock was set back, counts too.
    current: attempts.filter(endedFrom(start, Number.POSITIVE_INFINITY)),
    previous: attempts.filter(endedFrom(start - span, start)),
  };
}

/** The report's overall numbers for a window, and for the one before it. */
export function results(lines: LedgerLine[], window: ReportWindow, now: Date): Results {
  const { current, previous } = split(foldAttempts(lines), window, now);
  return { window, current: numbers(current), previous: previous && numbers(previous) };
}

function headingOf(window: ReportWindow, now: Date): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const end = now.getTime();
  if (window === "all") return `Ledger report: all time to ${day(end)}, no previous window`;
  const days = Number.parseInt(window, 10);
  return `Ledger report: last ${days} days (${day(end - days * DAY_MS)} to ${day(end)}), previous ${days} days in brackets`;
}

export function buildReport(lines: LedgerLine[], window: ReportWindow, now: Date): LedgerReport {
  const attempts = foldAttempts(lines);
  const { current, previous } = split(attempts, window, now);
  return {
    attempts: attempts.length,
    heading: headingOf(window, now),
    notes: [
      "Shipped: merged and not reverted. Review minutes and dollars: per shipped ticket.",
      `Revert rate: reverted / merged, target ${REVERT_TARGET_PERCENT}% or less. unknown: an attempt has no review minutes.`,
    ],
    columns: HEADINGS,
    sections: SECTIONS.map(([title, groupOf]) => ({
      title,
      rows: rowsOf(groupOf, current, previous),
    })),
  };
}

export function renderReport(lines: LedgerLine[], window: ReportWindow, now: Date): string {
  const { heading, notes, columns, sections } = buildReport(lines, window, now);
  return [
    heading,
    ...notes,
    ...sections.map(({ title, rows }) => `\n${title}\n${table([columns, ...rows])}`),
  ].join("\n");
}
