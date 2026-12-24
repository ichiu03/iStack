// The store's `checks_off` table: what the last look at GitHub found of a repo's checks that are
// switched off, one row per repo (switched-off.ts).
import type { DatabaseSync } from "node:sqlite";
import type { ChecksOff } from "../api.ts";

/** Made when missing as a store is opened, as `one_ways` is. `found` is a ChecksOff as JSON. */
export const CHECKS_OFF_TABLE = `CREATE TABLE IF NOT EXISTS checks_off (
    repo TEXT PRIMARY KEY,
    looked_at TEXT NOT NULL,
    found TEXT NOT NULL
  ) STRICT`;

export interface ChecksLook extends ChecksOff {
  /** When GitHub was asked (ISO). */
  looked_at: string;
}

export interface ChecksOffStore {
  /** What the last look found; undefined before the first. */
  checksLook(repo: string): ChecksLook | undefined;
  setChecksLook(repo: string, look: ChecksLook): void;
}

/** The store's methods for it, on its connection. */
export function checksOffStore(db: DatabaseSync): ChecksOffStore {
  const one = db.prepare("SELECT looked_at, found FROM checks_off WHERE repo = :repo");
  const keep = db.prepare("INSERT OR REPLACE INTO checks_off VALUES (:repo, :looked_at, :found)");
  return {
    checksLook: (repo) => {
      const row = one.get({ repo }) as { looked_at: string; found: string } | undefined;
      return row && { ...(JSON.parse(row.found) as ChecksOff), looked_at: row.looked_at };
    },
    setChecksLook: (repo, { looked_at, ...found }) =>
      void keep.run({ repo, looked_at, found: JSON.stringify(found) }),
  };
}
