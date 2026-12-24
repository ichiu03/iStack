// The agents this engine can run: one adapter each (the worker port, worker.ts). Adding an agent
// means its adapter here and its entry, strengths and routing rules in `.istack/agents.yaml`,
// which `pnpm conductor check` holds to (check.ts). Nothing else in the conductor changes.
import { claudeCode } from "./claude-adapter.ts";
import { claudeInCloud } from "./cloud-adapter.ts";
import type { WorkerAdapter } from "./worker.ts";

export const WORKERS: readonly WorkerAdapter[] = [{ ...claudeCode, cloud: claudeInCloud }];

/** The names of the agents with an adapter. Any other counts as off: its tickets go to the fallback. */
export const ADAPTERS: readonly string[] = WORKERS.map((adapter) => adapter.agent);
