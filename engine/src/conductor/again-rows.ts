// What the store keeps so that one yes covers a ticket's next tries (again.ts): the user's yes, with
// what they said it to; the one last look after the last failed try; and which runs went on with an
// earlier one's conversation (conversations.ts). See docs/architecture.md, "One agent per ticket".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without them opens the store. */
export const AGAIN_TABLES = `CREATE TABLE IF NOT EXISTS yeses (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    labels TEXT NOT NULL,
    after INTEGER NOT NULL,
    waits TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS last_looks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    attempt INTEGER,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS resumed_runs (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** The user's yes on a ticket, while it stands. */
export interface Yes {
  /** Whether the ticket's title and labels are still those it was said to. */
  same: boolean;
  /** The ticket's last run when it was said: the runs after it are the ones it covers. */
  after: number;
  /** Why the next try needs a new yes all the same, in plain words, once it does. */
  waits: string | null;
}

/** The last look a ticket gets after its last failed try. */
export interface LastLook {
  /** Why the ticket goes to the user after it, as its route's reason says it. */
  why: string;
  /** The run that does it, once claimed. */
  attempt: number | null;
}

type AttemptOf = TicketKey & { attempt: number };

export interface AgainStore {
  /** Keeps the user's yes, to the ticket as the store has it now, in place of any before it. */
  keepYes(key: TicketKey): void;
  yes(repo: string, number: number): Yes | undefined;
  dropYes(key: TicketKey): void;
  /** Notes why the ticket's next try needs a new yes, for the window; null for nothing to say. */
  setYesWaits(key: TicketKey, why: string | null): void;
  keepLastLook(key: TicketKey, why: string): void;
  lastLook(repo: string, number: number): LastLook | undefined;
  /** Notes the run that does the ticket's last look. */
  claimLastLook(run: AttemptOf): void;
  dropLastLook(key: TicketKey): void;
  /** Notes whether a run went on with an earlier one's conversation. */
  setResumed(run: AttemptOf, resumed: boolean): void;
  resumed(run: AttemptOf): boolean;
}

const LABELS = "json_array(type, risk, size, complexity)";

/** The store's methods for them, on its connection. */
export function againStore(db: DatabaseSync): AgainStore {
  const key = "WHERE repo = :repo AND number = :number";
  const keep = db.prepare(
    `INSERT OR REPLACE INTO yeses (repo, number, title, labels, after)
      SELECT repo, number, title, ${LABELS}, (SELECT coalesce(max(attempt), 0) FROM attempts ${key})
      FROM tickets ${key}`,
  );
  const yes = db.prepare(
    `SELECT yeses.title = tickets.title AND yeses.labels = ${LABELS} AS same, after, waits
      FROM yeses JOIN tickets USING (repo, number) ${key}`,
  );
  const dropYes = db.prepare(`DELETE FROM yeses ${key}`);
  const waits = db.prepare(`UPDATE yeses SET waits = :why ${key}`);
  const look = db.prepare(
    "INSERT OR REPLACE INTO last_looks (repo, number, why) VALUES (:repo, :number, :why)",
  );
  const oneLook = db.prepare(`SELECT why, attempt FROM last_looks ${key}`);
  const claim = db.prepare(`UPDATE last_looks SET attempt = :attempt ${key}`);
  const dropLook = db.prepare(`DELETE FROM last_looks ${key}`);
  const run = `${key} AND attempt = :attempt`;
  const resume = db.prepare("INSERT OR IGNORE INTO resumed_runs VALUES (:repo, :number, :attempt)");
  const fresh = db.prepare(`DELETE FROM resumed_runs ${run}`);
  const went = db.prepare(`SELECT 1 FROM resumed_runs ${run}`);
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  const runKey = ({ repo, number, attempt }: AttemptOf) => ({ repo, number, attempt });
  return {
    keepYes: (of) => keep.run(only(of)),
    yes(repo, number) {
      const row = yes.get({ repo, number }) as (Yes & { same: unknown }) | undefined;
      return row && { ...row, same: Boolean(row.same) };
    },
    dropYes: (of) => dropYes.run(only(of)),
    setYesWaits: (of, why) => waits.run({ ...only(of), why }),
    keepLastLook: (of, why) => look.run({ ...only(of), why }),
    lastLook: (repo, number) => oneLook.get({ repo, number }) as LastLook | undefined,
    claimLastLook: (of) => claim.run(runKey(of)),
    dropLastLook: (of) => dropLook.run(only(of)),
    setResumed: (of, resumed) => (resumed ? resume : fresh).run(runKey(of)),
    resumed: (of) => went.get(runKey(of)) !== undefined,
  };
}
