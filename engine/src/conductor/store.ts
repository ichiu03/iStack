// The conductor's ticket store: SQLite through node:sqlite, on the user's machine, never in the
// repo. Rows are never deleted. Schema and states: docs/architecture.md, "Conductor".
import { createHash } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ALFRED_TABLES, type AlfredStore, alfredStore } from "../alfred/rows.ts";
import type {
  Attempt,
  Route,
  RoutedTicket,
  RunOutcome,
  Ticket,
  TicketKey,
  TicketState,
} from "../api.ts";
import { PROBLEM_TABLE, type ProblemStore, problemStore } from "../problems/rows.ts";
import { PSTACK_TABLE, type UpdateStore, updateStore } from "../pstack/rows.ts";
import type { ReviewResult } from "../review/result.ts";
import { ROUGH_TABLE, type RoughStore, roughStore } from "../rough/rows.ts";
import { AGAIN_TABLES, type AgainStore, againStore } from "./again-rows.ts";
import { AUTOPILOT_TABLES, type AutopilotStore, autopilotStore } from "./autopilot-rows.ts";
import { CATCH_UP_TABLES, type CatchUpStore, catchUpStore } from "./catch-up-rows.ts";
import { CLEANUP_TABLES, type CleanupStore, cleanupStore } from "./cleanup-rows.ts";
import { CLOUD_TABLES, type CloudStore, cloudStore } from "./cloud-rows.ts";
import { DECISIONS_TABLE, type DecisionStore, decisionStore } from "./decision-rows.ts";
import { KEPT_TABLES, type KeptStore, keptStore } from "./kept-rows.ts";
import { LOOKS_TABLE, type LookStore, lookStore } from "./look-rows.ts";
import { MERGE_FACTS_TABLE, MERGES_TABLE, type MergeStore, mergeStore } from "./merge-rows.ts";
import { NAMES_TABLE, type NameStore, nameStore } from "./name-rows.ts";
import { ONE_WAYS_TABLE, type OneWayStore, oneWayStore } from "./one-way-rows.ts";
import { OUTSIDE_TABLES, type OutsideStore, outsideStore } from "./outside-review-rows.ts";
import { PIECE_TABLES, type PieceStore, pieceStore } from "./piece-rows.ts";
import { PLAN_TABLES, type PlanStore, planStore } from "./plan-rows.ts";
import { PLANTED_TABLE, type PlantStore, plantStore } from "./planted-rows.ts";
import { QUESTIONS_TABLE, type QuestionStore, questionStore } from "./question-rows.ts";
import { RETESTS_TABLE, type RetestStore, retestStore } from "./retest-rows.ts";
import {
  CI_TABLE,
  EARLIER,
  EARLIER_ROUNDS_TABLE,
  GROUP_TABLES,
  REVIEW_BASE,
  REVIEWS_MIGRATION,
  type ReviewStore,
  reviewStore,
} from "./review-rows.ts";
import { SENT_BACK_TABLE, type SentBackStore, sentBackStore } from "./sent-back-rows.ts";
import { STARTS_TABLE, type StartStore, startStore } from "./start-rows.ts";
import { CHECKS_OFF_TABLE, type ChecksOffStore, checksOffStore } from "./switched-off-rows.ts";
import { SINCE_PICK, TASTE_TABLES, type TasteStore, tasteStore } from "./taste-rows.ts";
import { TRIVIAL_TABLE, type TrivialStore, trivialStore } from "./trivial-rows.ts";
import { UNDO_TABLES, type UndoStore, undoStore } from "./undo-rows.ts";
import { AWAITED_TABLE, type WaitStore, waitStore } from "./wait-rows.ts";

/** Where a ticket may go next. Drawn, with when each move happens, in docs/architecture.md. */
export const TRANSITIONS: Record<TicketState, readonly TicketState[]> = {
  new: ["awaiting_approval", "needs_user"],
  awaiting_approval: ["approved", "needs_user", "new", "in_review"],
  approved: ["running", "awaiting_approval"],
  running: ["in_review", "awaiting_approval", "approved", "needs_user"],
  in_review: ["merged", "awaiting_approval", "approved", "needs_user"],
  merged: ["approved", "awaiting_approval", "needs_user"],
  needs_user: ["new", "awaiting_approval", "in_review"],
};

