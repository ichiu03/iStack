// `pnpm conductor sync`: pull open triage issues into the ticket store, for agents and scripts.
// Runs gh in the current folder, so run it from the project. See docs/architecture.md.
import type { Ticket } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { runGh } from "../gh.ts";
import { openStore, storePath } from "./store.ts";
import { syncTickets } from "./sync.ts";

const USAGE = "Usage: pnpm conductor sync";

function row(t: Ticket): string {
  const cells = [`${t.repo}#${t.number}`, t.state, t.github, t.type, t.risk, t.size];
  return [...cells.map((cell, i) => (cell ?? "-").padEnd(i ? 10 : 20)), t.title].join(" ");
}

async function main(argv: string[]): Promise<string> {
  if (argv.join(" ") !== "sync") throw new Error(USAGE);
  const store = openStore(storePath());
  try {
    const { added, updated, tickets } = await syncTickets(store, runGh(), new Date());
    const header = ["ticket", "state", "github", "type", "risk", "size"];
    return [
      `Synced: ${added.length} added, ${updated.length} updated, ${tickets.length} in the store.`,
      [...header.map((cell, i) => cell.padEnd(i ? 10 : 20)), "title"].join(" "),
      ...tickets.map(row),
    ].join("\n");
  } finally {
    store.close();
  }
}

runCli(main);
