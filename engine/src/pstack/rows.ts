// The store's `pstack_updates` table: one row for each newer pstack iStack looked at (newest.ts), and what
// became of it. The last one taken is what runs work by.
import type { DatabaseSync } from "node:sqlite";
import type { BeginDay } from "../conductor/day-spend.ts";

/** Made when missing as a store is opened, as `planted_checks` is: an engine without it opens the store. */
export const PSTACK_TABLE = `CREATE TABLE IF NOT EXISTS pstack_updates (
    id INTEGER PRIMARY KEY,
    tree TEXT NOT NULL,
    commit_id TEXT NOT NULL,
    version TEXT NOT NULL,
    manifest TEXT NOT NULL,
    shipped TEXT NOT NULL,
    usd REAL NOT NULL,
    charge REAL NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    pid INTEGER,
    pid_started TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT,
    changed TEXT NOT NULL DEFAULT '',
    why TEXT NOT NULL DEFAULT '[]'
  ) STRICT`;

/**
 * `taken`: runs work by it. `waiting`: something in it is odd, so the user says. `broken`: runs couldn't work by it,
 * and the user hasn't read that yet. `left`: the user left it, went back from it, or has read that it is broken.
 * `unknown`: its check never ended, so it is looked at again.
 */
export type UpdateOutcome = "taken" | "waiting" | "broken" | "left" | "unknown";

export interface NewUpdate {
  /** git's id of the whole build, which names its folder too. */
  tree: string;
  commit_id: string;
  version: string;
  /** A hash of its list of files, by which its folder is told to be whole. */
  manifest: string;
  /** The commit of the copy iStack shipped then: after an update of iStack a row no longer counts. */
  shipped: string;
  owner_pid: number;
  owner_started: string;
  started_at: string;
}

export interface UpdateEnd {
  outcome: UpdateOutcome;
  changed?: string;
  /** What is odd or wrong in it, each in a sentence. */
  why?: string[];
  /** What the check cost; null when it ran and never said: then what it had cost so far stands. */
  usd: number | null;
  ended_at: string;
}

export interface Update extends NewUpdate {
  id: number;
  pid: number | null;
  pid_started: string | null;
  ended_at: string | null;
  outcome: UpdateOutcome | null;
  changed: string;
  why: string[];
}

export interface UpdateStore {
  /** Records one as being looked at, with what that has cost so far; answers its id. */
  startUpdate(update: NewUpdate, usd: number): number;
  /** Keeps what the check of one has cost so far, at `at`. */
  setUpdateSpent(id: number, usd: number, at: Date): void;
  setUpdatePid(id: number, pid: number, started: string): void;
  /** Ends one that is still open; false when it isn't. */
  endUpdate(id: number, end: UpdateEnd): boolean;
  /** Those with this shipped copy, the newest first. */
  updates(shipped: string): Update[];
  /** Those that haven't ended. */
  openUpdates(): Update[];
  /** The last one taken without the user's word after `since` (null: from the first) up to `until`. */
  tookUpdate(since: string | null, until: string): Update | undefined;
  /** The user's word on one that waits for it, or that they want no longer; false when none of that id is so. */
  answerUpdate(id: number, outcome: "taken" | "left"): boolean;
}

/** The store's methods for them, on its connection. */
export function updateStore(db: DatabaseSync, beginDay: BeginDay): UpdateStore {
  const start = db.prepare(
    `INSERT INTO pstack_updates (tree, commit_id, version, manifest, shipped, usd, charge, owner_pid,
      owner_started, started_at) VALUES (:tree, :commit_id, :version, :manifest, :shipped, :usd, 0,
      :owner_pid, :owner_started, :started_at)`,
  );
  const ran = db.prepare("UPDATE pstack_updates SET pid = :pid, pid_started = :at WHERE id = :id");
  const end = db.prepare(
    `UPDATE pstack_updates SET outcome = :outcome, changed = :changed, why = :why,
      ended_at = :ended_at, usd = coalesce(:usd, usd) WHERE id = :id AND ended_at IS NULL`,
  );
  const spent = db.prepare(
    "UPDATE pstack_updates SET usd = :usd WHERE id = :id AND ended_at IS NULL",
  );
  const all = db.prepare("SELECT * FROM pstack_updates WHERE shipped = :shipped ORDER BY id DESC");
  const open = db.prepare("SELECT * FROM pstack_updates WHERE ended_at IS NULL ORDER BY id");
  const took = db.prepare(
    `SELECT * FROM pstack_updates WHERE outcome = 'taken' AND why = '[]' AND ended_at > :since
      AND ended_at <= :until ORDER BY id DESC LIMIT 1`,
  );
  const answer = db.prepare(
    `UPDATE pstack_updates SET outcome = :outcome WHERE id = :id
      AND (outcome = 'waiting' OR (outcome IN ('broken', 'taken') AND :outcome = 'left'))`,
  );
  const read = (row: unknown): Update => {
    const { why, ...rest } = row as Omit<Update, "why"> & { why: string };
    return { ...rest, why: JSON.parse(why) };
  };
  return {
    startUpdate: (update, usd) => Number(start.run({ ...update, usd }).lastInsertRowid),
    setUpdateSpent(id, usd, at) {
      beginDay(at);
      spent.run({ id, usd });
    },
    setUpdatePid: (id, pid, at) => ran.run({ id, pid, at }),
    endUpdate(id, { changed = "", why = [], ...how }) {
      beginDay(new Date(how.ended_at));
      return Number(end.run({ id, ...how, changed, why: JSON.stringify(why) }).changes) === 1;
    },
    updates: (shipped) => all.all({ shipped }).map(read),
    openUpdates: () => open.all().map(read),
    tookUpdate: (since, until) => {
      const row = took.get({ since: since ?? "", until });
      return row && read(row);
    },
    answerUpdate: (id, outcome) => Number(answer.run({ id, outcome }).changes) === 1,
  };
}
