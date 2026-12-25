// Alfred's tables in the conductor's store: his requests, one row each (the last one is the current
// one), and his runs of claude with what each cost, which count toward the daily cap (spentSince) and
// nowhere else: they are no ticket's, and never in the ledger. See docs/architecture.md, "Alfred".
import type { DatabaseSync } from "node:sqlite";
import type { AlfredMessage, AlfredPhase, AlfredQuestion } from "../api.ts";
import type { BeginDay } from "../conductor/day-spend.ts";
import type { TicketLabels } from "../gh.ts";
import {
  CORRECTIONS_TABLE,
  type Correction,
  type CorrectionStore,
  correctionStore,
} from "./correction-rows.ts";

/**
 * Made when missing, each time a store is opened, and not one of its numbered migrations: they only
 * add, so an engine without Alfred still opens the store.
 */
export const ALFRED_TABLES = `CREATE TABLE IF NOT EXISTS alfred_requests (
    id TEXT NOT NULL PRIMARY KEY,
    repo TEXT NOT NULL,
    phase TEXT NOT NULL,
    data TEXT NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS alfred_runs (
    id INTEGER PRIMARY KEY,
    request TEXT NOT NULL,
    usd REAL NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
  ) STRICT;
  ${CORRECTIONS_TABLE}`;

/** A ticket as Alfred drafted it; `#T<NN>` in its body names another draft of the request. */
export interface Draft {
  title: string;
  body: string;
  /** What becomes its `type:` label, which its text doesn't say; none in the format before this one. */
  type?: string;
}

/** What an issue's `type:`, `risk:`, `size:` and `complexity:` labels say, each null when missing. */
export type Labels = TicketLabels & { complexity: string | null };

/** The issue a request revises, as it was when Alfred last read it. */
export interface Base extends Draft {
  number: number;
  labels: Labels;
}

/** What a request holds besides its phase, as JSON in its row. */
export interface RequestData {
  messages: AlfredMessage[];
  question: AlfredQuestion | null;
  /** His last drafts, kept while he changes them. */
  drafts: Draft[];
  /** How many of `messages` led to those drafts, his own included; what follows asks to change them. */
  drafted: number;
  /** The number of the ticket to change; null for new ones. */
  revises: number | null;
  /** Null until he has read that ticket's issue. */
  base: Base | null;
  /** The issue of each draft filed so far, by its place in `drafts` ("01"). */
  filed: Record<string, number>;
  /** How often filing was started: after the first, GitHub is asked what is there already. */
  tries: number;
  error: string | null;
  public_repo: boolean;
  /** How long he has worked on it, in milliseconds. */
  ms: number;
  /** The piece of work under way, so one that ended late changes nothing. */
  work: string | null;
  /** Its process, and when that started (processStart), for the next engine to stop. */
  pid: number | null;
  pid_started: string | null;
  /** The private temp folder of its work, until it is removed: the next engine removes one left. */
  dir: string | null;
  /**
   * The commit whose files `dir` keeps while his question waits, for his next answer; null when it
   * keeps none, and missing in a row from before this.
   */
  copy?: string | null;
  /** The corrections made in it, and in a ticket for the log or a check those that waited, with their id; missing in older rows. */
  mistakes?: (Correction & { id?: number })[];
  /** The repo keeps a log of its mistakes, by what was read of it for the drafts. */
  logs?: boolean;
  /** It is only the log's ticket, whose draft the engine makes from `mistakes`. */
  log?: boolean;
  /** The user asked for a log's ticket beside its own drafts: it comes once these are filed. */
  log_next?: boolean;
  /** The kept corrections the user told him to drop. */
  dropped?: number[];
  /** The kept corrections its check's ticket is about; it writes the rows of those in `mistakes`. */
  adds?: number[];
  /** The rough versions and measurements he had made for it, by id (engine/src/rough). */
  roughs?: string[];
  /** Which of the check's two cases have their row in the log already, or in an open ticket. */
  fills?: number[];
  /** The request that was filed just before the engine opened this one. */
  after?: { request: string; revises: number | null; filed: number[] };
}

