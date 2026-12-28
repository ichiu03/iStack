// The store's `trivial_claims` table: a row per run that handed in a change as trivial (trivial.ts), with
// its reason and iStack's answer. See docs/architecture.md, "A trivial change".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without it opens the store. */
export const TRIVIAL_TABLE = `CREATE TABLE IF NOT EXISTS trivial_claims (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    why TEXT NOT NULL,
    refused TEXT,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT`;

/** What a run said of its change, and what iStack answered. */
export interface TrivialClaim {
  attempt: number;
  /** Its agent's reason. */
  why: string;
  /** Why iStack didn't take it as trivial; null when it did. */
  refused: string | null;
}

export interface TrivialStore {
  /** Keeps iStack's answer to a run, in place of one it had. */
  keepTrivial(key: TicketKey, claim: TrivialClaim): void;
  /** What the ticket's runs said, first to last. */
  trivials(repo: string, number: number): TrivialClaim[];
}

/** The store's methods for it, on its connection. */
export function trivialStore(db: DatabaseSync): TrivialStore {
  const put = db.prepare(
    "INSERT OR REPLACE INTO trivial_claims VALUES (:repo, :number, :attempt, :why, :refused)",
  );
  const all = db.prepare(
    "SELECT attempt, why, refused FROM trivial_claims WHERE repo = :repo AND number = :number ORDER BY attempt",
  );
  return {
    keepTrivial: ({ repo, number }, { attempt, why, refused }) =>
      put.run({ repo, number, attempt, why, refused }),
    trivials: (repo, number) => all.all({ repo, number }) as unknown as TrivialClaim[],
  };
}
