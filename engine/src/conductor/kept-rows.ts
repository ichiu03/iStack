// The store's tables for what a run leaves besides its PR: `saved_work`, where the work of a run that
// handed in no PR is kept (saveWork, isolation.ts), and `spotted`, the other problems a run listed, for
// the user as draft tickets. See docs/architecture.md, "Runs".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import type { Draft } from "./handed-in.ts";
import type { Saved } from "./worker.ts";

/**
 * Made when missing as a store is opened, like the names (name-rows.ts), not a numbered migration: they
 * only add, so an engine without them still opens the store.
 */
export const KEPT_TABLES = `CREATE TABLE IF NOT EXISTS saved_work (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    saved TEXT,
    lost TEXT,
    further INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS spotted (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (repo, number, attempt, n),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT`;

type RunKey = TicketKey & { attempt: number };

/** A problem a run spotted: `number` and `attempt` say which run, `n` its place in the list. */
export type Spotted = RunKey & Draft & { n: number };

export interface KeptStore {
  /** Notes what became of a run's work. */
  keepSaved(run: RunKey, saved: Saved): void;
  /** What became of a run's work; undefined when it had none, or handed it in. */
  savedBy(run: RunKey): Saved | undefined;
  /** The last run of the ticket that saved work of its own, unless a later one handed in its PR. */
  lastSaved(repo: string, number: number): number | undefined;
  keepSpotted(run: RunKey, drafts: readonly Draft[]): void;
  /** Every problem the repo's runs spotted, by ticket and run, in the order each listed them. */
  spotted(repo: string): Spotted[];
}

/** The store's methods for them, on its connection. */
export function keptStore(db: DatabaseSync): KeptStore {
  const key = ({ repo, number, attempt }: RunKey) => ({ repo, number, attempt });
  const ticket = "repo = :repo AND number = :number";
  const keep = db.prepare(
    `INSERT OR REPLACE INTO saved_work (repo, number, attempt, saved, lost, further)
      VALUES (:repo, :number, :attempt, :saved, :lost, :further)`,
  );
  const one = db.prepare(
    `SELECT saved, lost, further FROM saved_work WHERE ${ticket} AND attempt = :attempt`,
  );
  const last = db.prepare(
    `SELECT attempt FROM saved_work WHERE ${ticket} AND further = 1 AND attempt >
      (SELECT coalesce(max(attempt), 0) FROM attempts WHERE ${ticket} AND outcome = 'pr')
      ORDER BY attempt DESC LIMIT 1`,
  );
  const spot = db.prepare(
    `INSERT OR REPLACE INTO spotted (repo, number, attempt, n, title, body)
      VALUES (:repo, :number, :attempt, :n, :title, :body)`,
  );
  const all = db.prepare("SELECT * FROM spotted WHERE repo = :repo ORDER BY number, attempt, n");
  return {
    keepSaved: (run, { saved, lost, further }) =>
      keep.run({ ...key(run), saved, lost, further: further ? 1 : 0 }),
    savedBy(run) {
      const row = one.get(key(run)) as (Omit<Saved, "further"> & { further: number }) | undefined;
      return row && { ...row, further: row.further === 1 };
    },
    lastSaved: (repo, number) =>
      (last.get({ repo, number }) as { attempt: number } | undefined)?.attempt,
    keepSpotted(run, drafts) {
      for (const [i, { title, body }] of drafts.entries()) {
        spot.run({ ...key(run), n: i + 1, title, body });
      }
    },
    spotted: (repo) => all.all({ repo }) as unknown as Spotted[],
  };
}
