// The registry check (`pnpm conductor check`, and a test against the repo's own registry): an
// agent or model gets no work until `.istack/agents.yaml` says why it should. See
// docs/architecture.md, "Conductor".
import { parseRegistry, parseRoutingTable, type RoutingTable } from "../registry.ts";
import { ADAPTERS } from "./workers.ts";

export interface CheckResult {
  /** What must change before the registry is fit to route by. */
  failures: string[];
  /** What routes, but not as the entry says (an agent with no adapter falls back). */
  warnings: string[];
}

interface Agent {
  name: string;
  enabled: boolean;
}

/** Why an agent's entry doesn't say why it should get work, or undefined when it does. */
function noReason(table: RoutingTable, { name }: Agent): string | undefined {
  const sends = table.rules.some((rule) => rule.agent === name);
  const fallsBack = table.rules.some((rule) => rule.fallback.agent === name);
  if (table.fallbackOnly.includes(name)) {
    if (!fallsBack) return `${name} says fallback only, but no routing rule falls back to it`;
    return undefined;
  }
  if (!sends) {
    return `${name} is enabled but no routing rule sends it work: add a rule naming it, or \`fallback_only: true\``;
  }
}

/**
 * What an enabled agent with no adapter does: its tickets go to its rules' fallbacks (a warning),
 * unless a fallback can't take work either (a failure: those tickets would reach no agent).
 */
function adapterless(table: RoutingTable, agents: Agent[], adapters: readonly string[]) {
  const runs = (name: string) =>
    adapters.includes(name) && agents.some((one) => one.name === name && one.enabled);
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const { name } of agents.filter((one) => one.enabled && !adapters.includes(one.name))) {
    const stranded = table.rules.filter(
      (rule) => rule.agent === name && !runs(rule.fallback.agent),
    );
    if (stranded.length) {
      const which = stranded.map((rule) => `${rule.name} (fallback ${rule.fallback.agent})`);
      failures.push(
        `${name} has no adapter, and these rules fall back to an agent that can't run either: ${which.join(", ")}`,
      );
    } else {
      warnings.push(
        `${name} is enabled but has no adapter yet: its rules' tickets go to their fallbacks`,
      );
    }
  }
  return { failures, warnings };
}

/**
 * Checks a registry's text: every agent lists its strengths; every enabled agent has a routing
 * rule that sends it work, or says `fallback_only: true` and a rule falls back to it; every rule
 * names agents and models under `agents:` (the loader's own check); and an enabled agent with no
 * adapter (not in `adapters`) has fallbacks that can run.
 */
export function checkRegistry(text: string, adapters: readonly string[] = ADAPTERS): CheckResult {
  let table: RoutingTable;
  let agents: Agent[];
  try {
    table = parseRoutingTable(text);
    agents = parseRegistry(text);
  } catch (error) {
    return { failures: [(error as Error).message], warnings: [] };
  }
  const failures: string[] = [];
  for (const agent of agents) {
    if (!table.strengths[agent.name]?.length) {
      failures.push(`${agent.name} lists no strengths: say what work it should get`);
    }
    const why = agent.enabled ? noReason(table, agent) : undefined;
    if (why) failures.push(why);
  }
  const unrun = adapterless(table, agents, adapters);
  return { failures: [...failures, ...unrun.failures], warnings: unrun.warnings };
}
