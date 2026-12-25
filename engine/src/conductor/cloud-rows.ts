// What the store keeps of runs on GitHub's machines (cloud-adapter.ts): which runs are there and where
// each is, for the window and for counting them apart from the Mac's; and the tickets GitHub wouldn't
// run, which run on the Mac instead until the user's next yes. The request and its key are never here
// (cloud-kept.ts).
import type { DatabaseSync } from "node:sqlite";
import type { Attempt, CloudRunView, CloudState, TicketKey } from "../api.ts";
import type { Owner } from "./dispatch.ts";

/** Made when missing as a store is opened, as the names' is (name-rows.ts). */
export const CLOUD_TABLES = `CREATE TABLE IF NOT EXISTS cloud_runs (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    state TEXT NOT NULL,
    about_usd REAL,
    stopping INTEGER,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS cloud_refusals (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

type AttemptOf = TicketKey & { attempt: number };

export interface CloudStore {
  /** Notes that a run is on GitHub's machines, waiting for one. */
  startCloudRun(run: AttemptOf): void;
  /** The run's place there; undefined for one on the Mac. */
  cloudRun(run: AttemptOf): CloudRunView | undefined;
  setCloudState(run: AttemptOf, state: CloudState): void;
  setCloudEstimate(run: AttemptOf, usd: number): void;
  /** Notes the user's stop of it, as it is pressed. */
  setCloudStopping(run: AttemptOf): void;
  /** All found of a run that may still have worked on GitHub counts at `usd`; `over`: nothing of it does now. */
  endStray(run: AttemptOf & { usd: number; over: boolean }): void;
  /** Runs of `agent` that haven't ended, in the cloud or on the Mac. */
  runningIn(place: "cloud" | "mac", agent: string): number;
  /**
   * Makes `owner` the engine of an open run, if it is still that of the one that is gone: of two engines
   * only one goes on with it.
   */
  takeOver(run: Attempt, owner: Owner): boolean;
  /**
   * Removes a run that never started anywhere, with what it was for, as if it hadn't been claimed; false when
   * it has ended. Call it in a transaction.
   */
  dropRun(run: AttemptOf): boolean;
  /** Keeps the ticket on the Mac, and why, until `allowCloud`. */
  refuseCloud(ticket: TicketKey, why: string): void;
  cloudRefusal(repo: string, number: number): string | undefined;
  allowCloud(ticket: TicketKey): void;
}

/** The store's methods for them, on its connection. */
export function cloudStore(db: DatabaseSync): CloudStore {
  const ticket = "repo = :repo AND number = :number";
  const run = `${ticket} AND attempt = :attempt`;
  const put = db.prepare(
    "INSERT OR REPLACE INTO cloud_runs VALUES (:repo, :number, :attempt, 'waiting', NULL, NULL)",
  );
  const one = db.prepare(`SELECT state, about_usd, stopping FROM cloud_runs WHERE ${run}`);
  const state = db.prepare(`UPDATE cloud_runs SET state = :state WHERE ${run}`);
  const about = db.prepare(`UPDATE cloud_runs SET about_usd = :usd WHERE ${run}`);
  const stopping = db.prepare(`UPDATE cloud_runs SET stopping = 1 WHERE ${run}`);
  const counts = db.prepare(`UPDATE attempts SET usd = max(usd, :usd) WHERE ${run}`);
  const going = db.prepare(
    `SELECT count(cloud_runs.attempt) AS cloud, count(*) AS runs
      FROM attempts LEFT JOIN cloud_runs USING (repo, number, attempt)
      WHERE ended_at IS NULL AND agent = :agent`,
  );
  const take = db.prepare(
    `UPDATE attempts SET owner_pid = :pid, owner_started = :started
      WHERE ${run} AND ended_at IS NULL AND owner_pid = :was_pid AND owner_started = :was_started`,
  );
  const dropRun = db.prepare(`DELETE FROM attempts WHERE ${run}`);
  const isOpen = db.prepare(`SELECT 1 FROM attempts WHERE ${run} AND ended_at IS NULL`);
  // What says a run is for a plan or a pick, which the next one with its number may not be.
  const dropNotes = ["cloud_runs", "plans", "taste_runs"].map((table) =>
    db.prepare(`DELETE FROM ${table} WHERE ${run}`),
  );
  const refuse = db.prepare("INSERT OR REPLACE INTO cloud_refusals VALUES (:repo, :number, :why)");
  const refusal = db.prepare(`SELECT why FROM cloud_refusals WHERE ${ticket}`);
  const allow = db.prepare(`DELETE FROM cloud_refusals WHERE ${ticket}`);
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  const key = ({ repo, number, attempt }: AttemptOf) => ({ repo, number, attempt });
  return {
    startCloudRun: (of) => put.run(key(of)),
    cloudRun(of) {
      type Row = Omit<CloudRunView, "stopping"> & { stopping: number | null };
      const row = one.get(key(of)) as Row | undefined;
      if (!row) return undefined;
      const { stopping: pressed, ...view } = row;
      return { ...view, ...(pressed && { stopping: true as const }) };
    },
    setCloudState: (of, now) => state.run({ ...key(of), state: now }),
    setCloudEstimate: (of, usd) => about.run({ ...key(of), usd }),
    setCloudStopping: (of) => stopping.run(key(of)),
    endStray({ usd, over, ...of }) {
      if (over) state.run({ ...key(of), state: "finished" });
      counts.run({ ...key(of), usd });
    },
    runningIn(place, agent) {
      const { cloud, runs } = going.get({ agent }) as { cloud: number; runs: number };
      return place === "cloud" ? cloud : runs - cloud;
    },
    takeOver(of, { pid, started }) {
      const was = { was_pid: of.owner_pid, was_started: of.owner_started };
      return take.run({ ...key(of), ...was, pid, started }).changes === 1;
    },
    dropRun(of) {
      if (!isOpen.get(key(of))) return false;
      for (const drop of [...dropNotes, dropRun]) drop.run(key(of));
      return true;
    },
    refuseCloud: (of, why) => refuse.run({ ...only(of), why }),
    cloudRefusal: (repo, number) =>
      (refusal.get({ repo, number }) as { why: string } | undefined)?.why,
    allowCloud: (of) => allow.run(only(of)),
  };
}
