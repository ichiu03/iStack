// The store's `main_watches` table: one row per merge the engine made, with what became of the default
// branch after it, and of its undo. Everything the engine does on GitHub about one is written here
// first, so a restart or a second engine goes on with it and never does it twice. What reads and writes
// it is undo.ts. See docs/architecture.md, "When main breaks".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import { SINCE_PICK } from "./taste-rows.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store. */
export const UNDO_TABLES = `CREATE TABLE IF NOT EXISTS main_watches (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    number INTEGER NOT NULL,
    state TEXT NOT NULL,
    red INTEGER NOT NULL,
    counted INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    next_at TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    merge_commit TEXT,
    why TEXT,
    stuck TEXT,
    broke TEXT,
    undo_head TEXT,
    undo_pr INTEGER,
    claimed_at TEXT,
    PRIMARY KEY (repo, pr),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

export interface WatchRow extends TicketKey {
  pr: number;
  /**
   * `watching`: the checks on its merge aren't known yet. `unsure`: they never will be. `fine`: they
   * passed. `broke`: they failed, and passed on the commit before, so it is to be undone. `red`: they
   * failed, and nobody knows that it was this merge, or it was repaired with the merge still in.
   * `undone`: the merge is out again, and its ticket hasn't gone back yet. `returned`: that is done too.
   */
  state: "watching" | "unsure" | "fine" | "broke" | "red" | "undone" | "returned";
  /** The default branch hasn't passed its checks since this merge failed them: nothing else merges. */
  red: boolean;
  /** It counts as one of its ticket's failed tries: until the user requeues that, or picks another answer. */
  counted: boolean;
  /** When GitHub was seen to have merged it (ISO). */
  started_at: string;
  /** When to look at it again (ISO). */
  next_at: string;
  /** When GitHub last answered a look at it (ISO); at first, when it was merged. */
  seen_at: string;
  /** The commit GitHub made of the merge, once known. */
  merge_commit: string | null;
  /** What it waits for, in plain words. */
  why: string | null;
  /** While `red`: why the default branch's newest commit can't pass by itself, and what ends that. */
  stuck: string | null;
  /** The checks that failed, and what they printed, for its ticket's agent. */
  broke: string | null;
  /** The commit the engine made, or is about to push, as the head of its undo. */
  undo_head: string | null;
  undo_pr: number | null;
  /** When GitHub was last asked to merge the undo. */
  claimed_at: string | null;
}

export interface UndoStore {
  /** Starts watching the default branch after a merge, unless that merge is watched already. */
  watchMerge(merge: TicketKey & { pr: number }, now: Date): void;
  mainWatch(repo: string, pr: number): WatchRow | undefined;
  /** The repo's merges, the newest first. */
  mainWatches(repo: string): WatchRow[];
  /** Writes a merge's row, over the one it has. Callers decide in a transaction. */
  putWatch(row: WatchRow): void;
  /** Whether what became of a merge of the ticket's is still open, so that it may come back. */
  mayComeBack(key: TicketKey): boolean;
  /** The ticket's merges that were undone, oldest first. */
  undoneMerges(key: TicketKey): WatchRow[];
  /** Those that count as failed tries (since the user's last pick was made, SINCE_PICK), each with the run whose PR it was. */
  brokeMain(key: TicketKey): { attempt: number; pr: number }[];
  /** Stops counting them as failed tries. */
  forgetUndone(key: TicketKey): void;
}

const FLAGS = ["red", "counted"] as const;
type Stored = Omit<WatchRow, (typeof FLAGS)[number]> & { red: number; counted: number };

const asWatch = (row: unknown): WatchRow => {
  const stored = row as Stored;
  return { ...stored, red: stored.red === 1, counted: stored.counted === 1 };
};

/** The store's methods for it, on its connection. */
export function undoStore(db: DatabaseSync): UndoStore {
  const key = "WHERE repo = :repo AND pr = :pr";
  const ticket = "WHERE repo = :repo AND number = :number";
  const add = db.prepare(
    `INSERT OR IGNORE INTO main_watches (repo, pr, number, state, red, counted, started_at, next_at, seen_at)
      VALUES (:repo, :pr, :number, 'watching', 0, 1, :now, :now, :now)`,
  );
  const one = db.prepare(`SELECT * FROM main_watches ${key}`);
  const all = db.prepare(
    "SELECT * FROM main_watches WHERE repo = :repo ORDER BY started_at DESC, pr DESC",
  );
  const put = db.prepare(
    `UPDATE main_watches SET state = :state, red = :red, counted = :counted, next_at = :next_at,
      seen_at = :seen_at, stuck = :stuck,
      merge_commit = :merge_commit, why = :why, broke = :broke, undo_head = :undo_head,
      undo_pr = :undo_pr, claimed_at = :claimed_at ${key}`,
  );
  const open = db.prepare(
    `SELECT 1 FROM merges ${ticket} AND state = 'merging' UNION ALL
      SELECT 1 FROM main_watches ${ticket} AND state IN ('watching', 'broke', 'undone')`,
  );
  const undone = db.prepare(
    `SELECT * FROM main_watches ${ticket} AND state IN ('undone', 'returned') ORDER BY started_at, pr`,
  );
  const broke = db.prepare(
    `SELECT * FROM (SELECT pr, (SELECT coalesce(max(attempt), 0) FROM attempts AS a
        WHERE a.repo = w.repo AND a.number = w.number AND a.pr = w.pr) AS attempt
      FROM main_watches AS w ${ticket} AND state IN ('undone', 'returned') AND counted = 1)
      WHERE ${SINCE_PICK}`,
  );
  const forget = db.prepare(`UPDATE main_watches SET counted = 0 ${ticket}`);
  return {
    watchMerge: ({ repo, pr, number }, now) =>
      add.run({ repo, pr, number, now: now.toISOString() }),
    mainWatch(repo, pr) {
      const row = one.get({ repo, pr });
      return row && asWatch(row);
    },
    mainWatches: (repo) => all.all({ repo }).map(asWatch),
    putWatch({ number, started_at, red, counted, ...row }) {
      put.run({ ...row, red: Number(red), counted: Number(counted) });
    },
    mayComeBack: ({ repo, number }) => open.get({ repo, number }) !== undefined,
    undoneMerges: ({ repo, number }) => undone.all({ repo, number }).map(asWatch),
    brokeMain: ({ repo, number }) =>
      broke.all({ repo, number }).map((row) => row as unknown as { attempt: number; pr: number }),
    forgetUndone: ({ repo, number }) => forget.run({ repo, number }),
  };
}
