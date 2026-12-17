// `pnpm conductor sync|route`: pull open triage issues into the ticket store, or route its new
// tickets, for agents and scripts. Works on the repo `.istack/agents.yaml` names, from any folder.
// See docs/architecture.md.
import { type RoutedTicket, settingsPath, type Ticket } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { runGh } from "../gh.ts";
import { readRepo, registryPath } from "../registry.ts";
import { routeTickets, routingInput } from "./route.ts";
import { openStore, storePath, type TicketStore } from "./store.ts";
import { syncTickets } from "./sync.ts";

const USAGE = "Usage: pnpm conductor sync|route";
const registryFile = registryPath(import.meta.dirname);

/** Cells padded to their column widths, the last one left as is. */
const columns = (cells: (string | null)[], widths: number[]) =>
  cells.map((cell, i) => (cell ?? "-").padEnd(widths[i] ?? 0)).join(" ");

const SYNC_WIDTHS = [20, 18, 10, 10, 10, 10];

function syncRow(t: Ticket): string {
  return columns(
    [`${t.repo}#${t.number}`, t.state, t.github, t.type, t.risk, t.size, t.title],
    SYNC_WIDTHS,
  );
}

async function sync(store: TicketStore): Promise<string> {
  const repo = await readRepo(registryFile);
  const { added, updated, tickets } = await syncTickets(store, runGh(), repo, new Date());
  return [
    `Synced: ${added.length} added, ${updated.length} updated, ${tickets.length} in the store.`,
    columns(["ticket", "state", "github", "type", "risk", "size", "title"], SYNC_WIDTHS),
    ...tickets.map(syncRow),
  ].join("\n");
}

const ROUTE_WIDTHS = [20, 18, 12, 7, 13];

function routeRows({ route, ...t }: RoutedTicket): string[] {
  const budget = route?.minutes ? `${route.minutes} min, $${route.usd}` : null;
  const cells = [`${t.repo}#${t.number}`, t.state, route?.agent ?? null, route?.effort ?? null];
  const row = columns([...cells, budget, t.title], ROUTE_WIDTHS);
  return route ? [row, `    ${route.reason}`] : [row];
}

async function route(store: TicketStore): Promise<string> {
  const [repo, input] = await Promise.all([
    readRepo(registryFile),
    routingInput(registryFile, settingsPath(process.env)),
  ]);
  const { routed, needs_user, withdrawn, tickets } = routeTickets(store, repo, input, new Date());
  return [
    `Routed: ${routed.length} to approval, ${needs_user.length} to you, ${withdrawn.length} withdrawn.`,
    columns(["ticket", "state", "agent", "effort", "budget", "title"], ROUTE_WIDTHS),
    ...tickets.flatMap(routeRows),
  ].join("\n");
}

const COMMANDS: Record<string, (store: TicketStore) => Promise<string>> = { sync, route };

async function main(argv: string[]): Promise<string> {
  const [name = ""] = argv;
  const command = argv.length === 1 && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) throw new Error(USAGE);
  const store = openStore(storePath());
  try {
    return await command(store);
  } finally {
    store.close();
  }
}

runCli(main);
