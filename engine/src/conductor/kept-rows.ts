// The store's tables for what a run leaves besides its PR: `saved_work`, where the work of a run that
// handed in no PR is kept (saveWork, isolation.ts), `save_points`, where the next run goes on from it,
// what it leaves out and whether its clone is kept for another go, and `spotted`, the other problems a run listed, for
// the user as draft tickets. See docs/architecture.md, "Runs".
import type { DatabaseSync } from "node:sqlite";
import type { Attempt, TicketKey } from "../api.ts";
import type { Owner } from "./dispatch.ts";
import type { Draft } from "./handed-in.ts";
import type { LeftOut } from "./left-out.ts";
import type { Saved, SavePoint } from "./worker.ts";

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
  CREATE TABLE IF NOT EXISTS save_points (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    point TEXT,
    left_out TEXT NOT NULL,
    went_on INTEGER NOT NULL,
    kept INTEGER NOT NULL,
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
interface PointRow {
  point: string | null;
  left_out: string;
  went_on: number;
  kept: number;
}

/** A problem a run spotted: `number` and `attempt` say which run, `n` its place in the list. */
export type Spotted = RunKey & Draft & { n: number };

export interface KeptStore {
  /** Notes what became of a run's work. */
  keepSaved(run: RunKey, saved: Saved): void;
  /** What became of a run's work; undefined when it had none, or handed it in. */
  savedBy(run: RunKey): Saved | undefined;
  /** The runs that are over whose clone is kept, as their work couldn't be saved from it yet. */
  keptClones(): Attempt[];
  /** Makes one of them this engine's; false when another took it first. */
  takeKept(run: Attempt, owner: Owner): boolean;
  /** The last run of the ticket that saved work of its own, unless a later one handed in its PR. */
  lastSaved(repo: string, number: number): number | undefined;
  /**
   * The run whose work the ticket's next one goes on from: as lastSaved, but also one that went on from
   * such work and left it as good as it was, or took it back.
   */
  goesOnFrom(repo: string, number: number): number | undefined;
  /** Forgets what is saved of a run, or of all of a ticket's. */
  dropSaved(of: TicketKey & { attempt?: number }): void;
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
  const sinceIts = `attempt >
      (SELECT coalesce(max(attempt), 0) FROM attempts WHERE ${ticket} AND outcome = 'pr')
      ORDER BY attempt DESC LIMIT 1`;
  const last = db.prepare(
    `SELECT attempt FROM saved_work WHERE ${ticket} AND further = 1 AND ${sinceIts}`,
  );
  const goesOn = db.prepare(
    `SELECT attempt FROM saved_work LEFT JOIN save_points USING (repo, number, attempt)
      WHERE ${ticket} AND (further = 1 OR went_on = 1) AND ${sinceIts}`,
  );
  const keepPoint = db.prepare(
    `INSERT OR REPLACE INTO save_points (repo, number, attempt, point, left_out, went_on, kept)
      VALUES (:repo, :number, :attempt, :point, :left_out, :went_on, :kept)`,
  );
  const point = db.prepare(
    `SELECT point, left_out, went_on, kept FROM save_points WHERE ${ticket} AND attempt = :attempt`,
  );
  const takeKept = db.prepare(
    `UPDATE attempts SET owner_pid = :pid, owner_started = :started
      WHERE ${ticket} AND attempt = :attempt AND owner_pid = :was_pid AND owner_started = :was_started`,
  );
  const clones = db.prepare(
    `SELECT attempts.* FROM attempts JOIN save_points USING (repo, number, attempt)
      WHERE kept = 1 AND ended_at IS NOT NULL ORDER BY attempt`,
  );
  const drops = ["saved_work", "save_points"].map((table) =>
    db.prepare(`DELETE FROM ${table} WHERE ${ticket} AND attempt = coalesce(:attempt, attempt)`),
  );
  const spot = db.prepare(
    `INSERT OR REPLACE INTO spotted (repo, number, attempt, n, title, body)
      VALUES (:repo, :number, :attempt, :n, :title, :body)`,
  );
  const all = db.prepare("SELECT * FROM spotted WHERE repo = :repo ORDER BY number, attempt, n");
  return {
    keepSaved(run, { saved, lost, further, left = [], point: at, wentOn, kept }) {
      const more = {
        ...{ left_out: JSON.stringify(left), went_on: wentOn ? 1 : 0, kept: kept ? 1 : 0 },
      };
      // First: a row of saved_work alone is one whose work is only given as a tag.
      keepPoint.run({ ...key(run), point: at ? JSON.stringify(at) : null, ...more });
      keep.run({ ...key(run), saved, lost, further: further ? 1 : 0 });
    },
    savedBy(run) {
      const row = one.get(key(run)) as (Omit<Saved, "further"> & { further: number }) | undefined;
      if (!row) return undefined;
      const more = point.get(key(run)) as PointRow | undefined;
      const left = JSON.parse(more?.left_out ?? "[]") as LeftOut[];
      return {
        ...{ ...row, further: row.further === 1 },
        ...(left.length && { left }),
        ...(more?.point && { point: JSON.parse(more.point) as SavePoint }),
        ...(more?.went_on && { wentOn: true }),
        ...(more?.kept && { kept: true }),
      };
    },
    takeKept(run, { pid, started }) {
      const was = { was_pid: run.owner_pid, was_started: run.owner_started };
      return takeKept.run({ ...key(run), ...was, pid, started }).changes === 1;
    },
    keptClones: () => clones.all() as unknown as Attempt[],
    lastSaved: (repo, number) =>
      (last.get({ repo, number }) as { attempt: number } | undefined)?.attempt,
    goesOnFrom: (repo, number) =>
      (goesOn.get({ repo, number }) as { attempt: number } | undefined)?.attempt,
    dropSaved({ repo, number, attempt = null }: TicketKey & { attempt?: number | null }) {
      for (const drop of drops) drop.run({ repo, number, attempt });
    },
    keepSpotted(run, drafts) {
      for (const [i, { title, body }] of drafts.entries()) {
        spot.run({ ...key(run), n: i + 1, title, body });
      }
    },
    spotted: (repo) => all.all({ repo }) as unknown as Spotted[],
  };
}
