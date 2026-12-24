// The store's tables for a high-risk ticket's plan (plan.ts): one row per run that plans, with the
// ticket as it planned it, its plan and what the user said to that; and the tickets whose pull request
// turned out riskier than their label. See docs/architecture.md, "High risk: a plan first".
import type { DatabaseSync } from "node:sqlite";
import type { PlanWords, TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `sent_back` is: an engine without them opens the store. */
export const PLAN_TABLES = `CREATE TABLE IF NOT EXISTS plans (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    title TEXT NOT NULL,
    labels TEXT NOT NULL,
    body TEXT,
    words TEXT,
    thrown_away INTEGER NOT NULL DEFAULT 0,
    okayed INTEGER NOT NULL DEFAULT 0,
    asked TEXT,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS raised_risks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

type RunKey = TicketKey & { attempt: number };

/** A plan a run handed in. */
export interface Plan {
  attempt: number;
  words: PlanWords;
  /** The run committed changes all the same, which were thrown away. */
  thrownAway: boolean;
  /** The user okayed it. */
  okayed: boolean;
  /** What the user asked to change in it, in their words; null when nothing. */
  asked: string | null;
  /** The ticket's title, text and labels are still those it was made for. */
  same: boolean;
}

export interface PlanStore {
  /** Notes that a run plans, with the ticket as the user approved it. */
  startPlan(run: RunKey): void;
  isPlanRun(run: RunKey): boolean;
  /** Keeps the plan a run handed in. */
  keepPlan(run: RunKey, words: PlanWords, thrownAway: boolean): void;
  /** The ticket's last plan. */
  plan(repo: string, number: number): Plan | undefined;
  okayPlan(run: RunKey): void;
  askPlanChange(run: RunKey, asked: string): void;
  /** Takes back what the user said to the ticket's last plan: an okay, or a change asked for. */
  takePlanBack(key: TicketKey): void;
  /** Keeps why the ticket is riskier than its label says; the first reason stands. */
  raiseRisk(key: TicketKey, why: string): void;
  raisedRisk(repo: string, number: number): string | null;
}

const LABELS = "json_array(type, risk, size, complexity)";

/** The store's methods for them, on its connection. */
export function planStore(db: DatabaseSync): PlanStore {
  const ticket = "repo = :repo AND number = :number";
  const run = `${ticket} AND attempt = :attempt`;
  const add = db.prepare(
    `INSERT INTO plans (repo, number, attempt, title, labels, body)
      SELECT repo, number, :attempt, title, ${LABELS}, bodies.approved
      FROM tickets LEFT JOIN bodies USING (repo, number) WHERE ${ticket}`,
  );
  const is = db.prepare(`SELECT 1 FROM plans WHERE ${run}`);
  const keep = db.prepare(
    `UPDATE plans SET words = :words, thrown_away = :thrown_away WHERE ${run}`,
  );
  const last = `SELECT max(attempt) FROM plans WHERE ${ticket} AND words IS NOT NULL`;
  const one = db.prepare(
    `SELECT attempt, words, thrown_away, okayed, asked, plans.title = tickets.title
        AND plans.labels = ${LABELS} AND plans.body IS bodies.hash AS same
      FROM plans JOIN tickets USING (repo, number) LEFT JOIN bodies USING (repo, number)
      WHERE ${ticket} AND attempt = (${last})`,
  );
  const okay = db.prepare(`UPDATE plans SET okayed = 1 WHERE ${run}`);
  const ask = db.prepare(`UPDATE plans SET asked = :asked WHERE ${run}`);
  const back = db.prepare(
    `UPDATE plans SET okayed = 0, asked = NULL WHERE ${ticket} AND attempt = (${last})`,
  );
  const raise = db.prepare("INSERT OR IGNORE INTO raised_risks VALUES (:repo, :number, :why)");
  const raised = db.prepare(`SELECT why FROM raised_risks WHERE ${ticket}`);
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  const runKey = ({ repo, number, attempt }: RunKey) => ({ repo, number, attempt });
  return {
    startPlan: (of) => add.run(runKey(of)),
    isPlanRun: (of) => is.get(runKey(of)) !== undefined,
    keepPlan: (of, words, thrownAway) =>
      keep.run({
        ...runKey(of),
        ...{ words: JSON.stringify(words), thrown_away: thrownAway ? 1 : 0 },
      }),
    plan(repo, number) {
      const row = one.get({ repo, number }) as
        | { attempt: number; words: string; asked: string | null; [flag: string]: unknown }
        | undefined;
      if (!row) return undefined;
      const { attempt, words, asked, thrown_away, okayed, same } = row;
      const said = JSON.parse(words) as PlanWords;
      const flags = { thrownAway: thrown_away === 1, okayed: okayed === 1, same: same === 1 };
      return { attempt, words: said, asked, ...flags };
    },
    okayPlan: (of) => okay.run(runKey(of)),
    askPlanChange: (of, asked) => ask.run({ ...runKey(of), asked }),
    takePlanBack: (of) => back.run(only(of)),
    raiseRisk: (of, why) => raise.run({ ...only(of), why }),
    raisedRisk: (repo, number) =>
      (raised.get({ repo, number }) as { why: string } | undefined)?.why ?? null,
  };
}
