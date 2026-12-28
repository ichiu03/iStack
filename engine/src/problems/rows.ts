// The store's table for the drafts Alfred makes of what agents report: a ticket its agent says can't be
// done as it is written, and the other problems a run listed. One row per problem, for good, so none is
// written up or filed twice. See docs/architecture.md, "Problems become drafts".
import type { DatabaseSync } from "node:sqlite";
import type { Base, Draft } from "../alfred/rows.ts";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as Alfred's tables are: an engine without it still opens the store. */
export const PROBLEM_TABLE = `CREATE TABLE IF NOT EXISTS problem_drafts (
    id TEXT NOT NULL PRIMARY KEY,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    state TEXT NOT NULL,
    data TEXT NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (repo, number, attempt, n)
  ) STRICT`;

/**
 * Where a problem stands. `waiting`: for Alfred. `writing`: he is at it. `ready`: his draft waits for the
 * user. `raw`: he has none, so the agent's own words wait for them. `filing`: it goes to GitHub. The rest
 * are over: `filed`, `dropped` by the user, the `same` as another, or `gone`, as its ticket moved on.
 */
export type ProblemState =
  ("waiting" | "writing" | "ready" | "raw" | "filing") | ("filed" | "dropped" | "same" | "gone");

export const OPEN: readonly ProblemState[] = ["waiting", "writing", "ready", "raw", "filing"];

/** What a row holds besides its place and state, as JSON. */
export interface ProblemData {
  /** The agent's own words: plain, with no secret and no path of this Mac (handed-in.ts). */
  said: { title: string; body: string };
  /** When it came in (ISO). */
  at: string;
  draft: Draft | null;
  /** What Alfred says of it: what changed and why, or why it is worth a ticket. */
  what: string;
  /** The issue his draft changes, as he read it; null for a new ticket. */
  base: Base | null;
  /** A plain sentence for the user: what it waits for, or why something failed. */
  note: string | null;
  /** What it is the same as: an open ticket's number, or another problem's id. */
  same: number | string | null;
  /** The user has seen that an open ticket covers it; until then it shows. */
  seen: boolean;
  /** The issue it became, or whose text it is now. */
  filed: number | null;
  /** When that was all done (ISO). */
  done: string | null;
  /** How often Alfred was set to write it, and filing was started. */
  writes: number;
  tries: number;
  /** How often iStack closed or died while he wrote it, since the user last asked for it. */
  cuts: number;
  /** When he may try again by himself (ISO), after a failure that cost nothing. */
  later: string | null;
  /** The piece of work under way, its process and its private temp folder; see AlfredRequest. */
  work: string | null;
  pid: number | null;
  pid_started: string | null;
  dir: string | null;
}

export interface Problem extends ProblemData, TicketKey {
  id: string;
  /** The run that reported it. */
  attempt: number;
  /** Its place in that run's list; 0 for what is wrong with the ticket itself. */
  n: number;
  state: ProblemState;
  /** The engine working on it. */
  owner_pid: number;
  owner_started: string;
}

export interface ProblemStore {
  /** The repo's problems, in the order they came in. */
  problems(repo: string): Problem[];
  problem(id: string): Problem | undefined;
  /** Adds a problem, unless its run's is there already. */
  addProblem(problem: Problem, at: string): void;
  putProblem(problem: Problem, at: string): void;
}

type Row = Omit<Problem, keyof ProblemData> & { data: string; updated_at: string };

const read = ({ data, updated_at: _, ...row }: Row): Problem => ({
  ...row,
  ...(JSON.parse(data) as ProblemData),
});

/** The store's methods for them, on its connection. */
export function problemStore(db: DatabaseSync): ProblemStore {
  const all = db.prepare("SELECT * FROM problem_drafts WHERE repo = :repo ORDER BY rowid");
  const one = db.prepare("SELECT * FROM problem_drafts WHERE id = :id");
  const add = db.prepare(
    `INSERT OR IGNORE INTO problem_drafts
      VALUES (:id, :repo, :number, :attempt, :n, :state, :data, :owner_pid, :owner_started, :at)`,
  );
  const put = db.prepare(
    `UPDATE problem_drafts SET state = :state, data = :data, owner_pid = :owner_pid,
      owner_started = :owner_started, updated_at = :at WHERE id = :id`,
  );
  return {
    problems: (repo) => (all.all({ repo }) as unknown as Row[]).map(read),
    problem(id) {
      const row = one.get({ id }) as Row | undefined;
      return row && read(row);
    },
    addProblem({ id, repo, number, attempt, n, state, owner_pid, owner_started, ...data }, at) {
      const key = { id, repo, number, attempt, n };
      add.run({ ...key, state, owner_pid, owner_started, at, data: JSON.stringify(data) });
    },
    putProblem(problem, at) {
      const { id, repo: _, number: _n, attempt: _a, n: _p, ...rest } = problem;
      const { state, owner_pid, owner_started, ...data } = rest;
      put.run({ id, state, owner_pid, owner_started, at, data: JSON.stringify(data) });
    },
  };
}