/** Where nothing of a yes is left to use: the user has the ticket, or it is over. */
const USERS: readonly TicketState[] = ["new", "needs_user", "merged"];

/** The ticket's GitHub facts: everything sync writes. State and timestamps are the store's. */
export type TicketFacts = Omit<Ticket, "state" | "created_at" | "updated_at">;

export type Change = "added" | "updated" | "unchanged";

export type AttemptKey = TicketKey & { attempt: number };

export type RouteChange = Pick<Route, "agent" | "model" | "effort" | "reason">;

/**
 * One entry per schema version, applied in order; `PRAGMA user_version` counts those applied.
 * Later phases add entries (attempts); never edit one that has shipped.
 */
export const MIGRATIONS = [
  `CREATE TABLE tickets (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    type TEXT,
    risk TEXT,
    size TEXT,
    state TEXT NOT NULL,
    github TEXT NOT NULL,
    filed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (repo, number)
  ) STRICT`,
  // 2: phase 2's routes, one per routed ticket.
  `CREATE TABLE routes (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    agent TEXT,
    model TEXT,
    effort TEXT,
    minutes INTEGER,
    usd REAL,
    reason TEXT NOT NULL,
    routed_at TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`,
  // 3: the `complexity:` label, for effort.
  "ALTER TABLE tickets ADD COLUMN complexity TEXT",
  // 4: the labels a route was decided on, so a route pass can tell when they changed.
  "ALTER TABLE routes ADD COLUMN labels TEXT",
  // 5: phase 4's attempts, one per run, and the issue bodies the user approved. `counted` is 0
  // for failures from before a requeue; `owner_*` name the engine process supervising the run.
  `CREATE TABLE attempts (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    agent TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    usd_budget REAL NOT NULL,
    branch TEXT NOT NULL,
    worktree TEXT NOT NULL,
    log TEXT NOT NULL,
    session TEXT NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    pid INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT NOT NULL,
    reason TEXT,
    pr INTEGER,
    usd REAL NOT NULL DEFAULT 0,
    counted INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE bodies (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    hash TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    approved TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`,
  REVIEWS_MIGRATION,
  // 7: approvals that start the work, and CI's results while automatic reviews are off.
  `${STARTS_TABLE};
  ${CI_TABLE}`,
  // 8: what the engine merges by itself, and the catch-up report.
  `${MERGES_TABLE};
  ${REVIEW_BASE};
  ${CATCH_UP_TABLES}`,
];

/**
 * The outcomes that count as a failed attempt: a finished try that failed, and one out of time or money
 * with nothing new to show (FAILED). Not a crash of the agent (CRASHED), `orphaned` (the engine stopped,
 * not the run), `unstarted` (claude never ran), `stopped` (the user did), `outside` (the network, GitHub
 * or Claude's API did) nor `ticket_problem` (the ticket is at fault).
 */
export const FAILURES: readonly RunOutcome[] = ["failed", "killed"];

/** How the engine's reason for a `killed` run begins when its agent's own process crashed. */
export const CRASHED = "claude crashed (";

/**
 * Whether an attempts row counts as failed: one in FAILURES, but not a `killed` one that crashed or saved
 * new work.
 */
const FAILED = `outcome IN (${FAILURES.map((one) => `'${one}'`).join(", ")}) AND NOT (
  outcome = 'killed' AND (coalesce(reason, '') LIKE '${CRASHED}%'
    OR EXISTS (SELECT 1 FROM saved_work AS kept WHERE kept.further = 1
      AND kept.repo = attempts.repo AND kept.number = attempts.number
      AND kept.attempt = attempts.attempt)))`;

/** How long an issue body's excerpt in the approval view may be. */
const EXCERPT = 280;

/**
 * An issue body as the store keeps it: a hash, to tell a change, and its start (at most EXCERPT
 * characters, whitespace collapsed), to show.
 */
