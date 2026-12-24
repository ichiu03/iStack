// The store's table for questions of taste (taste.ts): one row per question a run that handed in its work
// left, with its own answer and the others, and what became of another one the user picked. See
// docs/architecture.md, "Questions of taste".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store. */
export const TASTE_TABLES = `CREATE TABLE IF NOT EXISTS tastes (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    place INTEGER NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    current INTEGER NOT NULL DEFAULT 0,
    picked INTEGER,
    went TEXT,
    PRIMARY KEY (repo, number, attempt, place),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT`;

type RunKey = TicketKey & { attempt: number };

/** A question of taste as a run hands it in: what it picked is the first of the options. */
export interface Asked {
  question: string;
  options: string[];
}

/** One it left, and what became of the user's pick (TasteView). */
export interface Taste extends Asked {
  attempt: number;
  place: number;
  current: number;
  picked: number | null;
  went: "queued" | "missed" | "drafted" | null;
}

export interface TasteStore {
  /** Keeps the questions a run left. */
  keepTastes(run: RunKey, asked: readonly Asked[]): void;
  /** Every question the ticket's runs left, first to last. */
  tastes(repo: string, number: number): Taste[];
  /** Notes the answer the user picked to one, and what becomes of it. */
  pickTaste(key: TicketKey, one: Taste, picked: number, went: "queued" | "drafted"): void;
  /** Ends the ticket's picks that are queued: `built`, so they are the answers now, or not. */
  endTastes(key: TicketKey, built: boolean): void;
  /** Takes back its picks that are queued, as if nothing had been picked. */
  dropTastes(key: TicketKey): void;
}

/** The store's methods for them, on its connection. */
export function tasteStore(db: DatabaseSync): TasteStore {
  const ticket = "repo = :repo AND number = :number";
  const queued = `${ticket} AND went = 'queued'`;
  const add = db.prepare(
    `INSERT OR IGNORE INTO tastes (repo, number, attempt, place, question, options)
      VALUES (:repo, :number, :attempt, :place, :question, :options)`,
  );
  const all = db.prepare(
    `SELECT attempt, place, question, options, current, picked, went FROM tastes WHERE ${ticket}
      ORDER BY attempt, place`,
  );
  const pick = db.prepare(
    `UPDATE tastes SET picked = :picked, went = :went
      WHERE ${ticket} AND attempt = :attempt AND place = :place`,
  );
  const built = db.prepare(
    `UPDATE tastes SET current = picked, picked = NULL, went = NULL WHERE ${queued}`,
  );
  const missed = db.prepare(`UPDATE tastes SET went = 'missed' WHERE ${queued}`);
  const drop = db.prepare(`UPDATE tastes SET picked = NULL, went = NULL WHERE ${queued}`);
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  return {
    keepTastes({ attempt, ...key }, asked) {
      for (const [place, { question, options }] of asked.entries()) {
        add.run({ ...only(key), attempt, place, question, options: JSON.stringify(options) });
      }
    },
    tastes: (repo, number) =>
      all.all({ repo, number }).map((row) => {
        const { options, ...rest } = row as unknown as Taste & { options: string };
        return { ...rest, options: JSON.parse(options) as string[] };
      }),
    pickTaste: (key, { attempt, place }, picked, went) =>
      pick.run({ ...only(key), attempt, place, picked, went }),
    endTastes: (key, done) => (done ? built : missed).run(only(key)),
    dropTastes: (key) => drop.run(only(key)),
  };
}