export interface AlfredRequest extends RequestData {
  id: string;
  repo: string;
  phase: Exclude<AlfredPhase, "idle">;
  /** The engine working on it. */
  owner_pid: number;
  owner_started: string;
}

/** Dollars of a request's runs of claude that have ended, and how many runs it had in all. */
export interface AlfredSpend {
  usd: number;
  runs: number;
}

export interface AlfredStore extends CorrectionStore {
  /** The repo's last request. */
  alfredRequest(repo: string): AlfredRequest | undefined;
  putAlfredRequest(request: AlfredRequest, at: string): void;
  alfredSpend(request: string): AlfredSpend;
  /** Records a run of claude as started, with what it has cost so far. */
  startAlfredRun(request: string, usd: number, at: string): number;
  /** Keeps what a run has cost so far, at `at`. */
  setAlfredSpent(run: number, usd: number, at: string): void;
  /** Ends a run; what it cost takes the place of what it had cost so far, which a null cost leaves. */
  endAlfredRun(run: number, usd: number | null, at: string): void;
  /** Ends the runs an engine that is gone left open, each at what it had cost so far. */
  endAlfredRuns(request: string, at: string): void;
}

/** The store's methods for Alfred, on its connection. */
export function alfredStore(db: DatabaseSync, beginDay: BeginDay): AlfredStore {
  const last = db.prepare(
    "SELECT * FROM alfred_requests WHERE repo = :repo ORDER BY rowid DESC LIMIT 1",
  );
  const put = db.prepare(
    `INSERT INTO alfred_requests (id, repo, phase, data, owner_pid, owner_started, updated_at)
      VALUES (:id, :repo, :phase, :data, :owner_pid, :owner_started, :at) ON CONFLICT (id) DO UPDATE
      SET phase = excluded.phase, data = excluded.data, owner_pid = excluded.owner_pid,
      owner_started = excluded.owner_started, updated_at = excluded.updated_at`,
  );
  const spend = db.prepare(
    `SELECT count(*) AS runs, coalesce(sum(CASE WHEN ended_at IS NULL THEN 0 ELSE usd END), 0) AS usd
      FROM alfred_runs WHERE request = :request`,
  );
  const start = db.prepare(
    "INSERT INTO alfred_runs (request, usd, started_at) VALUES (:request, :usd, :at)",
  );
  const spent = db.prepare(
    "UPDATE alfred_runs SET usd = :usd WHERE id = :run AND ended_at IS NULL",
  );
  const end = db.prepare(
    "UPDATE alfred_runs SET usd = coalesce(:usd, usd), ended_at = :at WHERE id = :run",
  );
  const endAll = db.prepare(
    "UPDATE alfred_runs SET ended_at = :at WHERE request = :request AND ended_at IS NULL",
  );
  return {
    ...correctionStore(db),
    alfredRequest(repo) {
      const row = last.get({ repo }) as (AlfredRequest & { data: string }) | undefined;
      if (!row) return undefined;
      const { id, phase, data, owner_pid, owner_started } = row;
      return { id, repo, phase, owner_pid, owner_started, ...(JSON.parse(data) as RequestData) };
    },
    putAlfredRequest({ id, repo, phase, owner_pid, owner_started, ...data }, at) {
      put.run({ id, repo, phase, owner_pid, owner_started, at, data: JSON.stringify(data) });
    },
    alfredSpend: (request) => ({ ...(spend.get({ request }) as unknown as AlfredSpend) }),
    startAlfredRun: (request, usd, at) => Number(start.run({ request, usd, at }).lastInsertRowid),
    setAlfredSpent(run, usd, at) {
      beginDay(new Date(at));
      spent.run({ run, usd });
    },
    endAlfredRun(run, usd, at) {
      beginDay(new Date(at));
      end.run({ run, usd, at });
    },
    endAlfredRuns: (request, at) => endAll.run({ request, at }),
  };
}
