// The store's table for the rough versions and measurements Alfred makes to settle a question. One row
// each, for good, so the ticket that names one keeps its meaning. See docs/architecture.md, "Rough
// versions".
import type { DatabaseSync } from "node:sqlite";
import type { OwnWork } from "../alfred/by-itself.ts";
import type { RoughKind, RoughState } from "../api.ts";

/** Made when missing as a store is opened, as Alfred's tables are. */
export const ROUGH_TABLE = `CREATE TABLE IF NOT EXISTS rough_work (
    id TEXT NOT NULL PRIMARY KEY,
    repo TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT`;

/** `rough-1a2b3c4d`: random, so a ticket that names one can't mean another's. */
export const ROUGH_NAME = /^rough-[0-9a-f]{8}$/;

/** What was asked for. */
export interface RoughAsk {
  kind: RoughKind;
  /** What it is, in a few words that may be public. */
  title: string;
  /** All he needs to make it: the user's words, never put anywhere public. */
  ask: string;
}

export interface Rough extends RoughAsk, OwnWork {
  id: string;
  repo: string;
  /** `stopped`: the user ended it or let it go. */
  state: RoughState | "stopped";
  /** Asked for on a call, and not in the window. */
  on_call: boolean;
  /** When it was asked for, and when it was all over (ISO). */
  at: string;
  ended: string | null;
  /** What the user is told of what came of it, and the words for the ticket. */
  says: string;
  learned: string;
  /** It has a page the user can open. */
  page: boolean;
  /** Why it waits or failed, in a sentence. */
  note: string | null;
  /** The user has heard of the end, from Alfred or in the window. */
  seen: boolean;
  /** How often he was set to it, each with a budget of its own. */
  tries: number;
  /** How often it was cut off since it was last asked for, and how often it failed at no cost. */
  cuts: number;
  misses: number;
  /** When he may try again by himself (ISO). */
  later: string | null;
  /** This Mac slept while he was at it. */
  slept: boolean;
}

export interface RoughStore {
  /** The repo's, in the order they were asked for. */
  roughs(repo: string): Rough[];
  rough(id: string): Rough | undefined;
  /** Adds one, unless its id is there already. */
  addRough(rough: Rough, at: string): void;
  putRough(rough: Rough, at: string): void;
}

/** The store's methods for them, on its connection. */
export function roughStore(db: DatabaseSync): RoughStore {
  const all = db.prepare("SELECT data FROM rough_work WHERE repo = :repo ORDER BY rowid");
  const one = db.prepare("SELECT data FROM rough_work WHERE id = :id");
  const add = db.prepare("INSERT OR IGNORE INTO rough_work VALUES (:id, :repo, :data, :at)");
  const put = db.prepare("UPDATE rough_work SET data = :data, updated_at = :at WHERE id = :id");
  const read = (row: unknown) => JSON.parse((row as { data: string }).data) as Rough;
  return {
    roughs: (repo) => all.all({ repo }).map(read),
    rough(id) {
      const row = one.get({ id });
      return row && read(row);
    },
    addRough: (rough, at) =>
      add.run({ id: rough.id, repo: rough.repo, data: JSON.stringify(rough), at }),
    putRough: (rough, at) => put.run({ id: rough.id, data: JSON.stringify(rough), at }),
  };
}
