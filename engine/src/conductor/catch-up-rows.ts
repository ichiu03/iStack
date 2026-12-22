// The store's rows for the catch-up report: `moves`, each change of a ticket's state (a ticket's own
// row has only the state it is in now), and `catch_ups`, every report made. See
// docs/architecture.md, "Catch-up report".
import type { DatabaseSync } from "node:sqlite";
import type { CatchUp, TicketKey, TicketState } from "../api.ts";

/** In migration 8. Tickets from before it get one move, to the state they are in. */
export const CATCH_UP_TABLES = `CREATE TABLE moves (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    state TEXT NOT NULL,
    at TEXT NOT NULL,
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  INSERT INTO moves SELECT repo, number, state, updated_at FROM tickets WHERE state <> 'new';
  CREATE TABLE catch_ups (
    id TEXT NOT NULL PRIMARY KEY,
    repo TEXT NOT NULL,
    made_at TEXT NOT NULL,
    seen_at TEXT,
    spent REAL NOT NULL,
    report TEXT NOT NULL
  ) STRICT`;

export interface Move extends TicketKey {
  state: TicketState;
  at: string;
}

/** When a report was made, and what the repo's runs and reviews had come to by then. */
export interface Made {
  made_at: string;
  spent: number;
}

export interface CatchUpStore {
  noteMove(move: Move): void;
  /** The repo's moves after `since` (null: from the first) up to `until`, in order. */
  moves(repo: string, since: string | null, until: string): Move[];
  /** Dollars the repo's runs and reviews have come to in all; a running review's budget isn't in it. */
  spentInAll(repo: string): number;
  /** The last report made. */
  lastCatchUp(repo: string): CatchUp | undefined;
  /** When the last report the user has seen was made, and what had been spent by then. */
  caughtUp(repo: string): Made | undefined;
  /** The same of the last report made, seen or not. */
  lastMade(repo: string): Made | undefined;
  keepCatchUp(repo: string, report: CatchUp, spent: number): void;
  /** Notes that the user has seen a report; false when there is none of that id. */
  seeCatchUp(repo: string, id: string, at: string): boolean;
}

/** The store's catch-up methods, on its connection. */
export function catchUpStore(db: DatabaseSync): CatchUpStore {
  const note = db.prepare("INSERT INTO moves VALUES (:repo, :number, :state, :at)");
  const moves = db.prepare(
    `SELECT * FROM moves WHERE repo = :repo AND at > :since AND at <= :until ORDER BY rowid`,
  );
  const spent = db.prepare(
    `SELECT coalesce(sum(usd), 0) AS usd FROM (SELECT repo, usd FROM attempts
      UNION ALL SELECT repo, usd - charge AS usd FROM reviews) WHERE repo = :repo`,
  );
  const last = db.prepare(
    "SELECT report, seen_at FROM catch_ups WHERE repo = :repo ORDER BY rowid DESC LIMIT 1",
  );
  const made = db.prepare(
    "SELECT made_at, spent FROM catch_ups WHERE repo = :repo ORDER BY rowid DESC LIMIT 1",
  );
  const seen = db.prepare(
    `SELECT made_at, spent FROM catch_ups WHERE repo = :repo AND seen_at IS NOT NULL
      ORDER BY rowid DESC LIMIT 1`,
  );
  const keep = db.prepare(
    `INSERT INTO catch_ups (id, repo, made_at, spent, report)
      VALUES (:id, :repo, :made_at, :spent, :report)`,
  );
  const see = db.prepare(
    "UPDATE catch_ups SET seen_at = coalesce(seen_at, :at) WHERE repo = :repo AND id = :id",
  );
  return {
    noteMove: ({ repo, number, state, at }) => note.run({ repo, number, state, at }),
    moves: (repo, since, until) =>
      moves.all({ repo, since: since ?? "", until }) as unknown as Move[],
    spentInAll: (repo) => (spent.get({ repo }) as { usd: number }).usd,
    lastCatchUp(repo) {
      const row = last.get({ repo }) as { report: string; seen_at: string | null } | undefined;
      return row && { ...(JSON.parse(row.report) as CatchUp), seen: row.seen_at !== null };
    },
    caughtUp: (repo) => seen.get({ repo }) as Made | undefined,
    lastMade: (repo) => made.get({ repo }) as Made | undefined,
    keepCatchUp: (repo, report, usd) =>
      keep.run({
        ...{ id: report.id, repo, made_at: report.made_at, spent: usd },
        report: JSON.stringify(report),
      }),
    seeCatchUp: (repo, id, at) => Number(see.run({ repo, id, at }).changes) === 1,
  };
}
