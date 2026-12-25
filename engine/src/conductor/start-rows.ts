// The store's `starts` table: one row per approval that asked to start its work, from that approval
// until its run is claimed or the ticket leaves `approved` some other way (store.ts's setState drops
// it on every move). No row, no start: a later approval gets a row, and an `id`, of its own. What
// starts them is starts.ts. See docs/architecture.md, "Starts".
import type { DatabaseSync } from "node:sqlite";
import type { StartView, TicketKey } from "../api.ts";

/** In migration 7. */
export const STARTS_TABLE = `CREATE TABLE starts (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    id TEXT NOT NULL,
    due_at TEXT NOT NULL,
    wait TEXT,
    why TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** What holds up a start whose undo time has passed, and why, in plain words. */
export interface StartWait {
  wait: Extract<
    StartView["state"],
    "slot" | "daily_limit" | "paused" | "retrying" | "ticket" | "piece" | "question"
  >;
  why: string;
}

export interface QueuedStart extends TicketKey {
  /** This approval's own: a run is claimed for it, never for one after it. */
  id: string;
  /** When its undo time ends (ISO). */
  due_at: string;
  wait: StartWait["wait"] | null;
  why: string | null;
}

export interface StartStore {
  /** Queues the start of a ticket just approved. */
  queueStart(start: Pick<QueuedStart, "repo" | "number" | "id" | "due_at">): void;
  /** The ticket's queued start, if it has one. */
  start(repo: string, number: number): QueuedStart | undefined;
  /**
   * The repo's starts whose undo time has passed at `now`: those whose last run was paused, then first come
   * first. Paused work goes on before any that hasn't begun, however long that has waited.
   */
  dueStarts(repo: string, now: Date): QueuedStart[];
  /** Notes what holds a start up; does nothing once that start is gone. */
  setStartWait(id: string, wait: StartWait): void;
  dropStart(key: TicketKey): void;
}

/** The store's start methods, on its connection. */
export function startStore(db: DatabaseSync): StartStore {
  const key = "WHERE repo = :repo AND number = :number";
  const put = db.prepare(
    "INSERT INTO starts (repo, number, id, due_at) VALUES (:repo, :number, :id, :due_at)",
  );
  const one = db.prepare(`SELECT * FROM starts ${key}`);
  const last = `SELECT outcome FROM attempts AS run WHERE run.repo = starts.repo AND run.number = starts.number
    ORDER BY run.attempt DESC LIMIT 1`;
  const due = db.prepare(
    `SELECT * FROM starts WHERE repo = :repo AND due_at <= :now
      ORDER BY (${last}) IS 'paused' DESC, due_at, rowid`,
  );
  const wait = db.prepare("UPDATE starts SET wait = :wait, why = :why WHERE id = :id");
  const drop = db.prepare(`DELETE FROM starts ${key}`);
  return {
    queueStart: ({ repo, number, id, due_at }) => put.run({ repo, number, id, due_at }),
    start: (repo, number) => one.get({ repo, number }) as QueuedStart | undefined,
    dueStarts: (repo, now) => due.all({ repo, now: now.toISOString() }) as unknown as QueuedStart[],
    setStartWait: (id, how) => wait.run({ id, wait: how.wait, why: how.why }),
    dropStart: ({ repo, number }) => drop.run({ repo, number }),
  };
}
