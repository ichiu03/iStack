// `ledger report`: the user's minutes and dollars per correctly shipped ticket, and the revert
// rate against the 5% target, by agent and ticket type, for a time window against the one before.
import { type AttemptRow, foldAttempts, type LedgerLine } from "./ledger.ts";

export const WINDOWS = ["7d", "30d", "all"] as const;
export type Window = (typeof WINDOWS)[number];

const DAY_MS = 86_400_000;
const REVERT_TARGET_PERCENT = 5;
const HEADINGS = ["group", "attempts", "shipped", "review min", "dollars", "revert rate"];

const SECTIONS: [string, (attempt: AttemptRow) => string][] = [
  ["Overall", () => "all"],
  ["By agent", (attempt) => attempt.agent],
  ["By ticket type", (attempt) => attempt.type ?? "none"],
];

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** The figures for one group in one window, formatted: attempts, shipped, minutes, dollars, reverts. */
function figures(attempts: AttemptRow[]): string[] {
  const shipped = attempts.filter((attempt) => attempt.outcome === "merged");
  const tickets = new Set(shipped.map((attempt) => attempt.ticket ?? `pr ${attempt.pr}`)).size;
  const merged = attempts.filter((a) => a.outcome === "merged" || a.outcome === "reverted").length;
  const reverted = attempts.filter((attempt) => attempt.outcome === "reverted").length;
  const minutes = attempts.map((attempt) => attempt.review_minutes);
  const rate = (reverted / merged) * 100;
  let review = "n/a";
  if (tickets > 0) {
    review = minutes.includes(null) ? "unknown" : (sum(minutes as number[]) / tickets).toFixed(1);
  }
  return [
    String(attempts.length),
    String(tickets),
    review,
    tickets > 0 ? `$${(sum(attempts.map((attempt) => attempt.usd)) / tickets).toFixed(2)}` : "n/a",
    merged > 0 ? `${rate.toFixed(1)}% ${rate <= REVERT_TARGET_PERCENT ? "ok" : "over"}` : "n/a",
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

function section(
  title: string,
  groupOf: (attempt: AttemptRow) => string,
  current: AttemptRow[],
  previous: AttemptRow[] | null,
): string {
  const groups = [...new Set([...current, ...(previous ?? [])].map(groupOf))].sort();
  const rows = groups.map((group) => {
    const now = figures(current.filter((attempt) => groupOf(attempt) === group));
    if (!previous) return [group, ...now];
    const before = figures(previous.filter((attempt) => groupOf(attempt) === group));
    return [group, ...now.map((figure, i) => `${figure} (${before[i]})`)];
  });
  return `${title}\n${table([HEADINGS, ...rows])}`;
}

export function renderReport(lines: LedgerLine[], window: Window, now: Date): string {
  const attempts = foldAttempts(lines);
  const end = now.getTime();
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  let current = attempts;
  let previous: AttemptRow[] | null = null;
  let heading = `Ledger report: all time to ${day(end)}, no previous window`;
  if (window !== "all") {
    const days = Number.parseInt(window, 10);
    const span = days * DAY_MS;
    const within = (start: number) => (attempt: AttemptRow) => {
      const at = Date.parse(attempt.ended_at);
      return at >= start && at < start + span;
    };
    current = attempts.filter(within(end - span));
    previous = attempts.filter(within(end - 2 * span));
    heading = `Ledger report: last ${days} days (${day(end - span)} to ${day(end)}), previous ${days} days in brackets`;
  }
  return [
    heading,
    "Shipped: merged and not reverted. Review minutes and dollars: per shipped ticket.",
    `Revert rate: reverted / merged, target ${REVERT_TARGET_PERCENT}% or less. unknown: an attempt has no review minutes.`,
    ...SECTIONS.map(([title, groupOf]) => `\n${section(title, groupOf, current, previous)}`),
  ].join("\n");
}
