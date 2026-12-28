// The store's `awaited` table: what GitHub last said of each issue a ticket waits for that the
// conductor's own tickets can't answer, such as one built by hand. What judges by it is waits.ts.
import type { DatabaseSync } from "node:sqlite";

/**
 * Made when missing as a store is opened, like the names (name-rows.ts), not a numbered migration: it
 * only adds, so an engine without it still opens the store. An issue in it needn't be a ticket.
 */
export const AWAITED_TABLE = `CREATE TABLE IF NOT EXISTS awaited (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    github TEXT NOT NULL,
    asked_at TEXT NOT NULL,
    PRIMARY KEY (repo, number)
  ) STRICT`;

/** An issue on GitHub: `merged` when a merged PR closed it, `closed` when none did. */
export type AwaitedStatus = "open" | "merged" | "closed" | "gone";

export interface Awaited {
  github: AwaitedStatus;
  /** When GitHub said so (ISO). */
  asked_at: string;
}

export interface WaitStore {
  /** What GitHub last said of an issue a ticket waits for; undefined when it was never asked. */
  awaited(repo: string, number: number): Awaited | undefined;
  setAwaited(repo: string, number: number, github: AwaitedStatus, now: Date): void;
}

/** The store's methods for it, on its connection. */
export function waitStore(db: DatabaseSync): WaitStore {
  const one = db.prepare(
    "SELECT github, asked_at FROM awaited WHERE repo = :repo AND number = :number",
  );
  const put = db.prepare("INSERT OR REPLACE INTO awaited VALUES (:repo, :number, :github, :at)");
  return {
    awaited: (repo, number) => one.get({ repo, number }) as Awaited | undefined,
    setAwaited: (repo, number, github, now) =>
      put.run({ repo, number, github, at: now.toISOString() }),
  };
}
