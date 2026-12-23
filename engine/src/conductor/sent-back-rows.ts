// The store's `sent_back` table: the route each ticket had as the user sent it back, so that undoing it
// leaves the ticket as it was. See docs/architecture.md, "Conductor", Approval.
import type { DatabaseSync } from "node:sqlite";

/**
 * Made when missing as a store is opened, like the names (name-rows.ts), not a numbered migration: it
 * only adds, so an engine without it still opens the store.
 */
export const SENT_BACK_TABLE = `CREATE TABLE IF NOT EXISTS sent_back (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    agent TEXT,
    model TEXT,
    effort TEXT,
    minutes INTEGER,
    usd REAL,
    reason TEXT NOT NULL,
    routed_at TEXT NOT NULL,
    labels TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

const ROW = "repo, number, agent, model, effort, minutes, usd, reason, routed_at, labels" as const;

export interface SentBackStore {
  /** Keeps the ticket's route, with the labels it was decided on, before Send back replaces it. */
  keepRoute(repo: string, number: number): void;
  /** Gives the ticket the route `keepRoute` last kept; false when there is none. */
  bringRouteBack(repo: string, number: number): boolean;
}

/** The store's methods for it, on its connection. */
export function sentBackStore(db: DatabaseSync): SentBackStore {
  const copy = (from: string, to: string) =>
    db.prepare(
      `INSERT OR REPLACE INTO ${to} (${ROW}) SELECT ${ROW} FROM ${from}
        WHERE repo = :repo AND number = :number`,
    );
  const keep = copy("routes", "sent_back");
  const bring = copy("sent_back", "routes");
  return {
    keepRoute: (repo, number) => keep.run({ repo, number }),
    bringRouteBack: (repo, number) => Number(bring.run({ repo, number }).changes) === 1,
  };
}
