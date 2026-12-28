// The store's `looks` table: how long the user looked at a ticket's page while it waited for their yes, a
// row for each visit. Kept by ticket; the PR is only what the page showed, for the ledger, whose rows go
// by PR (review-minutes.ts). See docs/architecture.md, "Review time and approvals".
import type { DatabaseSync } from "node:sqlite";
import type { LookedAt, TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store. */
export const LOOKS_TABLE = `CREATE TABLE IF NOT EXISTS looks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    visit TEXT NOT NULL,
    pr INTEGER NOT NULL,
    waits TEXT NOT NULL,
    ms INTEGER NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (repo, number, visit),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

export interface LookRow extends TicketKey, LookedAt {
  /** When the window last said how long the visit is (ISO). */
  at: string;
}

export interface LookStore {
  /** Keeps how long a visit is by now. It is told again and again, so the longest it was told counts. */
  noteLook(row: LookRow): void;
  /** The repo's visits, oldest first. */
  looks(repo: string): LookRow[];
}

/** The store's methods for it, on its connection. */
export function lookStore(db: DatabaseSync): LookStore {
  const note = db.prepare(
    `INSERT INTO looks (repo, number, visit, pr, waits, ms, at) VALUES (:repo, :number, :visit, :pr,
      :waits, :ms, :at) ON CONFLICT (repo, number, visit) DO UPDATE SET ms = excluded.ms,
      at = excluded.at WHERE excluded.ms > ms`,
  );
  const all = db.prepare("SELECT * FROM looks WHERE repo = :repo ORDER BY rowid");
  return {
    noteLook: ({ repo, number, visit, pr, waits, ms, at }) =>
      note.run({ repo, number, visit, pr, waits, ms, at }),
    looks: (repo) => all.all({ repo }) as unknown as LookRow[],
  };
}
