// The store's tables for what is left on this Mac of a ticket's runs (cleanup.ts): `left_copies`, the runs'
// copies that hold something nowhere else, and `left_saved`, the work a closed ticket's tries saved that
// is nowhere else: each a question to the user until they answer it; and `cleanup_failures`, why the rest of a ticket's leftovers couldn't be deleted. See
// docs/architecture.md, "Cleaning up".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import type { Held } from "./unsaved.ts";

/** Made when missing as a store is opened, as `saved_work` is: an engine without them opens the store. */
export const CLEANUP_TABLES = `CREATE TABLE IF NOT EXISTS left_copies (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    what TEXT NOT NULL,
    print TEXT NOT NULL,
    choice TEXT CHECK (choice IN ('keep', 'delete')),
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS left_saved (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    what TEXT NOT NULL,
    print TEXT NOT NULL,
    choice TEXT CHECK (choice IN ('keep', 'delete')),
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS cleanup_failures (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** What the user wants done with something that is nowhere else. */
export type CopyChoice = "keep" | "delete";

/** What was asked, and the user's answer once there is one. */
export interface KeptWork extends Held {
  choice: CopyChoice | null;
}

/** A run's copy that stays. */
export interface KeptCopy extends KeptWork {
  attempt: number;
}

type RunKey = TicketKey & { attempt: number };

export interface CleanupStore {
  /**
   * Asks the user about a run's copy, which holds `held`. A question that stands is only brought up to
   * date. One they answered isn't asked again, unless they gave the copy up and it holds something else.
   */
  askAboutCopy(run: RunKey, held: Held): void;
  /** The ticket's copies that stay, by run. */
  keptCopies(ticket: TicketKey): KeptCopy[];
  allKeptCopies(): (TicketKey & KeptCopy)[];
  /** The user's answer to a copy that holds just what `print` names; false when that isn't what is asked. */
  answerCopy(run: RunKey, print: string, choice: CopyChoice): boolean;
  /** The copy is gone. */
  dropCopy(run: RunKey): void;
  /** The same of the work a ticket's tries saved. */
  askAboutSaved(ticket: TicketKey, held: Held): void;
  keptSaved(ticket: TicketKey): KeptWork | undefined;
  allKeptSaved(): TicketKey[];
  answerSaved(ticket: TicketKey, print: string, choice: CopyChoice): boolean;
  dropSaved(ticket: TicketKey): void;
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
  const asks = (table: string, keys: string) =>
    db.prepare(
      `INSERT INTO ${table} (${keys}, what, print) VALUES (:${keys.replaceAll(", ", ", :")}, :what, :print)
        ON CONFLICT DO UPDATE SET what = :what, print = :print, choice = NULL
        WHERE choice IS NULL OR (choice = 'delete' AND print != :print)`,
    );
  const answers = (table: string, which: string) =>
    db.prepare(
      `UPDATE ${table} SET choice = :choice WHERE ${which} AND print = :print AND choice IS NULL`,
    );
  const ask = asks("left_copies", "repo, number, attempt");
  const askSaved = asks("left_saved", "repo, number");
  const saved = db.prepare(`SELECT what, print, choice FROM left_saved WHERE ${ticket}`);
  const everySaved = db.prepare("SELECT repo, number FROM left_saved ORDER BY repo, number");
  const answerSaved = answers("left_saved", ticket);
  const dropSaved = db.prepare(`DELETE FROM left_saved WHERE ${ticket}`);
  const all = db.prepare(
    `SELECT attempt, what, print, choice FROM left_copies WHERE ${ticket} ORDER BY attempt`,
  );
  const every = db.prepare("SELECT * FROM left_copies ORDER BY repo, number, attempt");
  const failures = db.prepare("SELECT repo, number FROM cleanup_failures ORDER BY repo, number");
  const answer = answers("left_copies", one);
  const drop = db.prepare(`DELETE FROM left_copies WHERE ${one}`);
  const unsave = db.prepare(`DELETE FROM saved_work WHERE ${ticket}`);
  const failure = db.prepare(`SELECT why FROM cleanup_failures WHERE ${ticket}`);
  const fail = db.prepare(
    "INSERT OR REPLACE INTO cleanup_failures (repo, number, why) VALUES (:repo, :number, :why)",
  );
  const clear = db.prepare(`DELETE FROM cleanup_failures WHERE ${ticket}`);
  return {
    askAboutCopy: (run, { what, print }) => ask.run({ ...runKey(run), what, print }),
    keptCopies: (at) => all.all(key(at)) as unknown as KeptCopy[],
    allKeptCopies: () => every.all() as unknown as (TicketKey & KeptCopy)[],
    answerCopy: (run, print, choice) =>
      Number(answer.run({ ...runKey(run), print, choice }).changes) === 1,
    dropCopy: (run) => drop.run(runKey(run)),
    askAboutSaved: (at, { what, print }) => askSaved.run({ ...key(at), what, print }),
    keptSaved: (at) => saved.get(key(at)) as unknown as KeptWork | undefined,
    allKeptSaved: () => everySaved.all() as unknown as TicketKey[],
    answerSaved: (at, print, choice) =>
      Number(answerSaved.run({ ...key(at), print, choice }).changes) === 1,
    dropSaved: (at) => dropSaved.run(key(at)),
    dropSavedWork: (at) => unsave.run(key(at)),
    cleanupFailures: () => failures.all() as unknown as TicketKey[],
    cleanupFailure: (at) => (failure.get(key(at)) as { why: string } | undefined)?.why,
    setCleanupFailure(at, why) {
      if (why === null) clear.run(key(at));
      else fail.run({ ...key(at), why });
    },
  };
}
