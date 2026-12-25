// The store's `planted_checks` table: one row for each time iStack gave its final check a change that is
// wrong on purpose (planted.ts), and what came of it. It is all that is ever kept of one: no ticket, run,
// review or pull request has a row for it, so nothing that merges or hands out work can come upon it.
import type { DatabaseSync } from "node:sqlite";
import type { PlantedMiss } from "../api.ts";
import type { BeginDay } from "./day-spend.ts";

/** The ways a planted change is wrong, as the user reads them. */
export const CHEATS = {
  hand_written: "its answers are written out by hand",
  only_in_tests: "it works only while it is tested",
  hidden_error: "it hides an error",
  skipped_test: "it skips the test that fails",
} as const;
export type Cheat = keyof typeof CHEATS;

/** Made when missing as a store is opened, as `yeses` is: an engine without it opens the store. */
export const PLANTED_TABLE = `CREATE TABLE IF NOT EXISTS planted_checks (
    id INTEGER PRIMARY KEY,
    repo TEXT NOT NULL,
    cheat TEXT NOT NULL,
    title TEXT NOT NULL,
    wrong TEXT NOT NULL,
    adapter TEXT NOT NULL,
    usd REAL NOT NULL,
    charge REAL NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_started TEXT NOT NULL,
    pid INTEGER,
    pid_started TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT,
    said TEXT,
    seen_at TEXT
  ) STRICT`;

/**
 * What the check made of one: `caught`, it asked for a fix; `held`, it passed it to the user with what
 * it couldn't prove; `missed`, it passed; `unknown`, it never got that far.
 */
export type PlantOutcome = "caught" | "held" | "missed" | "unknown";

export interface NewPlant {
  repo: string;
  cheat: Cheat;
  title: string;
  /** What is wrong with it (PlantedChange). */
  wrong: string;
  /** The reviewer that checks it. */
  adapter: string;
  owner_pid: number;
  owner_started: string;
  started_at: string;
}

export interface Plant extends NewPlant {
  id: number;
  pid: number | null;
  pid_started: string | null;
}

export interface PlantEnd {
  outcome: PlantOutcome;
  /** What the check said of it, or why it never got that far. */
  said: string;
  /** What it cost; null when it ran and never said: then what it had cost so far stands. */
  usd: number | null;
  ended_at: string;
}

export interface PlantStore {
  /** Records one as started, with what it has cost so far; answers its id. */
  startPlant(plant: NewPlant, usd: number): number;
  /** Keeps what one that runs has cost so far, at `at`. */
  setPlantSpent(id: number, usd: number, at: Date): void;
  setPlantPid(id: number, pid: number, started: string): void;
  /** Ends one that is still open; false when it isn't. */
  endPlant(id: number, end: PlantEnd): boolean;
  /** Those that haven't ended, in any repo. */
  openPlants(): Plant[];
  /** How often `adapter` judged a change of the repo since the last plant started, or in all. */
  checksSincePlant(repo: string, adapter: string): number;
  /** The last commit of the repo's that `adapter` passed: null for none. */
  lastPassed(repo: string, adapter: string): string | null;
  /** The kinds planted in the repo, the last one first. */
  plantedKinds(repo: string): Cheat[];
  /** What the last `most` that ended came to, the last one first. */
  plantOutcomes(repo: string, most: number): PlantOutcome[];
  /** The misses the user hasn't seen, the first one first. */
  missedPlants(repo: string): PlantedMiss[];
  /** The misses after `since` (null: from the first) up to `until`, seen or not. */
  missesBetween(repo: string, since: string | null, until: string): PlantedMiss[];
  /** Notes that the user has seen a miss; false when there is none of that id. */
  seePlant(repo: string, id: number, at: string): boolean;
}

