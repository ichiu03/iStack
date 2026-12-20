// The store's `reviews` table: one row per review of a ticket's PR at one head commit, keyed by
// (ticket, head). The engine's record of every verdict; the PR comment is only for people. What
// moves a ticket on a verdict is review.ts. See docs/architecture.md, "Reviewer".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import type { ReviewResult, Verdict } from "../review/result.ts";

/** Migration 6: reviews, fix runs (`fix_pr`), and the issue body's text, as synced and as approved. */
export const REVIEWS_MIGRATION = `CREATE TABLE reviews (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    pr INTEGER NOT NULL,
    adapter TEXT NOT NULL,
    verdict TEXT,
    result TEXT,
    usd REAL NOT NULL DEFAULT 0,
    comment TEXT,
    comment_id INTEGER,
    done INTEGER,
    notes TEXT NOT NULL DEFAULT '[]',
    checked_at TEXT,
    stale INTEGER NOT NULL DEFAULT 0,
    counted INTEGER NOT NULL DEFAULT 1,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    PRIMARY KEY (repo, number, head),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  ALTER TABLE attempts ADD COLUMN fix_pr INTEGER;
  ALTER TABLE bodies ADD COLUMN text TEXT;
  ALTER TABLE bodies ADD COLUMN approved_text TEXT`;

export type ReviewKey = TicketKey & { head: string };

/** A review as it is claimed: the PR's head, the run that opened or fixed it, and its owner engine. */
export interface NewReview extends ReviewKey {
  /** The ticket's latest attempt. */
  attempt: number;
  pr: number;
  adapter: string;
  owner_pid: number;
  owner_started: string;
  started_at: string;
}

export interface Review extends NewReview {
  /** Null while it runs, and for one discarded (the head moved, or the engine stopped). */
  verdict: Verdict | null;
  result: ReviewResult | null;
  /** Dollars spent on this head's reviews (API list-price equivalent), discarded ones included. */
  usd: number;
  /** The PR comment's body as rendered, and its id once it is posted. */
  comment: string | null;
  comment_id: number | null;
  /** After `ship`: what the done check last said, why (reasons, then flags), and when. */
  done: boolean | null;
  notes: string[];
  checked_at: string | null;
  /** The PR's head has moved past the commit it judged. */
  stale: boolean;
  ended_at: string | null;
}

/** How a review ended. */
export interface ReviewEnd {
  result: ReviewResult;
  comment: string;
  ended_at: string;
}

export interface ReviewStore {
  /** The ticket's last review with a verdict since it was last requeued; stale ones included. */
  latestReview(repo: string, number: number): Review | undefined;
  /** This head's review, whatever became of it. */
  review(key: ReviewKey): Review | undefined;
  /** Every review that hasn't ended, in any repo. */
  openReviews(): Review[];
  /** Records a review as started, over a discarded or stale one of the same head. */
  startReview(review: NewReview): void;
  /** Ends a review still open and owned by this engine, with its verdict; false when it isn't. */
  endReview(review: NewReview, end: ReviewEnd): boolean;
  /** Ends an open review of this owner with no verdict, keeping what it cost. */
  discardReview(review: NewReview, usd: number, at: string): void;
  setReviewComment(key: ReviewKey, id: number): void;
  setReviewDone(key: ReviewKey, done: boolean, notes: string[], at: string): void;
  /** Marks the ticket's reviews of any other commit stale: its PR's head is now `head`. */
  staleReviews(key: ReviewKey): void;
  /** The ticket's `fix` verdicts since it was last requeued. */
  fixRounds(repo: string, number: number): number;
}

type Row = Omit<Review, "result" | "done" | "notes" | "stale"> & {
  result: string | null;
  done: number | null;
  notes: string;
  stale: number;
  counted: number;
};