export function bodyFacts(body: string): { hash: string; excerpt: string } {
  const hash = createHash("sha256").update(body).digest("hex");
  const flat = body.replace(/\s+/g, " ").trim();
  return { hash, excerpt: flat.length > EXCERPT ? `${flat.slice(0, EXCERPT - 1)}…` : flat };
}

/** A new attempt as dispatch writes it: running, with no pid, end or cost yet. */
export type NewAttempt = Omit<Attempt, "pid" | "ended_at" | "outcome" | "reason" | "pr" | "usd">;

const NEW_ATTEMPT = [
  "repo",
  "number",
  "attempt",
  "agent",
  "model",
  "effort",
  "minutes",
  "usd_budget",
  "branch",
  "worktree",
  "log",
  "session",
  "owner_pid",
  "owner_started",
  "started_at",
  "fix_pr",
] as const;
const ATTEMPT_END = ["ended_at", "outcome", "reason", "pr", "usd"] as const;

/** Only the named fields (a missing one as null): SQLite refuses a parameter its statement doesn't use. */
function pick<T extends object, K extends keyof T>(from: T, keys: readonly K[]) {
  return Object.fromEntries(keys.map((name) => [name, from[name] ?? null])) as unknown as Record<
    K,
    string | number | null
  >;
}

/** An attempt's key alone. */
export const keyOf = ({ repo, number, attempt }: AttemptKey): AttemptKey => ({
  repo,
  number,
  attempt,
});

/** How an attempt ended. */
export type AttemptEnd = Pick<Attempt, "outcome" | "reason" | "pr" | "usd"> & { ended_at: string };

const FACTS = ["title", "type", "risk", "size", "complexity", "github", "filed_at"] as const;
/** The ticket's routing labels as one value, to compare with those its route was decided on. */
const LABELS = `(SELECT json_object('type', type, 'risk', risk, 'size', size, 'complexity',
  complexity) FROM tickets WHERE repo = :repo AND number = :number)`;
/** How long a connection waits on another's lock before failing. */
const BUSY_MS = 5000;

/** The store's file: ISTACK_DB if set, else ~/.istack/conductor.db. */
export function storePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.ISTACK_DB || join(homedir(), ".istack", "conductor.db");
}

export interface IssueBody {
  hash: string;
  excerpt: string;
  approved: string | null;
  /** Null when synced before the store kept it. */
  text: string | null;
}

/** The body the user approved: its hash, and its text (null when approved before it was kept). */
export interface ApprovedBody {
  hash: string;
  text: string | null;
}

/** The fix a review asked for, which the ticket's next run makes on the same PR. */
export interface PendingFix {
  pr: number;
  /** The PR's branch, from the attempt that opened it. */
  branch: string;
  /** The commit the review judged. */
  head: string;
  review: ReviewResult;
}

