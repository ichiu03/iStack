// The store's table for questions about the product (questions.ts): one row per question an agent put to the
// user, with its own answer first, and what they said. See docs/architecture.md, "Product questions".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import type { AttemptKey } from "./store.ts";

/**
 * `body` is the ticket's text, as a hash, that the question was asked of. `by` is who answered: the user, or
 * the agent, whose own answer (the first option) then stands. `told` is the first run that started knowing the
 * answer, `heard` the one that was told it while it worked, at `heard_at` by the clock of its files, and `rested`
 * the last that ended with nothing left to do but what waits for it. `passed` is one whose agent handed in the
 * whole without the user's answer. Made when missing as a store is opened.
 */
export const QUESTIONS_TABLE = `CREATE TABLE IF NOT EXISTS questions (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    place INTEGER NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    why TEXT NOT NULL,
    waits TEXT NOT NULL,
    body TEXT NOT NULL,
    asked_at TEXT NOT NULL,
    answer TEXT,
    by TEXT,
    answered_at TEXT,
    told INTEGER,
    heard INTEGER,
    heard_at REAL,
    rested INTEGER,
    passed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (repo, number, attempt, place),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS refused_questions (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    question TEXT NOT NULL,
    why TEXT NOT NULL
  ) STRICT`;

/** How many a ticket gets, and the most answers to one, its agent's own included. */
export const MOST_QUESTIONS = 3;
export const MOST_ANSWERS = 4;
/** The most characters of each. */
export const LONG = { question: 300, option: 120, why: 300 };

/** A question iStack doesn't put to the user, and why, for its agent. */
export interface Refused {
  question: string;
  why: string;
}

/** A question as a run hands it in. */
export interface NewQuestion {
  question: string;
  /** The answers, its agent's own first. */
  options: string[];
  /** What a wrong guess would mean doing again. */
  why: string;
  /** The ticket's done criteria that wait for it, by id; none for a ticket that has none. */
  waits: string[];
}

export interface Question extends NewQuestion {
  attempt: number;
  place: number;
  body: string;
  asked_at: string;
  answer: string | null;
  by: "user" | "agent" | null;
  told: number | null;
  heard: number | null;
  rested: number | null;
  passed: number;
}

/** An answer that is in no run's work: given as the one that built it ended, and not what that went on with. */
export const isLate = ({ by, answer, options, told, heard }: Question) =>
  by === "user" && told === null && heard === null && answer !== options[0];

export type QuestionKey = AttemptKey & { place: number };

export interface QuestionStore {
  /** Every question of the ticket's runs, first to last. */
  questions(key: TicketKey): Question[];
  askUser(run: AttemptKey, one: NewQuestion, body: string, at: string): void;
  /** Keeps the answer of one that has none. */
  answerQuestion(key: QuestionKey, answer: string, at: string): void;
  /** Has the agent's own answer stand on one that has none; `passed`: only as it handed in the whole without one. */
  settleQuestion(key: QuestionKey, at: string, passed?: boolean): void;
  /** Notes that a run starts knowing every answer there is. */
  tellAnswers(run: AttemptKey): void;
  /** Notes that a run that works was told the answer, and when. */
  hearAnswer(key: QuestionKey, attempt: number, at: number): void;
  /** Takes back that the run was told each answer it got after `at`, or all with null. */
  unhearAnswers(run: AttemptKey, at: number | null): void;
  /** Keeps what the run asked that isn't put to the user, for the ticket's next run. */
  keepRefused(run: AttemptKey, refused: readonly Refused[]): void;
  /** What the ticket's last run before this one asked that wasn't put to the user. */
  refusedBefore(run: AttemptKey): Refused[];
  /** Notes that a run ended with only what waits for an answer left to do. */
  restOnQuestions(run: AttemptKey): void;
}

type Row = Omit<Question, "options" | "waits"> & { options: string; waits: string };

/** The store's methods for them, on its connection. */
export function questionStore(db: DatabaseSync): QuestionStore {
  const ticket = "repo = :repo AND number = :number";
  const one = `${ticket} AND attempt = :attempt AND place = :place AND by IS NULL`;
  const all = db.prepare(
    `SELECT attempt, place, question, options, why, waits, body, asked_at, answer, by, told, heard, heard_at, rested, passed
      FROM questions WHERE ${ticket} ORDER BY attempt, place`,
  );
  const add = db.prepare(
    `INSERT INTO questions (repo, number, attempt, place, question, options, why, waits, body, asked_at)
      SELECT :repo, :number, :attempt, count(*), :question, :options, :why, :waits, :body, :at
        FROM questions WHERE ${ticket} AND attempt = :attempt`,
  );
  const answer = db.prepare(
    `UPDATE questions SET answer = :answer, by = 'user', answered_at = :at WHERE ${one}`,
  );
  const settle = db.prepare(
    `UPDATE questions SET by = 'agent', answered_at = :at, passed = :passed WHERE ${one}`,
  );
  const tell = db.prepare(
    `UPDATE questions SET told = :attempt WHERE ${ticket} AND by IS NOT NULL AND told IS NULL`,
  );
  const hear = db.prepare(
    `UPDATE questions SET heard = :by_run, heard_at = :at
      WHERE ${ticket} AND attempt = :attempt AND place = :place AND heard IS NULL`,
  );
  const unhear = db.prepare(
    `UPDATE questions SET heard = NULL, heard_at = NULL
      WHERE ${ticket} AND heard = :attempt AND heard_at > :at`,
  );
  const refuse = db.prepare(
    `INSERT INTO refused_questions (repo, number, attempt, question, why)
      VALUES (:repo, :number, :attempt, :question, :why)`,
  );
  const refusals = db.prepare(
    `SELECT question, why FROM refused_questions WHERE ${ticket} AND attempt =
      (SELECT max(attempt) FROM attempts WHERE ${ticket} AND attempt < :attempt) ORDER BY rowid`,
  );
  const rest = db.prepare(`UPDATE questions SET rested = :attempt WHERE ${ticket} AND by IS NULL`);
  const run = ({ repo, number, attempt }: AttemptKey) => ({ repo, number, attempt });
  return {
    questions: ({ repo, number }) =>
      all.all({ repo, number }).map((row) => {
        const { options, waits, ...rest } = row as unknown as Row;
        return { ...rest, options: JSON.parse(options), waits: JSON.parse(waits) };
      }),
    askUser: (key, { question, options, why, waits }, body, at) =>
      add.run({
        ...{ ...run(key), question, why, body, at },
        ...{ options: JSON.stringify(options), waits: JSON.stringify(waits) },
      }),
    answerQuestion: (key, said, at) =>
      answer.run({ ...run(key), place: key.place, answer: said, at }),
    settleQuestion: (key, at, passed = false) =>
      settle.run({ ...run(key), place: key.place, at, passed: Number(passed) }),
    tellAnswers: (key) => tell.run(run(key)),
    hearAnswer: (key, by_run, at) => hear.run({ ...run(key), place: key.place, by_run, at }),
    unhearAnswers: (key, at) => unhear.run({ ...run(key), at: at ?? 0 }),
    keepRefused(key, refused) {
      for (const { question, why } of refused) refuse.run({ ...run(key), question, why });
    },
    refusedBefore: (key) => refusals.all(run(key)) as unknown as Refused[],
    restOnQuestions: (key) => rest.run(run(key)),
  };
}
