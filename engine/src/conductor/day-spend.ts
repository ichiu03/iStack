// What each day's work has cost, on the day it was spent: the only thing the daily limit goes by. Every
// run, check and answer has one row somewhere whose dollars grow while it works. For one that a midnight
// finds at work, `day_starts` keeps what it had cost by then, so that the new day counts only the rest.
// See docs/architecture.md, "The daily money limit".
import type { DatabaseSync } from "node:sqlite";
import { EARLIER } from "./review-rows.ts";

/** Made when missing as a store is opened. `item` names the row the dollars are in (ITEMS). */
export const DAY_STARTS_TABLE = `CREATE TABLE IF NOT EXISTS day_starts (
    item TEXT NOT NULL,
    day TEXT NOT NULL,
    usd REAL NOT NULL,
    PRIMARY KEY (item, day)
  ) STRICT`;

const REVIEW = "'review ' || repo || '#' || number || '@' || head || ' ' || started_at";

const PIECE =
  "'piece ' || repo || '#' || number || '/' || attempt || '-' || n || ' ' || started_at";

/** All that costs money: each with its name, its dollars so far and when it started. */
const ITEMS = `SELECT 'run ' || repo || '#' || number || '/' || attempt AS item, usd, started_at,
      ended_at IS NULL AS going FROM attempts
  UNION ALL SELECT ${REVIEW}, usd - ${EARLIER}, started_at, ended_at IS NULL FROM reviews
  UNION ALL SELECT ${REVIEW}, usd, started_at, 0 FROM earlier_reviews
  UNION ALL SELECT ${PIECE}, usd, started_at, state = 'checking' FROM pieces WHERE started_at IS NOT NULL
  UNION ALL SELECT ${PIECE}, usd, started_at, 0 FROM earlier_piece_checks
  UNION ALL SELECT 'planted ' || id, usd, started_at, ended_at IS NULL FROM planted_checks
  UNION ALL SELECT 'pstack ' || id, usd, started_at, ended_at IS NULL FROM pstack_updates
  UNION ALL SELECT 'alfred ' || id, usd, started_at, ended_at IS NULL FROM alfred_runs`;

/** The start of the local day containing `now`, as an ISO time. */
export function dayStart(now: Date): string {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
}

/** The date of that day, which stays the same day when this Mac's time zone changes. */
export function dateOf(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** `DayStore.beginDay`: called with the time before any row that is going gets new dollars. */
export type BeginDay = (now: Date) => void;

export interface DayStore {
  /**
   * Keeps what all that is at work had cost before the day `now` is in: the first call of a day counts, so
   * it comes before any of that gets new dollars.
   */
  beginDay: BeginDay;
  /**
   * The dollars of all that started at or after `since` (ISO), with what was spent since then by what was at
   * work already, when `since` is the start of a day that `beginDay` knows.
   */
  spentSince(since: string): number;
}

/** The store's methods for it, on its connection. */
export function dayStore(db: DatabaseSync): DayStore {
  const begin = db.prepare(
    `INSERT OR IGNORE INTO day_starts SELECT item, :day, usd FROM (${ITEMS})
      WHERE going AND started_at < :day`,
  );
  const spent = db.prepare(
    `SELECT coalesce(sum(iif(started_at >= :day, items.usd, max(items.usd - had.usd, 0))), 0) AS usd
      FROM (${ITEMS}) AS items LEFT JOIN day_starts AS had ON had.item = items.item AND had.day = :day
      WHERE started_at >= :day OR had.item IS NOT NULL`,
  );
  return {
    beginDay: (now) => begin.run({ day: dayStart(now) }),
    spentSince: (day) => (spent.get({ day }) as { usd: number }).usd,
  };
}