export interface TicketStore
  extends ReviewStore,
    StartStore,
    WaitStore,
    SentBackStore,
    CleanupStore,
    AlfredStore,
    NameStore,
    MergeStore,
    OneWayStore,
    LookStore,
    RetestStore,
    ChecksOffStore,
    DecisionStore,
    CatchUpStore,
    UndoStore,
    KeptStore,
    PieceStore,
    ProblemStore,
    RoughStore,
    AgainStore,
    AutopilotStore,
    PlantStore,
    UpdateStore,
    PlanStore,
    TrivialStore,
    OutsideStore,
    TasteStore,
    QuestionStore,
    CloudStore {
  /** The file it is in, which the engine's other places are beside. */
  readonly file: string;
  /** Every ticket, by repo, then number. */
  tickets(): Ticket[];
  ticket(repo: string, number: number): Ticket | undefined;
  /** Adds or updates a ticket's facts; updated_at moves only when one of them changed. */
  upsert(facts: TicketFacts, now: Date): Change;
  /**
   * Moves a ticket along `TRANSITIONS`; throws on any other move. Drops what held only where it was:
   * its queued start, CI's result on the PR it had in review, and a last look that never started; and
   * the user's yes, once the ticket is theirs again.
   */
  setState(repo: string, number: number, to: TicketState, now: Date): Ticket;
  /** Every ticket with its route, or null when it has none; ordered as `tickets()`. */
  routedTickets(): RoutedTicket[];
  /** Stores the ticket's route, decided on its labels as they are now, replacing any it had. */
  setRoute(repo: string, number: number, route: Route): void;
  /** The ticket with its route; undefined for an unknown ticket. */
  routedTicket(repo: string, number: number): RoutedTicket | undefined;
  /** Changes the user may make to a stored route; its budget, labels and time stay. */
  updateRoute(repo: string, number: number, change: RouteChange): void;
  /** Whether the ticket's type, risk, size or complexity changed since its route was decided. */
  routeIsStale(repo: string, number: number): boolean;
  clearRoute(repo: string, number: number): void;
  /** The ticket's attempts, first to last. */
  attempts(repo: string, number: number): Attempt[];
  /** The ticket's last attempt since it was last requeued. */
  lastAttempt(repo: string, number: number): Attempt | undefined;
  /** Every attempt that hasn't ended, in any repo. */
  openAttempts(): Attempt[];
  /** Records a run as started (`running`). */
  startAttempt(attempt: NewAttempt): void;
  setAttemptPid(key: AttemptKey, pid: number): void;
  setAttemptUsd(key: AttemptKey, usd: number): void;
  /** Ends an attempt that is still open; false when it had already ended. */
  endAttempt(key: AttemptKey, end: AttemptEnd): boolean;
  /**
   * Dollars of the attempts, reviews and Alfred's runs started at or after `since` (ISO), as the daily
   * limit counts them: whatever still runs at its whole budget, an attempt's being `hard` times the
   * one its brief states, or what it has spent when that is more. A review or a run of Alfred's whose
   * cost was never learned stays at its budget.
   */
  spentSince(since: string, hard?: number): number;
  /** The part of `spentSince` that isn't spent: only set aside for what still runs. */
  heldSince(since: string, hard?: number): number;
  /** The ticket's failed attempts since it was last requeued, or changed to the user's pick (SINCE_PICK). */
  failedAttempts(repo: string, number: number): number;
  /**
   * Its failed tries since then, of which `max_failed_attempts` are the most: those, and the runs whose
   * PR its checks or its review sent back, or that broke the default branch once merged. A run is one
   * failed try at most.
   */
  failedTries(repo: string, number: number): number;
  /** The runs `failedAttempts` counts, oldest first. */
  failedRuns(repo: string, number: number): Attempt[];
  /** Stops counting one run that failed, which was no try at its ticket's work. */
  forgetFailure(at: AttemptKey): void;
  /** Stops counting the ticket's failures and reviews so far: the user requeued it. */
  forgetFailures(repo: string, number: number): void;
  /** Keeps the issue's body as GitHub has it now. */
  setBody(repo: string, number: number, body: string): void;
  /** The issue's body as last synced, and the hash the user approved. */
  body(repo: string, number: number): IssueBody | undefined;
  /** Notes that the user approved the issue body as last synced. */
  approveBody(repo: string, number: number): void;
  /** The issue body the user approved, or undefined when none was. */
  approvedBody(repo: string, number: number): ApprovedBody | undefined;
  /** The fix the ticket's latest review asked for, or null when it asked for none. */
  pendingFix(repo: string, number: number): PendingFix | null;
  /** The ticket whose run opened the repo's PR `pr`. */
  ticketOfPr(repo: string, pr: number): RoutedTicket | undefined;
  /** Runs `work` in one transaction: all of it lands, or none. */
  transaction<T>(work: () => T): T;
  close(): void;
}

