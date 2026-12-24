// The store's `decision_logs` table: the decision log each run left (decision-log.ts), or why it has
// none. A table of its own, so that an attempt, which the board and the ledger read, never carries one.
import type { DatabaseSync } from "node:sqlite";
import type { AttemptKey } from "./store.ts";

/**
 * Made when missing as a store is opened, like the names (name-rows.ts), not a numbered migration: it
 * only adds, so an engine without it still opens the store.
 */
export const DECISIONS_TABLE = `CREATE TABLE IF NOT EXISTS decision_logs (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    log TEXT,
    note TEXT,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** A run's log as it is kept: pstack's TSV, cleaned, and what is missing from it; or why there is none. */
export type KeptLog = { log: string; note: string | null } | { log: null; note: string };

export interface DecisionStore {
  /** Keeps what a run left, in place of any it had. */
  keepDecisions(key: AttemptKey, kept: KeptLog): void;
  /** What each of the ticket's runs left, first to last. */
  decisionLogs(repo: string, number: number): (KeptLog & { attempt: number })[];
  /** The same without the logs' text, for the board, which asks often. */
  decisionNotes(repo: string, number: number): { kept: boolean; note: string | null }[];
}

/** The store's methods for it, on its connection. */
export function decisionStore(db: DatabaseSync): DecisionStore {
  const put = db.prepare(
    "INSERT OR REPLACE INTO decision_logs VALUES (:repo, :number, :attempt, :log, :note)",
  );
  const of = "FROM decision_logs WHERE repo = :repo AND number = :number ORDER BY attempt";
  const logs = db.prepare(`SELECT attempt, log, note ${of}`);
  const notes = db.prepare(`SELECT log IS NOT NULL AS kept, note ${of}`);
  return {
    keepDecisions({ repo, number, attempt }, { log, note }) {
      put.run({ repo, number, attempt, log, note });
    },
    decisionLogs: (repo, number) =>
      logs.all({ repo, number }).map((row) => ({ ...row })) as unknown as (KeptLog & {
        attempt: number;
      })[],
    decisionNotes: (repo, number) =>
      (notes.all({ repo, number }) as unknown as { kept: number; note: string | null }[]).map(
        ({ kept, note }) => ({ kept: kept === 1, note }),
      ),
  };
}
