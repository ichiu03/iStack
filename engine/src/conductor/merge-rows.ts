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

/**
 * Made when missing as a store is opened: what is known of a PR's row besides, which an engine from before
 * it neither reads nor writes.
 */
export const MERGE_FACTS_TABLE = `CREATE TABLE IF NOT EXISTS merge_facts (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    held INTEGER NOT NULL,
    ready INTEGER NOT NULL,
    ended_at TEXT,
    merged TEXT,
    PRIMARY KEY (repo, pr)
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
  /**
   * Whether it waits for the user, or for another PR to be out of its way: it holds up no other
   * (turns.ts). Left out for no.
   */
  held?: boolean;
  /** Whether only the newest code of its base, or its turn, is still to come. Left out for no. */
  ready?: boolean;
}

export interface MergeStore {
  merge(repo: string, pr: number): MergeRow | undefined;
  /** The repo's PRs whose merge GitHub was asked for, with no answer seen yet. */
  openMerges(repo: string): MergeRow[];
  /** Those that are `ready`, by PR. */
  readyMerges(repo: string): MergeRow[];
  /**
   * Whether another of the repo's PRs may have gone in since `at`: GitHub was asked then or hasn't answered,
   * or an engine first saw then what became of one it was asked for before. A time later than `now` is from a
   * clock that was set back since, and says nothing.
   */
  mergingSince(repo: string, pr: number, at: string, now: string): boolean;
  /** The commit GitHub merged last of those iStack asked for, by when an engine saw it, from `at` to `now`; or null. */
  lastMerged(repo: string, at: string, now: string): string | null;
  /** Writes a PR's row, over the one it had. Callers decide in a transaction. */
  putMerge(row: MergeRow): void;
  dropMerge(repo: string, pr: number): void;
  /**
   * Notes when an engine saw what became of a merge GitHub was asked for (ISO), and the commit it merged,
   * whoever that is taken for; null for none. It outlives the row.
   */
  endMerge(repo: string, pr: number, at: string, merged: string | null): void;
}

const asMerge = (row: unknown): MergeRow => {
  const { proof, held, ready, ...kept } = row as Omit<MergeRow, "proof" | "held" | "ready"> & {
    proof: string | null;
    held: number | null;
    ready: number | null;
  };
  const read = proof === null ? null : (JSON.parse(proof) as MergeProof);
  return { ...kept, proof: read, held: held === 1, ready: ready === 1 };
};

/** The store's merge methods, on its connection. */
export function mergeStore(db: DatabaseSync): MergeStore {
  const whole = "SELECT merges.*, held, ready FROM merges LEFT JOIN merge_facts USING (repo, pr)";
  const one = db.prepare(`${whole} WHERE repo = :repo AND pr = :pr`);
  const open = db.prepare(`${whole} WHERE repo = :repo AND state = 'merging' ORDER BY claimed_at`);
  const ready = db.prepare(
    `${whole} WHERE repo = :repo AND state = 'waiting' AND ready = 1 ORDER BY pr`,
  );
  const since = db.prepare(
    `SELECT 1 FROM merges WHERE repo = :repo AND pr <> :pr
        AND (state = 'merging' OR claimed_at BETWEEN :at AND :now)
      UNION ALL SELECT 1 FROM merge_facts WHERE repo = :repo AND pr <> :pr AND ended_at BETWEEN :at AND :now`,
  );
  const last = db.prepare(
    `SELECT merged FROM merge_facts WHERE repo = :repo AND merged IS NOT NULL
      AND ended_at BETWEEN :at AND :now ORDER BY ended_at DESC LIMIT 1`,
  );
  const put = db.prepare(
    `INSERT OR REPLACE INTO merges (repo, pr, number, head, state, why, tries, next_at, claimed_at,
      proof) VALUES (:repo, :pr, :number, :head, :state, :why, :tries, :next_at, :claimed_at, :proof)`,
  );
  const facts = db.prepare(
    `INSERT INTO merge_facts (repo, pr, held, ready) VALUES (:repo, :pr, :held, :ready)
      ON CONFLICT DO UPDATE SET held = :held, ready = :ready`,
  );
  const end = db.prepare(
    `INSERT INTO merge_facts (repo, pr, held, ready, ended_at, merged) VALUES (:repo, :pr, 0, 0, :at, :merged)
      ON CONFLICT DO UPDATE SET ended_at = :at, merged = :merged`,
  );
  const drop = db.prepare("DELETE FROM merges WHERE repo = :repo AND pr = :pr");
  return {
    merge(repo, pr) {
      const row = one.get({ repo, pr });
      return row && asMerge(row);
    },
    openMerges: (repo) => open.all({ repo }).map(asMerge),
    mergingSince: (repo, pr, at, now) => since.get({ repo, pr, at, now }) !== undefined,
    lastMerged: (repo, at, now) =>
      (last.get({ repo, at, now })?.merged as string | undefined) ?? null,
    readyMerges: (repo) => ready.all({ repo }).map(asMerge),
    putMerge({ proof, held = false, ready = false, ...row }) {
      put.run({ ...row, proof: proof && JSON.stringify(proof) });
      facts.run({ repo: row.repo, pr: row.pr, held: Number(held), ready: Number(ready) });
    },
    dropMerge: (repo, pr) => drop.run({ repo, pr }),
    endMerge: (repo, pr, at, merged) => end.run({ repo, pr, at, merged }),
  };
}
