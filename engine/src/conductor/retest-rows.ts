// The store's `retests` table: each time a PR iStack would merge had to be checked again, since the default
// branch had moved in a way that could affect it, with why. It keeps that from going on for ever, and
// tells the user afterwards. What asks for one is merges.ts. See docs/architecture.md, "Checked against the
// newest code".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `one_ways` is: an engine without it opens the store. */
export const RETESTS_TABLE = `CREATE TABLE IF NOT EXISTS retests (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    head TEXT NOT NULL,
    tip TEXT NOT NULL,
    why TEXT NOT NULL,
    theirs INTEGER NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (repo, pr, head)
  ) STRICT`;

export interface Retest extends TicketKey {
  pr: number;
  /** The ticket's run whose work it is. */
  attempt: number;
  /** The commit that had passed, whose branch GitHub was asked to bring up to date. */
  head: string;
  /** The default branch's commit it was judged against. */
  tip: string;
  /** What that branch gained, in words that go on from "it gained ". */
  why: string;
  /** Whether it is the user who merges it, whatever comes of the check. */
  theirs: boolean;
  /** When GitHub was asked (ISO). */
  at: string;
}

export interface RetestStore {
  /** Keeps one; asked again for the same commit, the first stands. */
  keepRetest(retest: Retest): void;
  /** Those of a PR, the first first. */
  retests(repo: string, pr: number): Retest[];
  /** The last of each of the repo's PRs since `at`, by PR. */
  lastRetests(repo: string, at: string): Retest[];
}

const asRetest = (row: unknown): Retest => {
  const { theirs, ...kept } = row as Omit<Retest, "theirs"> & { theirs: number };
  return { ...kept, theirs: theirs === 1 };
};

/** The store's methods for it, on its connection. */
export function retestStore(db: DatabaseSync): RetestStore {
  const keep = db.prepare(
    `INSERT OR IGNORE INTO retests (repo, pr, number, attempt, head, tip, why, theirs, at)
      VALUES (:repo, :pr, :number, :attempt, :head, :tip, :why, :theirs, :at)`,
  );
  const of = db.prepare("SELECT * FROM retests WHERE repo = :repo AND pr = :pr ORDER BY at, rowid");
  const last = db.prepare(
    `SELECT *, max(at) FROM retests WHERE repo = :repo AND at >= :at GROUP BY pr ORDER BY pr`,
  );
  return {
    keepRetest: ({ theirs, ...row }) => keep.run({ ...row, theirs: Number(theirs) }),
    retests: (repo, pr) => of.all({ repo, pr }).map(asRetest),
    lastRetests: (repo, at) =>
      last.all({ repo, at }).map((row) => {
        const { "max(at)": _, ...kept } = row as Record<string, unknown>;
        return asRetest(kept);
      }),
  };
}
