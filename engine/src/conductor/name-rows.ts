// The store's `agent_names` table: the name each run and each review was given as it started
// (../names.ts), for the window alone. A table of its own, so that an attempt, which reaches the
// ledger and the worker, never carries one. See docs/architecture.md, "Name tags".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import { pickName } from "../names.ts";

/**
 * Made when missing as a store is opened, like Alfred's (../alfred/rows.ts), not a numbered
 * migration: it only adds, so an engine without it still opens the store.
 */
export const NAMES_TABLE = `CREATE TABLE IF NOT EXISTS agent_names (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    work TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (repo, number, work),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/** A ticket's run, by its number, or a review of its PR, by the commit it judges. */
export type AgentWork = TicketKey & ({ attempt: number } | { head: string });

export interface NameStore {
  /**
   * Gives the agent starting this work a name from the list (pickName), in place of any the work
   * had; none from an empty list. The name `before` had instead, for the same agent going on, while
   * nobody else at work goes by it. Call it in the transaction that starts the work.
   */
  nameAgent(work: AgentWork, names: readonly string[], before?: AgentWork): void;
  /** The name that work was given, or undefined for none. */
  agentName(work: AgentWork): string | undefined;
}

/** The store's name methods, on its connection. */
export function nameStore(db: DatabaseSync): NameStore {
  const ticket = "repo = :repo AND number = :number";
  const one = db.prepare(`SELECT name FROM agent_names WHERE ${ticket} AND work = :work`);
  const past = db.prepare(`SELECT name FROM agent_names WHERE ${ticket}`);
  const put = db.prepare("INSERT INTO agent_names VALUES (:repo, :number, :work, :name)");
  const drop = db.prepare(`DELETE FROM agent_names WHERE ${ticket} AND work = :work`);
  const working = db.prepare(
    `SELECT name FROM agent_names JOIN (
      SELECT repo, number, 'run ' || attempt AS work FROM attempts WHERE ended_at IS NULL
      UNION ALL SELECT repo, number, 'review ' || head FROM reviews WHERE ended_at IS NULL
    ) USING (repo, number, work)`,
  );
  // The head first: a review also names the run it judges.
  const key = (of: AgentWork) => ({
    ...{ repo: of.repo, number: of.number },
    work: "head" in of ? `review ${of.head}` : `run ${of.attempt}`,
  });
  const names = (rows: unknown[]) => (rows as { name: string }[]).map(({ name }) => name);
  return {
    nameAgent(of, list, before) {
      const { repo, number, work } = key(of);
      const had = names(past.all({ repo, number }));
      const own = before && names([one.get(key(before))].filter(Boolean))[0];
      drop.run({ repo, number, work });
      const taken = names(working.all());
      const keeps = own !== undefined && list.length > 0 && !taken.includes(own);
      const name = keeps ? own : pickName(list, taken, had);
      if (name) put.run({ repo, number, work, name });
    },
    agentName: (of) => names([one.get(key(of))].filter(Boolean))[0],
  };
}
