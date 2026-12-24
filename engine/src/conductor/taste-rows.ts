// The store's table for questions of taste (taste.ts): one row per question a run that handed in its work
// left, with its own answer and the others, and what became of another one the user picked. See
// docs/architecture.md, "Questions of taste".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/**
 * `missed` is the answer the user picked that couldn't be made, and `why`; `taste_runs` has the runs that
 * were for picks, and `others_heads` the tickets whose pull request ends in commits iStack didn't make.
 * Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store.
 */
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
    missed INTEGER,
    why TEXT,
    PRIMARY KEY (repo, number, attempt, place),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS taste_runs (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS others_heads (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) STRICT`;

/**
 * A run of the ticket's since it was last changed to an answer the user picked, that change included: the work
 * had passed by then, so what it took before says nothing of the change. For a query on rows with an `attempt`.
 */
export const SINCE_PICK = `attempt >= (SELECT coalesce(max(made.attempt), 0) FROM taste_runs AS made
  JOIN attempts AS ran USING (repo, number, attempt)
  WHERE made.repo = :repo AND made.number = :number AND (ran.outcome = 'pr' OR EXISTS (
    SELECT 1 FROM own_commits AS own WHERE own.repo = made.repo AND own.number = made.number
      AND own.attempt = made.attempt)))`;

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
  why: string | null;
}

export interface TasteStore {
  /** Keeps the questions a run left. */
  keepTastes(run: RunKey, asked: readonly Asked[]): void;
  /** Every question the ticket's runs left, first to last. */
  tastes(repo: string, number: number): Taste[];
  /** Notes the answer the user picked to one, and what becomes of it. */
  pickTaste(key: TicketKey, one: Taste, picked: number, went: "queued" | "drafted"): void;
  /** The ticket's queued picks are the answers now. */
  madeTastes(key: TicketKey): void;
  /** They couldn't be made, and why, if that is for the user to read. */
  missTastes(key: TicketKey, why: string | null): void;
  /** Takes them back: one that is another go at a pick that couldn't be made leaves that as it was. */
  undoTastes(key: TicketKey): void;
  /** Has every pick on the ticket's pull request `pr` stand as its answer, made or not: that work is done again. */
  keepPicks(key: TicketKey & { pr: number }): void;
  /** Lets go of every pick that isn't made, as if nothing had been picked. */
  dropTastes(key: TicketKey): void;
  /** Notes a run as one that makes the user's picks. */
  noteTasteRun(run: RunKey): void;
  /** Never one that plans. */
  isTasteRun(run: RunKey): boolean;
  /** Notes whether the newest commit of the ticket's pull request is one iStack didn't put there. */
  setOthers(key: TicketKey, others: boolean): void;
  hasOthers(key: TicketKey): boolean;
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
    `SELECT attempt, place, question, options, current, picked, went, why FROM tastes WHERE ${ticket}
      ORDER BY attempt, place`,
  );
  const pick = db.prepare(
    `UPDATE tastes SET picked = :picked, went = :went
      WHERE ${ticket} AND attempt = :attempt AND place = :place`,
  );
  const none = "picked = NULL, went = NULL, missed = NULL, why = NULL";
  const made = db.prepare(`UPDATE tastes SET current = picked, ${none} WHERE ${queued}`);
  const stand = db.prepare(
    `UPDATE tastes SET current = picked, ${none} WHERE ${ticket} AND picked IS NOT NULL AND attempt IN
      (SELECT attempt FROM attempts WHERE ${ticket} AND pr = :pr)`,
  );
  const miss = db.prepare(
    `UPDATE tastes SET went = 'missed', missed = picked, why = :why WHERE ${queued}`,
  );
  const undo = db.prepare(
    `UPDATE tastes SET picked = missed, went = iif(missed IS NULL, NULL, 'missed') WHERE ${queued}`,
  );
  const drop = db.prepare(
    `UPDATE tastes SET ${none} WHERE ${ticket} AND went IN ('queued', 'missed')`,
  );
  const note = db.prepare("INSERT OR IGNORE INTO taste_runs VALUES (:repo, :number, :attempt)");
  const run = `${ticket} AND attempt = :attempt`;
  const noted = db.prepare(
    `SELECT 1 FROM taste_runs WHERE ${run} AND NOT EXISTS (SELECT 1 FROM plans WHERE ${run})`,
  );
  const theirs = db.prepare("INSERT OR IGNORE INTO others_heads VALUES (:repo, :number)");
  const ours = db.prepare(`DELETE FROM others_heads WHERE ${ticket}`);
  const others = db.prepare(`SELECT 1 FROM others_heads WHERE ${ticket}`);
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
    madeTastes: (key) => made.run(only(key)),
    missTastes: (key, why) => miss.run({ ...only(key), why }),
    undoTastes: (key) => undo.run(only(key)),
    keepPicks: ({ pr, ...key }) => stand.run({ ...only(key), pr }),
    dropTastes: (key) => drop.run(only(key)),
    noteTasteRun: ({ attempt, ...key }) => note.run({ ...only(key), attempt }),
    isTasteRun: ({ attempt, ...key }) => noted.get({ ...only(key), attempt }) !== undefined,
    setOthers: (key, is) => (is ? theirs : ours).run(only(key)),
    hasOthers: (key) => others.get(only(key)) !== undefined,
  };
}
