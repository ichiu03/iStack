// The store's `reviews` table: one row per commit of a ticket's PR that a review was started on,
// keyed by (ticket, head); reviewing the same commit again reuses its row and adds to its dollars.
// The engine's record of every verdict; the PR comment is only for people. Beside it, what holds
// reviews up: a pause of them all (`review_pauses`) and why a ticket's waits (`review_waits`).
// What moves a ticket on a verdict is verdict.ts, and what runs reviews is reviews.ts. See
// docs/architecture.md, "Reviewer".
import type { DatabaseSync } from "node:sqlite";
import type { CiFinished, TicketKey } from "../api.ts";
import { CLASH, OUTSIDE, type ReviewResult, type Verdict } from "../review/result.ts";
import type { BeginDay } from "./day-spend.ts";
import { SINCE_PICK } from "./taste-rows.ts";

/**
 * Migration 6: reviews and what holds them up, fix runs (`fix_pr`), and the issue body's text, as
 * synced and as approved.
 */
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
    charge REAL NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    stops INTEGER NOT NULL DEFAULT 0,
    pid INTEGER,
    pid_started TEXT,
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
  CREATE TABLE review_pauses (
    repo TEXT NOT NULL PRIMARY KEY,
    why TEXT NOT NULL,
    paused_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE review_waits (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  ALTER TABLE attempts ADD COLUMN fix_pr INTEGER;
  ALTER TABLE bodies ADD COLUMN text TEXT;
  ALTER TABLE bodies ADD COLUMN approved_text TEXT`;

/**
 * In migration 7: CI's finished result on the PR of a ticket in review, noted while automatic reviews
 * are off. A ticket that leaves review loses it (store.ts's setState).
 */
export const CI_TABLE = `CREATE TABLE ci_results (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    passed INTEGER NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** In migration 8: the branch the review judged the PR against; null for one from before it. */
export const REVIEW_BASE = "ALTER TABLE reviews ADD COLUMN base TEXT";

/**
 * What a commit was sent back for before it was reviewed again: with the proof its review asked for and no new
 * commit, whose review takes the place of its row. `place` is that row's. Made when missing as a store is
 * opened, as `sent_back` is: an engine without it opens the store.
 */
export const EARLIER_ROUNDS_TABLE = `CREATE TABLE IF NOT EXISTS earlier_rounds (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    result TEXT NOT NULL,
    counted INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    place INTEGER NOT NULL,
    PRIMARY KEY (repo, number, head, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/**
 * The days on which the check of a commit was stopped at the daily limit, for one that doesn't fit in a day.
 * Made when missing as a store is opened.
 */
export const LIMITED_TABLE = `CREATE TABLE IF NOT EXISTS limited_reviews (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (repo, number, head, day)
  ) STRICT`;

/** Every `fix` verdict, also one whose commit was reviewed again since. */
export const SENT_BACK = `(SELECT repo, number, head, attempt, result, counted, started_at, ended_at,
    adapter, rowid AS place FROM reviews WHERE verdict = 'fix'
  UNION ALL SELECT repo, number, head, attempt, result, counted, started_at, ended_at, NULL, place
    FROM earlier_rounds) AS reviews`;

/**
 * Made when missing as a store is opened: what builders dispute of what a check found, a run each (dispute.ts); which
 * of those GitHub has taken as a comment on the PR; what the earlier reviews of
 * a commit that is reviewed again came to, by when each started: its row's dollars hold those too; and the
 * commits a fresh agent failed whose review is no longer in `reviews`, as one after it took its row;
 * and the last check that failed the ticket's PR, until one passes it.
 */
export const GROUP_TABLES = `CREATE TABLE IF NOT EXISTS disputes (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    head TEXT NOT NULL,
    at TEXT NOT NULL,
    review TEXT NOT NULL,
    words TEXT NOT NULL,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS said_disputes (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS earlier_reviews (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    usd REAL NOT NULL,
    started_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS failed_heads (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    base TEXT,
    PRIMARY KEY (repo, number, head)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS last_failures (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    pr INTEGER NOT NULL,
    head TEXT NOT NULL,
    at TEXT NOT NULL,
    review TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** What a `reviews` row's dollars hold of the reviews before its last one. */
export const EARLIER = `coalesce((SELECT sum(earlier.usd) FROM earlier_reviews AS earlier
    WHERE earlier.repo = reviews.repo AND earlier.number = reviews.number
    AND earlier.head = reviews.head), 0)`;

/**
 * Whether a fresh agent failed a `reviews` row's commit: neither CI's failure, a clash nor what the outside
 * reviewer asked for is any agent's word.
 */
const BY_AGENT = `verdict = 'fix' AND adapter NOT IN ('ci', '${CLASH}', '${OUTSIDE}')`;

/** Whether what a `reviews` row asked for was proof alone, handed in since with no new commit. */
const HANDED_IN = `EXISTS (SELECT 1 FROM earlier_rounds AS had WHERE had.repo = reviews.repo
    AND had.number = reviews.number AND had.head = reviews.head AND had.attempt = reviews.attempt)`;

export type ReviewKey = TicketKey & { head: string };

/** A review as it is claimed: the PR's head, the run that opened or fixed it, and its owner engine. */
export interface NewReview extends ReviewKey {
  /** The ticket's latest attempt. */
  attempt: number;
  pr: number;
  /** The branch the PR goes into: another one makes another diff, which this review didn't judge. */
  base?: string | null;
  adapter: string;
  owner_pid: number;
  owner_started: string;
  started_at: string;
}

export interface Review extends NewReview {
  /** Null for a review from before the store kept it. */
  base: string | null;
  /** Null while it runs, and for one discarded (the head moved, or the engine stopped). */
  verdict: Verdict | null;
  result: ReviewResult | null;
  /**
   * Dollars counted for this head's reviews (API list-price equivalent): what each cost, discarded
   * ones included, and what the one that runs has cost so far.
   */
  usd: number;
  /** Its reviews that ran and couldn't be recorded, since the user last asked for another. */
  failures: number;
  /** Its reviews that were running as their engine was quit or restarted, since then too. */
  stops: number;
  /** The reviewer's own process, if it has one, and when that started (processStart). */
  pid: number | null;
  pid_started: string | null;
  /** The PR comment's body as rendered, and its id once it is posted. */
  comment: string | null;
  comment_id: number | null;
  /** After `ship`: what the done check last said, why (reasons, then flags), and when. */
  done: boolean | null;
  notes: string[];
  checked_at: string | null;
  /** The PR's head has moved past the commit it judged. */
  stale: boolean;
  /** Its PR comment has been marked stale too; while reviews are off, that waits. */
  marked: boolean;
  /** False once the user requeued the ticket or asked for another review, or CI passed after all. */
  counted: boolean;
  ended_at: string | null;
}

/** What a fix run says isn't a problem, though a check found it. */
export interface Dispute {
  attempt: number;
  /** The commit that check failed, when it started (`started_at`), and what it found. */
  head: string;
  at: string;
  review: ReviewResult;
  /** The builder's own, plain (handedText). */
  words: string;
}

/** How a review ended. */
export interface ReviewEnd {
  result: ReviewResult;
  comment: string;
  /** What it cost; null when it ran and never said. */
  usd: number | null;
  ended_at: string;
}

/** A check that failed a PR, and when it started. */
export interface LastFailure extends Pick<Dispute, "head" | "at" | "review"> {
  pr: number;
}

export interface ReviewStore {
  /** The ticket's last review with a verdict since it was last requeued; stale ones included. */
  latestReview(repo: string, number: number): Review | undefined;
  /** All of those, newest first. */
  judgedReviews(repo: string, number: number): Review[];
  /** Keeps what a run disputes, in place of what it did before. */
  keepDispute(key: TicketKey, dispute: Dispute): void;
  /** What the ticket's runs dispute, first to last. */
  disputes(repo: string, number: number): Dispute[];
  /** Those that aren't on the PR yet, and that one is. */
  unsaidDisputes(repo: string, number: number): Dispute[];
  saidDispute(key: TicketKey, attempt: number): void;
  /**
   * The commits a fresh agent failed, counted or not, as a change to `base`, or to a branch the store didn't
   * keep yet. Neither CI's failures nor clashes are among them, nor is one whose proof was handed in since (reviewAnew).
   */
  failedHeads(repo: string, number: number, base: string): string[];
  /**
   * The last check by fresh agents that failed the ticket's PR, counted or not, until one passes it. Neither
   * CI's failure, a clash nor what the outside reviewer asks for.
   */
  lastFailure(repo: string, number: number): LastFailure | undefined;
  /** This head's review, whatever became of it. */
  review(key: ReviewKey): Review | undefined;
  /** Every review that hasn't ended, in any repo. */
  openReviews(): Review[];
  /**
   * Records a review as started, over a discarded or stale one of the same head, with what it has cost
   * so far already counted in its dollars. Call it inside a transaction.
   */
  startReview(review: NewReview, usd: number): void;
  /** Keeps what a review this engine runs has cost so far, at `at`. */
  setReviewSpent(review: NewReview, usd: number, at: Date): void;
  setReviewPid(key: ReviewKey, pid: number, started: string): void;
  /**
   * Ends a review still open and owned by this engine, with its verdict; false when it isn't.
   * What it cost takes the place of what it had cost so far, which stays for a null cost.
   */
  endReview(review: NewReview, end: ReviewEnd): boolean;
  /** Ends an open review of this owner with no verdict, as endReview does; false when it isn't. */
  discardReview(review: NewReview, how: Discard): boolean;
  setReviewComment(key: ReviewKey, id: number): void;
  setReviewDone(key: ReviewKey, done: boolean, notes: string[], at: string): void;
  /**
   * Marks the ticket's reviews of any other commit stale: its PR's head is now `head`. `marked` is
   * whether the PR's comment says so.
   */
  staleReviews(key: ReviewKey, marked: boolean): void;
  /**
   * The ticket's runs whose PR got a `fix` verdict since it was last requeued or sent back for another
   * review, or changed to the user's pick (SINCE_PICK); but for its clashes (`clashes`), and verdicts on a commit that isn't iStack's (isOwnCommit).
   */
  fixRounds(repo: string, number: number): number;
  /** Those runs, oldest first, each with the last such verdict on it. */
  fixesAskedOf(repo: string, number: number): { attempt: number; result: ReviewResult }[];
  /** Every review that sent the ticket's PR back, also one that no longer counts. */
  allSentBack(repo: string, number: number): ReviewResult[];
  /**
   * The runs whose PR was sent back for what others merged, not for their work: it clashes with that
   * (CLASH), or it passed its review and what it clashes with came in as iStack brought its branch up to
   * date since. Never what the outside reviewer asked for. One entry for each such verdict, since it was last requeued or sent back.
   */
  clashes(repo: string, number: number): number[];
  /**
   * Stops counting this head's review: its verdict no longer stands, nor is it a fix round. With `started_at`,
   * only while it is still that review, and not one that was asked since.
   */
  withdrawReview(key: ReviewKey & { started_at?: string }): void;
  /**
   * Has this head reviewed again, in full: its `fix` verdict no longer stands, but stays the round it was
   * (EARLIER_ROUNDS_TABLE).
   */
  reviewAnew(key: ReviewKey): void;
  /** Stops counting every review of the ticket, failures included: the user asked for that. */
  forgetReviews(repo: string, number: number): void;
  /** Why the repo's automatic reviews are paused, or undefined when they aren't. */
  reviewPause(repo: string): string | undefined;
  /** When they were paused (ISO), or undefined when they aren't. */
  reviewsPausedAt(repo: string): string | undefined;
  pauseReviews(repo: string, why: string, at: string): void;
  resumeReviews(repo: string): void;
  /** Why the ticket's review hasn't started, beyond CI not having finished; null for nothing. */
  reviewWait(repo: string, number: number): string | null;
  /** Notes that a commit's check was stopped at the daily limit on `day`; answers whether it was on `before` too. */
  limitReview(of: ReviewKey, day: string, before: string): boolean;
  setReviewWait(key: TicketKey, why: string | null): void;
  /** CI's finished result on the ticket's PR's head, as last noted; null for none. */
  ciResult(repo: string, number: number): CiFinished | null;
  setCiResult(key: TicketKey, result: CiFinished | null): void;
}

/** How a review ended without a verdict. */
export interface Discard {
  /** What it cost; null when it ran and never said. */
  usd: number | null;
  /** The reviewer ran, and the engine couldn't keep or act on what came of it. */
  failed: boolean;
  /** The reviewer ran until its engine was stopped. */
  stopped: boolean;
  ended_at: string;
}

type Row = Omit<Review, "result" | "done" | "notes" | "stale" | "marked" | "counted"> & {
  result: string | null;
  done: number | null;
  notes: string;
  /** 2 for one whose PR comment isn't marked yet. */
  stale: number;
  counted: number;
  /** Of its dollars, those of the review that runs now. */
  charge: number;
};

function asReview(row: unknown): Review | undefined {
  if (!row) return undefined;
  const { counted, charge, ...kept } = row as Row;
  return {
    ...kept,
    result: kept.result === null ? null : (JSON.parse(kept.result) as ReviewResult),
    done: kept.done === null ? null : kept.done === 1,
    notes: JSON.parse(kept.notes) as string[],
    stale: kept.stale !== 0,
    marked: kept.stale === 1,
    counted: counted === 1,
  };
}

/** The store's review methods, on its connection. */
export function reviewStore(db: DatabaseSync, beginDay: BeginDay): ReviewStore {
  const ticket = "repo = :repo AND number = :number";
  const at = `WHERE ${ticket} AND head = :head`;
  const mine = `${at} AND ended_at IS NULL AND owner_pid = :owner_pid
    AND owner_started = :owner_started`;
  const latest = db.prepare(
    `SELECT * FROM reviews WHERE ${ticket} AND verdict IS NOT NULL AND counted = 1
      ORDER BY started_at DESC, rowid DESC`,
  );
  const dispute = db.prepare(
    "INSERT OR REPLACE INTO disputes VALUES (:repo, :number, :attempt, :head, :at, :review, :words)",
  );
  const disputed = db.prepare(
    `SELECT attempt, head, at, review, words FROM disputes WHERE ${ticket} ORDER BY attempt`,
  );
  const said = db.prepare(`SELECT attempt FROM said_disputes WHERE ${ticket}`);
  const say = db.prepare("INSERT OR IGNORE INTO said_disputes VALUES (:repo, :number, :attempt)");
  const disputes = (repo: string, number: number) =>
    (disputed.all({ repo, number }) as unknown as (Dispute & { review: string })[]).map((row) => ({
      ...row,
      review: JSON.parse(row.review) as ReviewResult,
    }));
  const one = db.prepare(`SELECT * FROM reviews ${at}`);
  const open = db.prepare("SELECT * FROM reviews WHERE ended_at IS NULL ORDER BY repo, number");
  const start = db.prepare(
    `INSERT INTO reviews (repo, number, head, attempt, pr, base, adapter, owner_pid, owner_started,
      started_at, usd, charge) VALUES (:repo, :number, :head, :attempt, :pr, :base, :adapter, :owner_pid,
      :owner_started, :started_at, :charge, :charge) ON CONFLICT (repo, number, head) DO UPDATE SET
      attempt = excluded.attempt, pr = excluded.pr, base = excluded.base,
      adapter = excluded.adapter, verdict = NULL,
      result = NULL, comment = NULL, comment_id = NULL, done = NULL, notes = '[]',
      checked_at = NULL, stale = 0, counted = 1, owner_pid = excluded.owner_pid,
      owner_started = excluded.owner_started, started_at = excluded.started_at, ended_at = NULL,
      pid = NULL, pid_started = NULL, usd = usd + excluded.charge, charge = excluded.charge`,
  );
  const cost = "usd = usd - charge + coalesce(:usd, charge), charge = 0";
  const spent = db.prepare(`UPDATE reviews SET usd = usd - charge + :usd, charge = :usd ${mine}`);
  const keepEarlier = db.prepare(
    `INSERT INTO earlier_reviews SELECT repo, number, head, usd - ${EARLIER}, started_at
      FROM reviews ${at}`,
  );
  const failedOne = `FROM reviews ${at} AND ${BY_AGENT} AND NOT ${HANDED_IN}`;
  const keepFailed = db.prepare(
    `INSERT OR REPLACE INTO failed_heads SELECT repo, number, head, base ${failedOne}`,
  );
  const failed = db.prepare(
    `SELECT head FROM (SELECT head, base FROM reviews
        WHERE ${ticket} AND ${BY_AGENT} AND NOT ${HANDED_IN}
      UNION SELECT head, base FROM failed_heads WHERE ${ticket})
      WHERE base IS NULL OR base = :base`,
  );
  const end = db.prepare(
    `UPDATE reviews SET verdict = :verdict, result = :result, comment = :comment,
      adapter = :adapter, ${cost}, ended_at = :ended_at ${mine}`,
  );
  const keepFailure = db.prepare(
    "INSERT OR REPLACE INTO last_failures VALUES (:repo, :number, :pr, :head, :at, :review)",
  );
  const failure = db.prepare(`SELECT pr, head, at, review FROM last_failures WHERE ${ticket}`);
  const dropFailure = db.prepare(`DELETE FROM last_failures WHERE ${ticket}`);
  const noteFailure = ({ pr, started_at: at, ...of }: NewReview, result: ReviewResult) => {
    if (["ci", CLASH, OUTSIDE].includes(result.adapter)) return;
    const { repo, number, head } = of;
    if (result.verdict === "ship") dropFailure.run({ repo, number });
    if (result.verdict !== "fix") return;
    keepFailure.run({ repo, number, pr, head, at, review: JSON.stringify(result) });
  };
  const discard = db.prepare(
    `UPDATE reviews SET ${cost}, failures = failures + :failed,
      stops = stops + :stopped, ended_at = :ended_at ${mine}`,
  );
  const ran = db.prepare(
    `UPDATE reviews SET pid = :pid, pid_started = :started ${at} AND ended_at IS NULL`,
  );
  const withdraw = db.prepare(
    `UPDATE reviews SET counted = 0 ${at} AND started_at = coalesce(:started_at, started_at)`,
  );
  const forget = db.prepare(
    `UPDATE reviews SET counted = 0, failures = 0, stops = 0 WHERE ${ticket}`,
  );
  const forgetEarlier = db.prepare(`UPDATE earlier_rounds SET counted = 0 WHERE ${ticket}`);
  const limited = db.prepare(
    "INSERT OR IGNORE INTO limited_reviews VALUES (:repo, :number, :head, :day)",
  );
  const wasLimited = db.prepare(`SELECT 1 FROM limited_reviews ${at} AND day = :day`);
  const forgetLimited = db.prepare(`DELETE FROM limited_reviews WHERE ${ticket}`);
  const forgetRisks = db.prepare(`DELETE FROM risk_checks WHERE ${ticket}`);
  const keepRound = db.prepare(
    `INSERT OR REPLACE INTO earlier_rounds (repo, number, head, attempt, result, started_at, ended_at, place)
      SELECT repo, number, head, attempt, result, started_at, ended_at, rowid FROM reviews
      ${at} AND verdict = 'fix' AND counted = 1`,
  );
  const anew = db.prepare(`UPDATE reviews SET counted = 0, failures = 0, stops = 0 ${at}`);
  const pause = db.prepare("SELECT why, paused_at FROM review_pauses WHERE repo = :repo");
  const putPause = db.prepare("INSERT OR REPLACE INTO review_pauses VALUES (:repo, :why, :at)");
  const dropPause = db.prepare("DELETE FROM review_pauses WHERE repo = :repo");
  const wait = db.prepare(`SELECT why FROM review_waits WHERE ${ticket}`);
  const putWait = db.prepare("INSERT OR REPLACE INTO review_waits VALUES (:repo, :number, :why)");
  const dropWait = db.prepare(`DELETE FROM review_waits WHERE ${ticket}`);
  const ci = db.prepare(`SELECT head, passed FROM ci_results WHERE ${ticket}`);
  const putCi = db.prepare(
    "INSERT OR REPLACE INTO ci_results VALUES (:repo, :number, :head, :passed)",
  );
  const dropCi = db.prepare(`DELETE FROM ci_results WHERE ${ticket}`);
  const why = (row: unknown) => (row as { why: string } | undefined)?.why;
  const posted = db.prepare(`UPDATE reviews SET comment_id = :id ${at}`);
  const checked = db.prepare(
    `UPDATE reviews SET done = :done, notes = :notes, checked_at = :checked_at ${at}`,
  );
  const stale = db.prepare(
    `UPDATE reviews SET stale = :stale WHERE ${ticket} AND head <> :head AND stale <> 1`,
  );
  // What the outside reviewer asks for comes after a pass each time, and is about the work itself.
  const clashed = `(adapter IS '${CLASH}' OR json_extract(result, '$.adapter') IS NOT '${OUTSIDE}' AND EXISTS (SELECT 1 FROM reviews AS before WHERE before.repo = reviews.repo
    AND before.number = reviews.number AND before.attempt = reviews.attempt AND before.counted = 1
    AND before.verdict = 'ship' AND before.started_at < reviews.started_at))`;
  const asked = `FROM ${SENT_BACK} WHERE ${ticket} AND counted = 1
    AND EXISTS (SELECT 1 FROM own_commits AS own WHERE own.repo = reviews.repo
      AND own.number = reviews.number AND own.sha = reviews.head)`;
  const sentBack = `${asked} AND NOT ${clashed} AND ${SINCE_PICK}`;
  const fixes = db.prepare(`SELECT count(DISTINCT attempt) AS n ${sentBack}`);
  const askedOf = db.prepare(
    `SELECT attempt, result, max(place) AS last ${sentBack} GROUP BY attempt
      ORDER BY attempt`,
  );
  const everSentBack = db.prepare(
    `SELECT result FROM ${SENT_BACK} WHERE ${ticket} ORDER BY place, started_at`,
  );
  const clashes = db.prepare(`SELECT attempt ${asked} AND ${clashed} ORDER BY place, started_at`);
  const key = ({ repo, number, head }: ReviewKey) => ({ repo, number, head });
  const owned = (review: NewReview) => ({
    ...key(review),
    owner_pid: review.owner_pid,
    owner_started: review.owner_started,
  });
  return {
    latestReview: (repo, number) => asReview(latest.get({ repo, number })),
    judgedReviews: (repo, number) =>
      latest.all({ repo, number }).flatMap((row) => asReview(row) ?? []),
    keepDispute: ({ repo, number }, { review, ...one }) =>
      dispute.run({ repo, number, ...one, review: JSON.stringify(review) }),
    disputes,
    unsaidDisputes(repo, number) {
      const had = new Set(said.all({ repo, number }).map((row) => row.attempt));
      return disputes(repo, number).filter(({ attempt }) => !had.has(attempt));
    },
    saidDispute: ({ repo, number }, attempt) => say.run({ repo, number, attempt }),
    failedHeads: (repo, number, base) =>
      (failed.all({ repo, number, base }) as { head: string }[]).map(({ head }) => head),
    lastFailure(repo, number) {
      const row = failure.get({ repo, number }) as (LastFailure & { review: string }) | undefined;
      return row && { ...row, review: JSON.parse(row.review) as ReviewResult };
    },
    review: (of) => asReview(one.get(key(of))),
    openReviews: () => open.all().flatMap((row) => asReview(row) ?? []),
    startReview(review, usd) {
      keepEarlier.run(key(review));
      keepFailed.run(key(review));
      start.run({ ...review, base: review.base ?? null, charge: usd });
    },
    setReviewSpent(review, usd, at) {
      beginDay(at);
      spent.run({ ...owned(review), usd });
    },
    setReviewPid: (of, pid, started) => ran.run({ ...key(of), pid, started }),
    endReview(review, { result, comment, usd, ended_at }) {
      const { verdict, adapter } = result;
      const said = { verdict, adapter, result: JSON.stringify(result), comment };
      const row = { ...owned(review), ...said, usd, ended_at };
      beginDay(new Date(ended_at));
      const kept = Number(end.run(row).changes) === 1;
      if (kept) noteFailure(review, result);
      return kept;
    },
    discardReview(review, { usd, failed, stopped, ended_at }) {
      const how = { usd, failed: Number(failed), stopped: Number(stopped), ended_at };
      beginDay(new Date(ended_at));
      return Number(discard.run({ ...owned(review), ...how }).changes) === 1;
    },
    setReviewComment: (of, id) => posted.run({ ...key(of), id }),
    setReviewDone: (of, done, notes, checked_at) =>
      checked.run({ ...key(of), done: Number(done), notes: JSON.stringify(notes), checked_at }),
    staleReviews: (of, marked) => stale.run({ ...key(of), stale: marked ? 1 : 2 }),
    fixRounds: (repo, number) => (fixes.get({ repo, number }) as { n: number }).n,
    allSentBack: (repo, number) =>
      everSentBack
        .all({ repo, number })
        .map((row) => JSON.parse((row as { result: string }).result) as ReviewResult),
    fixesAskedOf: (repo, number) =>
      (askedOf.all({ repo, number }) as { attempt: number; result: string }[]).map((row) => ({
        attempt: row.attempt,
        result: JSON.parse(row.result) as ReviewResult,
      })),
    clashes: (repo, number) =>
      (clashes.all({ repo, number }) as { attempt: number }[]).map(({ attempt }) => attempt),
    limitReview(of, day, before) {
      limited.run({ ...key(of), day });
      return wasLimited.get({ ...key(of), day: before }) !== undefined;
    },
    withdrawReview: (of) => withdraw.run({ ...key(of), started_at: of.started_at ?? null }),
    reviewAnew(of) {
      keepRound.run(key(of));
      anew.run(key(of));
    },
    forgetReviews(repo, number) {
      forget.run({ repo, number });
      forgetEarlier.run({ repo, number });
      forgetRisks.run({ repo, number });
      forgetLimited.run({ repo, number });
    },
    reviewPause: (repo) => why(pause.get({ repo })),
    reviewsPausedAt: (repo) =>
      (pause.get({ repo }) as { paused_at: string } | undefined)?.paused_at,
    pauseReviews: (repo, reason, when) => putPause.run({ repo, why: reason, at: when }),
    resumeReviews: (repo) => dropPause.run({ repo }),
    reviewWait: (repo, number) => why(wait.get({ repo, number })) ?? null,
    setReviewWait({ repo, number }, reason) {
      if (reason === null) dropWait.run({ repo, number });
      else putWait.run({ repo, number, why: reason });
    },
    ciResult(repo, number) {
      const row = ci.get({ repo, number }) as { head: string; passed: number } | undefined;
      return row ? { head: row.head, passed: row.passed === 1 } : null;
    },
    setCiResult({ repo, number }, result) {
      if (result === null) dropCi.run({ repo, number });
      else putCi.run({ repo, number, head: result.head, passed: Number(result.passed) });
    },
  };
}
