// The store's `one_ways` table: the PRs whose change can't be undone, each with why it was first said
// to be so. A row is never changed or deleted, so nothing automatic takes it back (risk.ts).
import type { DatabaseSync } from "node:sqlite";

/** Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store. */
export const ONE_WAYS_TABLE = `CREATE TABLE IF NOT EXISTS one_ways (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, pr)
  ) STRICT`;

export interface OneWayStore {
  /** Why the PR's change can't be undone, in plain words; null when nothing has said so. */
  oneWay(repo: string, pr: number): string | null;
  /** Keeps why; the first reason stands. */
  setOneWay(repo: string, pr: number, why: string): void;
}

/** The store's methods for it, on its connection. */
export function oneWayStore(db: DatabaseSync): OneWayStore {
  const one = db.prepare("SELECT why FROM one_ways WHERE repo = :repo AND pr = :pr");
  const keep = db.prepare("INSERT OR IGNORE INTO one_ways VALUES (:repo, :pr, :why)");
  return {
    oneWay: (repo, pr) => (one.get({ repo, pr }) as { why: string } | undefined)?.why ?? null,
    setOneWay: (repo, pr, why) => keep.run({ repo, pr, why }),
  };
}