function asReview(row: unknown): Review | undefined {
  if (!row) return undefined;
  const { counted, ...kept } = row as Row;
  return {
    ...kept,
    result: kept.result === null ? null : (JSON.parse(kept.result) as ReviewResult),
    done: kept.done === null ? null : kept.done === 1,
    notes: JSON.parse(kept.notes) as string[],
    stale: kept.stale === 1,
  };
}

/** The store's review methods, on its connection. */
export function reviewStore(db: DatabaseSync): ReviewStore {
  const ticket = "repo = :repo AND number = :number";
  const at = `WHERE ${ticket} AND head = :head`;
  const mine = `${at} AND ended_at IS NULL AND owner_pid = :owner_pid
    AND owner_started = :owner_started`;
  const latest = db.prepare(
    `SELECT * FROM reviews WHERE ${ticket} AND verdict IS NOT NULL AND counted = 1
      ORDER BY started_at DESC, rowid DESC LIMIT 1`,
  );
  const one = db.prepare(`SELECT * FROM reviews ${at}`);
  const open = db.prepare("SELECT * FROM reviews WHERE ended_at IS NULL ORDER BY repo, number");
  const start = db.prepare(
    `INSERT INTO reviews (repo, number, head, attempt, pr, adapter, owner_pid, owner_started,
      started_at) VALUES (:repo, :number, :head, :attempt, :pr, :adapter, :owner_pid,
      :owner_started, :started_at) ON CONFLICT (repo, number, head) DO UPDATE SET
      attempt = excluded.attempt, pr = excluded.pr, adapter = excluded.adapter, verdict = NULL,
      result = NULL, comment = NULL, comment_id = NULL, done = NULL, notes = '[]',
      checked_at = NULL, stale = 0, counted = 1, owner_pid = excluded.owner_pid,
      owner_started = excluded.owner_started, started_at = excluded.started_at, ended_at = NULL`,
  );
  const end = db.prepare(
    `UPDATE reviews SET verdict = :verdict, result = :result, comment = :comment,
      adapter = :adapter, usd = usd + :usd, ended_at = :ended_at ${mine}`,
  );
  const discard = db.prepare(`UPDATE reviews SET usd = usd + :usd, ended_at = :ended_at ${mine}`);
  const posted = db.prepare(`UPDATE reviews SET comment_id = :id ${at}`);
  const checked = db.prepare(
    `UPDATE reviews SET done = :done, notes = :notes, checked_at = :checked_at ${at}`,
  );
  const stale = db.prepare(`UPDATE reviews SET stale = 1 WHERE ${ticket} AND head <> :head`);
  const fixes = db.prepare(
    `SELECT count(*) AS n FROM reviews WHERE ${ticket} AND verdict = 'fix' AND counted = 1`,
  );
  const key = ({ repo, number, head }: ReviewKey) => ({ repo, number, head });
  const owned = (review: NewReview) => ({
    ...key(review),
    owner_pid: review.owner_pid,
    owner_started: review.owner_started,
  });
  return {
    latestReview: (repo, number) => asReview(latest.get({ repo, number })),
    review: (of) => asReview(one.get(key(of))),
    openReviews: () => open.all().flatMap((row) => asReview(row) ?? []),
    startReview: (review) => start.run({ ...review }),
    endReview(review, { result, comment, ended_at }) {
      const { verdict, adapter, costUsd } = result;
      const said = { verdict, adapter, result: JSON.stringify(result), comment };
      const row = { ...owned(review), ...said, usd: costUsd ?? 0, ended_at };
      return Number(end.run(row).changes) === 1;
    },
    discardReview: (review, usd, ended_at) => discard.run({ ...owned(review), usd, ended_at }),
    setReviewComment: (of, id) => posted.run({ ...key(of), id }),
    setReviewDone: (of, done, notes, checked_at) =>
      checked.run({ ...key(of), done: Number(done), notes: JSON.stringify(notes), checked_at }),
    staleReviews: (of) => stale.run(key(of)),
    fixRounds: (repo, number) => (fixes.get({ repo, number }) as { n: number }).n,
  };
}
