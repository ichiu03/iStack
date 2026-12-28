// The store's tables for the outside reviewer (outside-review.ts): since when each PR waits for its word, and the
// PRs that the user has go on without it. See docs/architecture.md, "An outside reviewer".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without them opens the store. */
export const OUTSIDE_TABLES = `CREATE TABLE IF NOT EXISTS outside_waits (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    pr INTEGER NOT NULL,
    login TEXT NOT NULL,
    head TEXT NOT NULL,
    since TEXT NOT NULL,
    ask_at TEXT NOT NULL,
    asked INTEGER NOT NULL DEFAULT 0,
    refused INTEGER NOT NULL DEFAULT 0,
    heard TEXT NOT NULL DEFAULT '',
    over INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (repo, pr),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS outside_skips (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    pr INTEGER NOT NULL,
    login TEXT NOT NULL,
    head TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    PRIMARY KEY (repo, pr),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** A PR that waits for the outside reviewer's own review of its newest commit. */
export interface OutsideWait extends TicketKey {
  pr: number;
  login: string;
  head: string;
  /** Since when (ISO), and when iStack asks for it by itself; once it has (`asked`), when it did. */
  since: string;
  ask_at: string;
  asked: boolean;
  /** GitHub didn't take that. */
  refused?: boolean;
  /** The review whose words sent the ticket to the user: asked again since, they are no answer any more. */
  heard?: string;
  /** It ended: with an answer, or as it took too long and the ticket went to the user. */
  over: boolean;
}

/** The user's word that a commit goes on without that login's review. */
export interface OutsideSkip extends TicketKey {
  pr: number;
  login: string;
  head: string;
  /** The run that made it: iStack's own updates of its branch since are the same work. */
  attempt: number;
}

export interface OutsideStore {
  outsideWait(repo: string, pr: number): OutsideWait | undefined;
  putOutsideWait(row: OutsideWait): void;
  dropOutsideWait(repo: string, pr: number): void;
  outsideSkip(repo: string, pr: number): OutsideSkip | undefined;
  putOutsideSkip(row: OutsideSkip): void;
}

/** The store's methods for it, on its connection. */
export function outsideStore(db: DatabaseSync): OutsideStore {
  const wait = db.prepare("SELECT * FROM outside_waits WHERE repo = :repo AND pr = :pr");
  const put = db.prepare(
    `INSERT OR REPLACE INTO outside_waits (repo, number, pr, login, head, since, ask_at, asked, refused, heard, over)
      VALUES (:repo, :number, :pr, :login, :head, :since, :ask_at, :asked, :refused, :heard, :over)`,
  );
  const drop = db.prepare("DELETE FROM outside_waits WHERE repo = :repo AND pr = :pr");
  const skip = db.prepare("SELECT * FROM outside_skips WHERE repo = :repo AND pr = :pr");
  const putSkip = db.prepare(
    `INSERT OR REPLACE INTO outside_skips (repo, number, pr, login, head, attempt)
      VALUES (:repo, :number, :pr, :login, :head, :attempt)`,
  );
  return {
    outsideWait(repo, pr) {
      const row = wait.get({ repo, pr }) as (OutsideWait & { asked: unknown }) | undefined;
      const flags = { asked: !!row?.asked, refused: !!row?.refused, over: !!row?.over };
      return row && { ...row, ...flags };
    },
    putOutsideWait: ({ asked, refused = false, heard = "", over, ...row }) =>
      put.run({
        ...{ ...row, heard, asked: Number(asked) },
        ...{ refused: Number(refused), over: Number(over) },
      }),
    dropOutsideWait: (repo, pr) => drop.run({ repo, pr }),
    outsideSkip: (repo, pr) => skip.get({ repo, pr }) as unknown as OutsideSkip | undefined,
    putOutsideSkip: (row) => putSkip.run({ ...row }),
  };
}