function schemaVersion(db: DatabaseSync): number {
  return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Applies missing migrations under the write lock, re-reading the version once it holds it. */
function migrate(db: DatabaseSync, file: string): void {
  const check = (version: number) => {
    if (version > MIGRATIONS.length) {
      throw new Error(
        `${file} has schema version ${version}; this engine knows ${MIGRATIONS.length}`,
      );
    }
  };
  const seen = schemaVersion(db);
  check(seen);
  if (seen === MIGRATIONS.length) return;
  transaction(db, () => {
    const version = schemaVersion(db);
    check(version);
    for (const migration of MIGRATIONS.slice(version)) db.exec(migration);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

/** Creates the file readable by the user only; SQLite gives its -wal and -shm files that mode. */
function privateFile(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
}

/**
 * Switches to WAL. SQLite fails the switch at once, without waiting, while another connection
 * is writing in the old journal mode (a fresh store opened by several processes at once), so
 * this retries until BUSY_MS has passed.
 */
function useWal(db: DatabaseSync): void {
  const deadline = Date.now() + BUSY_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      const busy = (((error as { errcode?: number }).errcode ?? 0) & 0xff) === 5; // SQLITE_BUSY
      if (!busy || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function connect(file: string): DatabaseSync {
  if (file !== ":memory:") privateFile(file);
  // The engine and `pnpm conductor` may both have it open: wait for each other's writes.
  const db = new DatabaseSync(file, { timeout: BUSY_MS });
  try {
    useWal(db);
    migrate(db, file);
    db.exec(ALFRED_TABLES);
    db.exec(NAMES_TABLE);
    db.exec(DECISIONS_TABLE);
    db.exec(SENT_BACK_TABLE);
    db.exec(AWAITED_TABLE);
    db.exec(KEPT_TABLES);
    db.exec(PIECE_TABLES);
    db.exec(CLEANUP_TABLES);
    db.exec(ONE_WAYS_TABLE);
    db.exec(LOOKS_TABLE);
    db.exec(RETESTS_TABLE);
    db.exec(MERGE_FACTS_TABLE);
    db.exec(CHECKS_OFF_TABLE);
    db.exec(UNDO_TABLES);
    db.exec(AGAIN_TABLES);
    db.exec(PLAN_TABLES);
    db.exec(TRIVIAL_TABLE);
    db.exec(OUTSIDE_TABLES);
    db.exec(GROUP_TABLES);
    db.exec(TASTE_TABLES);
    db.exec(QUESTIONS_TABLE);
    db.exec(PROBLEM_TABLE);
    db.exec(AUTOPILOT_TABLES);
    db.exec(ROUGH_TABLE);
    db.exec(CLOUD_TABLES);
    db.exec(PLANTED_TABLE);
    db.exec(PSTACK_TABLE);
    db.exec(EARLIER_ROUNDS_TABLE);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Opens (creating if need be) the store at `file`; `:memory:` gives a throwaway one. */
export function openStore(file: string): TicketStore {
  const db = connect(file);
  const key = "WHERE repo = :repo AND number = :number";
  const one = db.prepare(`SELECT * FROM tickets ${key}`);
  const all = db.prepare("SELECT * FROM tickets ORDER BY repo, number");
  const insert = db.prepare(
    `INSERT INTO tickets (repo, number, title, type, risk, size, complexity, state, github,
      filed_at, created_at, updated_at) VALUES (:repo, :number, :title, :type, :risk, :size,
      :complexity, 'new', :github, :filed_at, :now, :now)`,
  );
  const update = db.prepare(
    `UPDATE tickets SET title = :title, type = :type, risk = :risk, size = :size,
      complexity = :complexity, github = :github, filed_at = :filed_at, updated_at = :now ${key}`,
  );
  const move = db.prepare(`UPDATE tickets SET state = :to, updated_at = :now ${key}`);
  const routes = db.prepare("SELECT * FROM routes");
  const oneRoute = db.prepare(`SELECT * FROM routes ${key}`);
  const putRoute = db.prepare(
    `INSERT OR REPLACE INTO routes (repo, number, agent, model, effort, minutes, usd, reason,
      routed_at, labels) VALUES (:repo, :number, :agent, :model, :effort, :minutes, :usd, :reason,
      :routed_at, ${LABELS})`,
  );
  const changeRoute = db.prepare(
    `UPDATE routes SET agent = :agent, model = :model, effort = :effort, reason = :reason ${key}`,
  );
  // A route from before migration 4 has no labels, so it counts as stale.
  const stale = db.prepare(`SELECT labels IS NOT ${LABELS} AS stale FROM routes ${key}`);
  const dropRoute = db.prepare(`DELETE FROM routes ${key}`);
  const attemptKey = `${key} AND attempt = :attempt`;
  const ticketAttempts = db.prepare(`SELECT * FROM attempts ${key} ORDER BY attempt`);
  const newest = db.prepare(
    `SELECT * FROM attempts ${key} AND counted = 1 ORDER BY attempt DESC LIMIT 1`,
  );
  const open = db.prepare("SELECT * FROM attempts WHERE ended_at IS NULL ORDER BY repo, number");
  const addAttempt = db.prepare(
    `INSERT INTO attempts (repo, number, attempt, agent, model, effort, minutes, usd_budget, branch,
      worktree, log, session, owner_pid, owner_started, started_at, fix_pr, outcome) VALUES (:repo,
      :number, :attempt, :agent, :model, :effort, :minutes, :usd_budget, :branch, :worktree, :log,
      :session, :owner_pid, :owner_started, :started_at, :fix_pr, 'running')`,
  );
  const pid = db.prepare(`UPDATE attempts SET pid = :pid ${attemptKey}`);
  const spend = db.prepare(`UPDATE attempts SET usd = :usd ${attemptKey}`);
  const end = db.prepare(
    `UPDATE attempts SET ended_at = :ended_at, outcome = :outcome, reason = :reason, pr = :pr,
      usd = :usd ${attemptKey} AND ended_at IS NULL`,
  );
  const left = "max(usd_budget * :hard - usd, 0)";
  const day = db.prepare(
    `SELECT coalesce(sum(spent), 0) AS spent, coalesce(sum(held), 0) AS held FROM (
      SELECT usd AS spent, iif(ended_at IS NULL, ${left}, 0) AS held, started_at FROM attempts
      UNION ALL SELECT usd - charge - ${EARLIER}, charge, started_at FROM reviews
      UNION ALL SELECT usd, 0, started_at FROM earlier_reviews
      UNION ALL SELECT usd - charge, charge, started_at FROM planted_checks
      UNION ALL SELECT usd - charge, charge, started_at FROM pieces WHERE started_at IS NOT NULL
      UNION ALL SELECT usd, 0, started_at FROM earlier_piece_checks
      UNION ALL SELECT usd - charge, charge, started_at FROM pstack_updates
      UNION ALL SELECT iif(ended_at IS NULL, 0, usd), iif(ended_at IS NULL, usd, 0), started_at
        FROM alfred_runs) WHERE started_at >= :since`,
  );
  const daySince = (since: string, hard = 1) =>
    day.get({ since, hard }) as { spent: number; held: number };
  const failed = db.prepare(
    `SELECT * FROM attempts ${key} AND counted = 1 AND ${FAILED} AND ${SINCE_PICK}
      ORDER BY attempt`,
  );
  const forget = db.prepare(`UPDATE attempts SET counted = 0 ${key}`);
  const forgetOne = db.prepare(`UPDATE attempts SET counted = 0 ${attemptKey}`);
  const putBody = db.prepare(
    `INSERT INTO bodies (repo, number, hash, excerpt, text) VALUES (:repo, :number, :hash, :excerpt,
      :body) ON CONFLICT (repo, number) DO UPDATE SET hash = excluded.hash,
      excerpt = excluded.excerpt, text = excluded.text`,
  );
  const oneBody = db.prepare(`SELECT hash, excerpt, approved, text FROM bodies ${key}`);
  const approveBody = db.prepare(`UPDATE bodies SET approved = hash, approved_text = text ${key}`);
  const approvedBody = db.prepare(
    `SELECT approved AS hash, approved_text AS text FROM bodies ${key} AND approved IS NOT NULL`,
  );
  const prTicket = db.prepare(
    "SELECT number FROM attempts WHERE repo = :repo AND pr = :pr ORDER BY attempt DESC LIMIT 1",
  );
  const reviews = reviewStore(db);
  const starts = startStore(db);
  const catchUps = catchUpStore(db);
  const agains = againStore(db);
  const undos = undoStore(db);
  const pieces = pieceStore(db);
  const tastes = tasteStore(db);
  /** What no longer holds of a ticket that is the user's or done: its yes, and a pick still to be made. */
  const letGo = (of: TicketKey, to: TicketState) => {
    // One the engine merged may yet come back (undo.ts), and goes on by the yes it had.
    if (to !== "merged" || !undos.mayComeBack(of)) agains.dropYes(of);
    tastes.missTastes(of, null);
  };
  /** An attempts row as an Attempt: without its `counted` flag. */
  const asAttempts = (rows: unknown[]) =>
    rows.map((row) => {
      const { counted, ...attempt } = row as Attempt & { counted: number };
      return attempt;
    });
  const ticket = (repo: string, number: number) => one.get({ repo, number }) as Ticket | undefined;
  /** A routes row as a Route: without its key and the labels it was decided on. */
  const asRoute = (row: unknown): Route => {
    const { repo, number, labels, ...route } = row as Route & {
      repo: string;
      number: number;
      labels: string | null;
    };
    return route;
  };

  const attemptsOf = (repo: string, number: number) =>
    asAttempts(ticketAttempts.all({ repo, number }));
  /** Those since its last small pull request landed: with that its tries start again. */
  const failedRuns = (repo: string, number: number) => {
    const since = pieces.lastLanded({ repo, number }) ?? "";
    return asAttempts(failed.all({ repo, number })).filter(
      ({ ended_at }) => (ended_at ?? "") > since,
    );
  };
  const routedTicket = (repo: string, number: number) => {
    const found = ticket(repo, number);
    const row = oneRoute.get({ repo, number });
    return found && { ...found, route: row ? asRoute(row) : null };
  };

  return {
    ...reviews,
    ...starts,
    ...waitStore(db),
    ...sentBackStore(db),
    ...oneWayStore(db),
    ...lookStore(db),
    ...retestStore(db),
    ...checksOffStore(db),
    ...mergeStore(db),
    ...undos,
    ...catchUps,
    ...alfredStore(db),
    ...nameStore(db),
    ...decisionStore(db),
    ...keptStore(db),
    ...pieces,
    ...cleanupStore(db),
    ...problemStore(db),
    ...autopilotStore(db),
    ...roughStore(db),
    ...agains,
    ...planStore(db),
    ...trivialStore(db),
    ...outsideStore(db),
    ...tastes,
    ...questionStore(db),
    ...cloudStore(db),
    ...plantStore(db),
    ...updateStore(db),
    tickets: () => all.all() as unknown as Ticket[],
    ticket,
    upsert(facts, now) {
      const old = ticket(facts.repo, facts.number);
      if (old && FACTS.every((name) => old[name] === facts[name])) return "unchanged";
      (old ? update : insert).run({ ...facts, now: now.toISOString() });
      return old ? "updated" : "added";
    },
    setState(repo, number, to, now) {
      const old = ticket(repo, number);
      if (!old) throw new Error(`no ticket ${repo}#${number}`);
      if (!TRANSITIONS[old.state].includes(to)) {
        throw new Error(`ticket ${repo}#${number} can't move ${old.state} → ${to}`);
      }
      // First, so a crash in between loses these rather than leaving them behind.
      starts.dropStart({ repo, number });
      reviews.setCiResult({ repo, number }, null);
      if (to !== "running") agains.dropLastLook({ repo, number });
      if (USERS.includes(to)) letGo({ repo, number }, to);
      const at = now.toISOString();
      catchUps.noteMove({ repo, number, state: to, at });
      move.run({ repo, number, to, now: at });
      return ticket(repo, number) as Ticket;
    },
    routedTickets() {
      const byTicket = new Map<string, Route>();
      for (const row of routes.all() as unknown as { repo: string; number: number }[]) {
        byTicket.set(`${row.repo}#${row.number}`, asRoute(row));
      }
      return (all.all() as unknown as Ticket[]).map((t) => ({
        ...t,
        route: byTicket.get(`${t.repo}#${t.number}`) ?? null,
      }));
    },
    setRoute: (repo, number, route) => putRoute.run({ repo, number, ...route }),
    routedTicket,
    updateRoute: (repo, number, change) => changeRoute.run({ repo, number, ...change }),
    routeIsStale: (repo, number) =>
      Boolean((stale.get({ repo, number }) as { stale: number } | undefined)?.stale),
    clearRoute: (repo, number) => dropRoute.run({ repo, number }),
    attempts: attemptsOf,
    file,
    lastAttempt: (repo, number) => asAttempts(newest.all({ repo, number }))[0],
    openAttempts: () => asAttempts(open.all()),
    startAttempt: (attempt) => addAttempt.run(pick(attempt, NEW_ATTEMPT)),
    setAttemptPid: (at, value) => pid.run({ ...keyOf(at), pid: value }),
    setAttemptUsd: (at, usd) => spend.run({ ...keyOf(at), usd }),
    endAttempt: (at, how) =>
      Number(end.run({ ...keyOf(at), ...pick(how, ATTEMPT_END) }).changes) === 1,
    spentSince(since, hard) {
      const { spent, held } = daySince(since, hard);
      return spent + held;
    },
    heldSince: (since, hard) => daySince(since, hard).held,
    forgetFailure: (at) => forgetOne.run({ ...keyOf(at) }),
    failedAttempts: (repo, number) => failedRuns(repo, number).length,
    failedTries(repo, number) {
      const runs = [
        ...failedRuns(repo, number),
        ...reviews.fixesAskedOf(repo, number),
        ...undos.brokeMain({ repo, number }),
        ...pieces.refused({ repo, number }),
      ];
      return new Set(runs.map(({ attempt }) => attempt)).size;
    },
    failedRuns,
    forgetFailures(repo, number) {
      forget.run({ repo, number });
      undos.forgetUndone({ repo, number });
      reviews.forgetReviews(repo, number);
    },
    setBody: (repo, number, body) => putBody.run({ repo, number, body, ...bodyFacts(body) }),
    body: (repo, number) => oneBody.get({ repo, number }) as IssueBody | undefined,
    approveBody: (repo, number) => approveBody.run({ repo, number }),
    approvedBody: (repo, number) => approvedBody.get({ repo, number }) as ApprovedBody | undefined,
    pendingFix(repo, number) {
      const last = reviews.latestReview(repo, number);
      if (last?.verdict !== "fix" || !last.result) return null;
      const branch = attemptsOf(repo, number).find((one) => one.pr === last.pr)?.branch;
      return branch ? { pr: last.pr, branch, head: last.head, review: last.result } : null;
    },
    ticketOfPr(repo, pr) {
      const found = prTicket.get({ repo, pr }) as { number: number } | undefined;
      return found && routedTicket(repo, found.number);
    },
    transaction: (work) => transaction(db, work),
    close: () => db.close(),
  };
}

/** What `work` makes of the store at `file`, opened for it alone. */
export function inStore<T>(file: string, work: (store: TicketStore) => T): T {
  const store = openStore(file);
  try {
    return work(store);
  } finally {
    store.close();
  }
}

/** A request the conductor turns down, with the HTTP status that says why. */
export class Refusal extends Error {
  readonly status: 400 | 404 | 409 | 503;
  constructor(status: 400 | 404 | 409 | 503, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Runs `work` on the ticket inside one write transaction (`BEGIN IMMEDIATE`), if it is still in
 * state `from`; otherwise refuses, saying why. Answers the ticket as `work` left it.
 */
export function onTicket(
  store: TicketStore,
  key: TicketKey,
  from: TicketState,
  why: string,
  work: (ticket: RoutedTicket) => void,
): RoutedTicket {
  const { repo, number } = key;
  return store.transaction(() => {
    const ticket = store.routedTicket(repo, number);
    if (!ticket) throw new Refusal(404, `no ticket ${repo}#${number}`);
    if (ticket.state !== from) {
      throw new Refusal(409, `ticket ${repo}#${number} is ${ticket.state}; ${why}`);
    }
    work(ticket);
    return store.routedTicket(repo, number) as RoutedTicket;
  });
}