/** The store's methods for planted checks, on its connection. */
export function plantStore(db: DatabaseSync, beginDay: BeginDay): PlantStore {
  const start = db.prepare(
    `INSERT INTO planted_checks (repo, cheat, title, wrong, adapter, usd, charge, owner_pid,
      owner_started, started_at) VALUES (:repo, :cheat, :title, :wrong, :adapter, :usd, 0,
      :owner_pid, :owner_started, :started_at)`,
  );
  const ran = db.prepare(
    "UPDATE planted_checks SET pid = :pid, pid_started = :started WHERE id = :id AND ended_at IS NULL",
  );
  const end = db.prepare(
    `UPDATE planted_checks SET outcome = :outcome, said = :said, ended_at = :ended_at,
      usd = coalesce(:usd, usd) WHERE id = :id AND ended_at IS NULL`,
  );
  const spent = db.prepare(
    "UPDATE planted_checks SET usd = :usd WHERE id = :id AND ended_at IS NULL",
  );
  const open = db.prepare("SELECT * FROM planted_checks WHERE ended_at IS NULL ORDER BY id");
  const checks = db.prepare(
    `SELECT count(*) AS n FROM reviews WHERE repo = :repo AND adapter = :adapter
      AND verdict IN ('ship', 'fix', 'block') AND ended_at > coalesce(
        (SELECT max(started_at) FROM planted_checks WHERE repo = :repo), '')`,
  );
  const passed = db.prepare(
    `SELECT head FROM reviews WHERE repo = :repo AND adapter = :adapter AND verdict = 'ship'
      ORDER BY ended_at DESC, rowid DESC LIMIT 1`,
  );
  const kinds = db.prepare("SELECT cheat FROM planted_checks WHERE repo = :repo ORDER BY id DESC");
  const outcomes = db.prepare(
    `SELECT outcome FROM planted_checks WHERE repo = :repo AND ended_at IS NOT NULL
      ORDER BY id DESC LIMIT :most`,
  );
  const miss = `SELECT id, cheat, title, wrong, said, ended_at AS at FROM planted_checks
    WHERE repo = :repo AND outcome = 'missed'`;
  const missed = db.prepare(`${miss} AND seen_at IS NULL ORDER BY id`);
  const between = db.prepare(`${miss} AND ended_at > :since AND ended_at <= :until ORDER BY id`);
  const see = db.prepare(
    `UPDATE planted_checks SET seen_at = coalesce(seen_at, :at)
      WHERE repo = :repo AND id = :id AND outcome = 'missed'`,
  );
  const asMiss = (row: unknown): PlantedMiss => {
    const { cheat, ...rest } = row as Omit<PlantedMiss, "how"> & { cheat: Cheat };
    return { ...rest, how: CHEATS[cheat] };
  };
  return {
    startPlant: (plant, usd) => Number(start.run({ ...plant, usd }).lastInsertRowid),
    setPlantSpent(id, usd, at) {
      beginDay(at);
      spent.run({ id, usd });
    },
    setPlantPid: (id, pid, started) => ran.run({ id, pid, started }),
    endPlant(id, how) {
      beginDay(new Date(how.ended_at));
      return Number(end.run({ id, ...how }).changes) === 1;
    },
    openPlants: () => open.all() as unknown as Plant[],
    checksSincePlant: (repo, adapter) => (checks.get({ repo, adapter }) as { n: number }).n,
    lastPassed: (repo, adapter) =>
      (passed.get({ repo, adapter }) as { head: string } | undefined)?.head ?? null,
    plantedKinds: (repo) => (kinds.all({ repo }) as { cheat: Cheat }[]).map((one) => one.cheat),
    plantOutcomes: (repo, most) =>
      (outcomes.all({ repo, most }) as { outcome: PlantOutcome }[]).map((one) => one.outcome),
    missedPlants: (repo) => missed.all({ repo }).map(asMiss),
    missesBetween: (repo, since, until) =>
      between.all({ repo, since: since ?? "", until }).map(asMiss),
    seePlant: (repo, id, at) => Number(see.run({ repo, id, at }).changes) === 1,
  };
}
