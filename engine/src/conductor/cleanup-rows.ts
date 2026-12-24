// The store's tables for what is left on this Mac of a ticket's runs (cleanup.ts): `left_copies`, the runs'
// copies that hold something nowhere else, each a question to the user until they answer it, and
// `cleanup_failures`, why the rest of a ticket's leftovers couldn't be deleted. See
// docs/architecture.md, "Cleaning up".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `saved_work` is: an engine without them opens the store. */
export const CLEANUP_TABLES = `CREATE TABLE IF NOT EXISTS left_copies (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    what TEXT NOT NULL,
    choice TEXT CHECK (choice IN ('keep', 'delete')),
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS cleanup_failures (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** What the user wants done with a copy that holds something nowhere else. */
export type CopyChoice = "keep" | "delete";

/** A run's copy that stays: what it holds, in words, and the user's answer once there is one. */
export interface KeptCopy {
  attempt: number;
  what: string;
  choice: CopyChoice | null;
}

type RunKey = TicketKey & { attempt: number };

export interface CleanupStore {
  /**
   * Asks the user about a run's copy, which holds `what`. A question that stands is only brought up to
   * date. One they answered isn't asked again, unless they gave the copy up and it holds something else.
   */
  askAboutCopy(run: RunKey, what: string): void;
  /** The ticket's copies that stay, by run. */
  keptCopies(ticket: TicketKey): KeptCopy[];
  allKeptCopies(): (TicketKey & KeptCopy)[];
  /** The user's answer; false when that isn't what stands to be answered. */
  answerCopy(run: RunKey, what: string, choice: CopyChoice): boolean;
  /** The copy is gone. */
  dropCopy(run: RunKey): void;
  /** Its ticket's saved work is about to go from the mirror: no later run is given it. */
  dropSavedWork(ticket: TicketKey): void;
  /** Why not all of a ticket's leftovers could be deleted. */
  cleanupFailure(ticket: TicketKey): string | undefined;
  setCleanupFailure(ticket: TicketKey, why: string | null): void;
  /** The tickets with one. */
  cleanupFailures(): TicketKey[];
}

export function cleanupStore(db: DatabaseSync): CleanupStore {
  const key = ({ repo, number }: TicketKey) => ({ repo, number });
  const runKey = (run: RunKey) => ({ ...key(run), attempt: run.attempt });
  const ticket = "repo = :repo AND number = :number";
  const one = `${ticket} AND attempt = :attempt`;
  const ask = db.prepare(
    `INSERT INTO left_copies (repo, number, attempt, what) VALUES (:repo, :number, :attempt, :what)
      ON CONFLICT DO UPDATE SET what = :what, choice = NULL
      WHERE choice IS NULL OR (choice = 'delete' AND what != :what)`,
  );
  const all = db.prepare(
    `SELECT attempt, what, choice FROM left_copies WHERE ${ticket} ORDER BY attempt`,
  );
  const every = db.prepare("SELECT * FROM left_copies ORDER BY repo, number, attempt");
  const failures = db.prepare("SELECT repo, number FROM cleanup_failures ORDER BY repo, number");
  const answer = db.prepare(
    `UPDATE left_copies SET choice = :choice WHERE ${one} AND what = :what AND choice IS NULL`,
  );
  const drop = db.prepare(`DELETE FROM left_copies WHERE ${one}`);
  const unsave = db.prepare(`DELETE FROM saved_work WHERE ${ticket}`);
  const failure = db.prepare(`SELECT why FROM cleanup_failures WHERE ${ticket}`);
  const fail = db.prepare(
    "INSERT OR REPLACE INTO cleanup_failures (repo, number, why) VALUES (:repo, :number, :why)",
  );
  const clear = db.prepare(`DELETE FROM cleanup_failures WHERE ${ticket}`);
  return {
    askAboutCopy: (run, what) => ask.run({ ...runKey(run), what }),
    keptCopies: (at) => all.all(key(at)) as unknown as KeptCopy[],
    allKeptCopies: () => every.all() as unknown as (TicketKey & KeptCopy)[],
    answerCopy: (run, what, choice) =>
      Number(answer.run({ ...runKey(run), what, choice }).changes) === 1,
    dropCopy: (run) => drop.run(runKey(run)),
    dropSavedWork: (at) => unsave.run(key(at)),
    cleanupFailures: () => failures.all() as unknown as TicketKey[],
    cleanupFailure: (at) => (failure.get(key(at)) as { why: string } | undefined)?.why,
    setCleanupFailure(at, why) {
      if (why === null) clear.run(key(at));
      else fail.run({ ...key(at), why });
    },
  };
}
