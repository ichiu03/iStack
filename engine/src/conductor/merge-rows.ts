// The store's `merges` table: one row per PR the engine looked at to merge by itself, with why it
// hasn't or, once it has, what it went by. It is what keeps a PR from being merged twice: a merge is
// written down as `merging` before GitHub is asked, and only GitHub's own answer ends that. What
// merges is merges.ts. See docs/architecture.md, "Merging by itself".
import type { DatabaseSync } from "node:sqlite";
import type { MergeProof, TicketKey } from "../api.ts";

/** In migration 8. */
export const MERGES_TABLE = `CREATE TABLE merges (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    state TEXT NOT NULL,
    why TEXT,
    tries INTEGER NOT NULL,
    next_at TEXT NOT NULL,
    claimed_at TEXT,
    proof TEXT,
    PRIMARY KEY (repo, pr),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

export interface MergeRow extends TicketKey {
  pr: number;
  /** The reviewed commit it is about. */
  head: string;
  /**
   * `waiting`: not merged, for `why`. `merging`: GitHub was asked and hasn't been seen to answer;
   * nobody asks again until it has. `merged`: by the engine, for good.
   */
  state: "waiting" | "merging" | "merged";
  /** In plain words. */
  why: string | null;
  /** How often GitHub refused to merge this commit. */
  tries: number;
  /** When to look at it again (ISO). */
  next_at: string;
  /**
   * When GitHub was asked. On one that is `waiting`, set only while `why` is what came of that: why
   * GitHub didn't merge it, not why it wasn't asked.
   */
  claimed_at: string | null;
  proof: MergeProof | null;
}

export interface MergeStore {
  merge(repo: string, pr: number): MergeRow | undefined;
  /** The repo's PRs whose merge GitHub was asked for, with no answer seen yet. */
  openMerges(repo: string): MergeRow[];
  /** Whether another of the repo's PRs may have gone in since `at`: GitHub was asked then, or hasn't answered. */
  mergingSince(repo: string, pr: number, at: string): boolean;
  /** Writes a PR's row, over the one it had. Callers decide in a transaction. */
  putMerge(row: MergeRow): void;
  dropMerge(repo: string, pr: number): void;
}

const asMerge = (row: unknown): MergeRow => {
  const { proof, ...kept } = row as Omit<MergeRow, "proof"> & { proof: string | null };
  return { ...kept, proof: proof === null ? null : (JSON.parse(proof) as MergeProof) };
};

/** The store's merge methods, on its connection. */
export function mergeStore(db: DatabaseSync): MergeStore {
  const one = db.prepare("SELECT * FROM merges WHERE repo = :repo AND pr = :pr");
  const open = db.prepare(
    "SELECT * FROM merges WHERE repo = :repo AND state = 'merging' ORDER BY claimed_at",
  );
  const since = db.prepare(
    `SELECT 1 FROM merges WHERE repo = :repo AND pr <> :pr
      AND (state = 'merging' OR claimed_at >= :at)`,
  );
  const put = db.prepare(
    `INSERT OR REPLACE INTO merges (repo, pr, number, head, state, why, tries, next_at, claimed_at,
      proof) VALUES (:repo, :pr, :number, :head, :state, :why, :tries, :next_at, :claimed_at, :proof)`,
  );
  const drop = db.prepare("DELETE FROM merges WHERE repo = :repo AND pr = :pr");
  return {
    merge(repo, pr) {
      const row = one.get({ repo, pr });
      return row && asMerge(row);
    },
    openMerges: (repo) => open.all({ repo }).map(asMerge),
    mergingSince: (repo, pr, at) => since.get({ repo, pr, at }) !== undefined,
    putMerge: ({ proof, ...row }) => put.run({ ...row, proof: proof && JSON.stringify(proof) }),
    dropMerge: (repo, pr) => drop.run({ repo, pr }),
  };
}
