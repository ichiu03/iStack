// The store's rows for the catch-up report: `moves`, each change of a ticket's state (a ticket's own
// row has only the state it is in now), and `catch_ups`, every report made. See
// docs/architecture.md, "Catch-up report".
import type { DatabaseSync } from "node:sqlite";
import type { CatchUp, TicketKey, TicketState } from "../api.ts";
import type { ReviewResult } from "../review/result.ts";
import { SENT_BACK } from "./review-rows.ts";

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

/** What one agent's runs, or one reviewer's reviews (planted ones too), have come to. */
export interface Payer {
  kind: "run" | "review";
  name: string;
  usd: number;
}

/** What the store held as a report was made, which a later look at it is compared to. */
export interface Basis {
  /** What the repo's runs and reviews had come to, by who spent it. */
  payers: Payer[];
  /** Where the board had each ticket (`stands`, catch-up.ts). */
  stood: string;
}

/** Whose a ticket's next step was: the user's (`waits`), or iStack's, which merges it (`ready`). */
export type Whose = "waits" | "ready";

/** When a report was made, and what it goes on from. */
export interface Made {
  made_at: string;
  /** What the repo's runs and reviews had come to by then. */
  spent: number;
  /** Null for a report from before this was kept. */
  basis: Basis | null;
  /** The tickets it told of as waiting, or as ready. */
  told: Map<number, Whose>;
}

/** A PR its review or CI sent back for fixes. */
export interface SentBack {
  number: number;
  at: string;
  result: ReviewResult;
}

/** The shape of the reports kept here. One of another shape is as good as none: it is told again. */
const FORMAT = 2;

interface Kept extends CatchUp {
  format: typeof FORMAT;
  basis: Basis;
}

/** What a report of any shape says of whose step is next: the first one flagged those iStack merges. */
interface Lists {
  waiting?: { number: number; merging?: boolean }[];
  ready?: { number: number }[];
}

/** The lists the first form had, empty: an iStack from before this one draws a report by them. */
const BEFORE = { stopped: [], failed: [] };

export interface CatchUpStore {
  noteMove(move: Move): void;
  /** The repo's moves after `since` (null: from the first) up to `until`, in order. */
  moves(repo: string, since: string | null, until: string): Move[];
  /** Dollars the repo's runs and reviews have come to in all; a running review's budget isn't in it. */
  spentInAll(repo: string): number;
  /** The same dollars, by who spent them. */
  payers(repo: string): Payer[];
  /** The PRs sent back for fixes after `since` (null: from the first) up to `until`, in order. */
  sentBack(repo: string, since: string | null, until: string): SentBack[];
  /** The last report made, if it is one this iStack can read. */
  lastCatchUp(repo: string): CatchUp | undefined;
  /** When the last report the user has seen was made, and what had been spent by then. */
  caughtUp(repo: string): Made | undefined;
  /** The same of the last report made, seen or not. */
  lastMade(repo: string): Made | undefined;
  keepCatchUp(repo: string, report: CatchUp, basis: Basis): void;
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
      UNION ALL SELECT repo, usd - charge AS usd FROM reviews
      UNION ALL SELECT repo, usd - charge AS usd FROM planted_checks) WHERE repo = :repo`,
  );
  const payers = db.prepare(
    `SELECT 'run' AS kind, agent AS name, sum(usd) AS usd FROM attempts WHERE repo = :repo
      GROUP BY agent
      UNION ALL SELECT 'review', adapter, sum(usd - charge) FROM (
        SELECT repo, adapter, usd, charge FROM reviews
        UNION ALL SELECT repo, adapter, usd, charge FROM planted_checks) WHERE repo = :repo
      GROUP BY adapter`,
  );
  // Not one that no longer counts: CI passed after all, or the user had the ticket start over.
  const sentBack = db.prepare(
    `SELECT number, ended_at AS at, result FROM ${SENT_BACK} WHERE repo = :repo
      AND counted = 1 AND ended_at > :since AND ended_at <= :until ORDER BY ended_at`,
  );
  const last = db.prepare(
    "SELECT report, seen_at FROM catch_ups WHERE repo = :repo ORDER BY rowid DESC LIMIT 1",
  );
  const made = db.prepare(
    "SELECT made_at, spent, report FROM catch_ups WHERE repo = :repo ORDER BY rowid DESC LIMIT 1",
  );
  const seen = db.prepare(
    `SELECT made_at, spent, report FROM catch_ups WHERE repo = :repo AND seen_at IS NOT NULL
      ORDER BY rowid DESC LIMIT 1`,
  );
  const keep = db.prepare(
    `INSERT INTO catch_ups (id, repo, made_at, spent, report)
      VALUES (:id, :repo, :made_at, :spent, :report)`,
  );
  const see = db.prepare(
    "UPDATE catch_ups SET seen_at = coalesce(seen_at, :at) WHERE repo = :repo AND id = :id",
  );
  const read = (text: string): Kept | null => {
    const kept = JSON.parse(text) as Kept;
    return kept.format === FORMAT ? kept : null;
  };
  const asMade = (row: unknown): Made | undefined => {
    if (!row) return undefined;
    const { report, ...when } = row as Pick<Made, "made_at" | "spent"> & { report: string };
    const { waiting = [], ready = [] } = JSON.parse(report) as Lists;
    const told = new Map<number, Whose>([
      ...waiting.map((one) => [one.number, one.merging ? "ready" : "waits"] as const),
      ...ready.map((one) => [one.number, "ready"] as const),
    ]);
    return { ...when, basis: read(report)?.basis ?? null, told };
  };
  return {
    noteMove: ({ repo, number, state, at }) => note.run({ repo, number, state, at }),
    moves: (repo, since, until) =>
      moves.all({ repo, since: since ?? "", until }) as unknown as Move[],
    spentInAll: (repo) => (spent.get({ repo }) as { usd: number }).usd,
    payers: (repo) => payers.all({ repo }) as unknown as Payer[],
    sentBack: (repo, since, until) =>
      sentBack.all({ repo, since: since ?? "", until }).map((row) => {
        const { result, ...of } = row as unknown as Omit<SentBack, "result"> & { result: string };
        return { ...of, result: JSON.parse(result) as ReviewResult };
      }),
    lastCatchUp(repo) {
      const row = last.get({ repo }) as { report: string; seen_at: string | null } | undefined;
      const kept = row && read(row.report);
      if (!kept) return undefined;
      const { format, basis, ...report } = kept;
      for (const list of Object.keys(BEFORE)) delete (report as Record<string, unknown>)[list];
      return { ...report, seen: row.seen_at !== null };
    },
    caughtUp: (repo) => asMade(seen.get({ repo })),
    lastMade: (repo) => asMade(made.get({ repo })),
    keepCatchUp: (repo, report, basis) =>
      keep.run({
        ...{ id: report.id, repo, made_at: report.made_at },
        spent: basis.payers.reduce((all, { usd }) => all + usd, 0),
        report: JSON.stringify({ ...BEFORE, ...report, format: FORMAT, basis } satisfies Kept),
      }),
    seeCatchUp: (repo, id, at) => Number(see.run({ repo, id, at }).changes) === 1,
  };
}
