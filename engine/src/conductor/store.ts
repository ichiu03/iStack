// The conductor's ticket store: SQLite through node:sqlite, on the user's machine, never in the
// repo. Rows are never deleted. Schema and states: docs/architecture.md, "Conductor".
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Ticket, TicketState } from "../api.ts";

/** Where a ticket may go next. Phase 1 only syncs; later phases make these moves. */
export const TRANSITIONS: Record<TicketState, readonly TicketState[]> = {
  new: ["awaiting_approval", "needs_user"],
  awaiting_approval: ["approved", "needs_user"],
  approved: ["running", "awaiting_approval"],
  running: ["in_review", "awaiting_approval", "needs_user"],
  in_review: ["merged", "awaiting_approval", "needs_user"],
  merged: [],
  needs_user: ["new"],
};

/** The ticket's GitHub facts: everything sync writes. State and timestamps are the store's. */
export type TicketFacts = Omit<Ticket, "state" | "created_at" | "updated_at">;

export type Change = "added" | "updated" | "unchanged";

/**
 * One entry per schema version, applied in order; `PRAGMA user_version` counts those applied.
 * Later phases add entries (routes, attempts); never edit one that has shipped.
 */
const MIGRATIONS = [
  `CREATE TABLE tickets (
    number INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT,
    risk TEXT,
    size TEXT,
    state TEXT NOT NULL,
    github TEXT NOT NULL,
    filed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT`,
];

const FACTS = ["title", "type", "risk", "size", "github", "filed_at"] as const;

/** The store's file: ISTACK_DB if set, else ~/.istack/conductor.db. */
export function storePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.ISTACK_DB || join(homedir(), ".istack", "conductor.db");
}

export interface TicketStore {
  /** Every ticket, by number. */
  tickets(): Ticket[];
  ticket(number: number): Ticket | undefined;
  /** Adds or updates a ticket's facts; updated_at moves only when one of them changed. */
  upsert(facts: TicketFacts, now: Date): Change;
  /** Moves a ticket along `TRANSITIONS`; throws on any other move. */
  setState(number: number, to: TicketState, now: Date): Ticket;
  /** Runs `work` in one transaction: all of it lands, or none. */
  transaction<T>(work: () => T): T;
  close(): void;
}

function migrate(db: DatabaseSync, file: string): void {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  if (version > MIGRATIONS.length) {
    throw new Error(
      `${file} has schema version ${version}; this engine knows ${MIGRATIONS.length}`,
    );
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    db.exec("BEGIN IMMEDIATE");
    db.exec(MIGRATIONS[next]);
    db.exec(`PRAGMA user_version = ${next + 1}`);
    db.exec("COMMIT");
  }
}

/** Opens (creating if need be) the store at `file`; `:memory:` gives a throwaway one. */
export function openStore(file: string): TicketStore {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  // The engine and `pnpm conductor` may both have it open: wait for each other's writes.
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  migrate(db, file);
  const one = db.prepare("SELECT * FROM tickets WHERE number = ?");
  const all = db.prepare("SELECT * FROM tickets ORDER BY number");
  const insert = db.prepare(
    `INSERT INTO tickets (number, title, type, risk, size, state, github, filed_at, created_at,
      updated_at) VALUES (:number, :title, :type, :risk, :size, 'new', :github, :filed_at, :now,
      :now)`,
  );
  const update = db.prepare(
    `UPDATE tickets SET title = :title, type = :type, risk = :risk, size = :size,
      github = :github, filed_at = :filed_at, updated_at = :now WHERE number = :number`,
  );
  const move = db.prepare("UPDATE tickets SET state = ?, updated_at = ? WHERE number = ?");
  const ticket = (number: number) => one.get(number) as Ticket | undefined;

  const store: TicketStore = {
    tickets: () => all.all() as unknown as Ticket[],
    ticket,
    upsert(facts, now) {
      const old = ticket(facts.number);
      if (old && FACTS.every((key) => old[key] === facts[key])) return "unchanged";
      (old ? update : insert).run({ ...facts, now: now.toISOString() });
      return old ? "updated" : "added";
    },
    setState(number, to, now) {
      const old = ticket(number);
      if (!old) throw new Error(`no ticket #${number}`);
      if (!TRANSITIONS[old.state].includes(to)) {
        throw new Error(`ticket #${number} can't move ${old.state} → ${to}`);
      }
      move.run(to, now.toISOString(), number);
      return ticket(number) as Ticket;
    },
    transaction(work) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
  return store;
}
