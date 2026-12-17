// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildId, enginePort, settingsPath } from "./api.ts";
import { Runner } from "./conductor/run.ts";
import { storePath } from "./conductor/store.ts";
import { runGh } from "./gh.ts";
import { ledgerPath } from "./ledger/ledger.ts";
import { loadPrices } from "./ledger/prices.ts";
import { readRepo, registryPath } from "./registry.ts";
import { type EngineOptions, startEngine } from "./server.ts";

const port = enginePort(process.env);
const settingsFile = settingsPath(process.env);
const registryFile = registryPath(import.meta.dirname);
const ticketsFile = storePath(process.env);
const ledgerFile = ledgerPath(process.env);

/**
 * The git checkout workers get worktrees in: ISTACK_CHECKOUT, else the repo the engine runs from
 * (`pnpm engine`, `pnpm start`). The packaged app has none unless ISTACK_CHECKOUT is set.
 */
function checkout(): string | null {
  if (process.env.ISTACK_CHECKOUT) return process.env.ISTACK_CHECKOUT;
  const repo = dirname(dirname(registryFile));
  return existsSync(join(repo, ".git")) ? repo : null;
}

/** What runs workers, when there is a checkout to run them in. */
function dispatch(gh: EngineOptions["gh"]): EngineOptions["dispatch"] {
  const root = checkout();
  if (!root) return undefined;
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const runner = new Runner({
    storeFile: ticketsFile,
    registryFile,
    settingsFile,
    ledgerFile,
    claudeProjects: join(claudeHome, "projects"),
    prices: () => loadPrices(join(dirname(registryFile), "prices.yaml")),
    gh,
    env: process.env,
    // Workers run only in Claude Code's sandbox; ISTACK_WORKER_SANDBOX=0, for a machine where
    // it can't run, turns dispatch off.
    sandbox: process.env.ISTACK_WORKER_SANDBOX !== "0",
  });
  return { runner, places: { checkout: root, runsDir: join(dirname(ticketsFile), "runs") } };
}

/**
 * Runs a stopped engine left open. A store that can't be opened (newer than this code, say)
 * mustn't stop the engine starting: the conductor's routes report it when used.
 */
function leftOpen(runs: EngineOptions["dispatch"]) {
  try {
    return runs?.runner.openAttempts() ?? [];
  } catch (error) {
    console.error(`istack engine: no check for runs left open: ${(error as Error).message}`);
    return [];
  }
}

try {
  const gh = runGh();
  const runs = dispatch(gh);
  // Runs a stopped engine left open, noted before listening but recovered only once this engine
  // holds the port, so an engine that fails to start never touches another's runs.
  const left = leftOpen(runs);
  const server = await startEngine({
    port,
    settingsFile,
    ledgerFile,
    registryFile,
    ticketsFile,
    gh,
    repo: await readRepo(registryFile),
    build: await buildId(import.meta.dirname),
    dispatch: runs,
  });
  console.log(`istack engine listening on http://127.0.0.1:${port} (settings: ${settingsFile})`);
  if (left.length) {
    // The engine is up by now: a failure here is reported, never a reason to exit.
    await runs?.runner
      .recover(left)
      .then((taken) =>
        console.log(
          `open runs: took over ${taken} of ${left.length}; the rest have a running engine`,
        ),
      )
      .catch((error) => console.error(`istack engine: open runs: ${(error as Error).message}`));
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
      // Stop listening at once, as before runs existed; then stop the workers and record each
      // as orphaned before exiting (SIGKILL comes 10 s after SIGTERM; 20 s at most), so an
      // engine that replaces this one finds no ticket left running. No worker outlives it.
      const closed = new Promise((done) => server.close(done));
      await runs?.runner.shutdown(20_000).catch(() => false);
      await closed;
      process.exit(0);
    });
  }
} catch (error) {
  console.error(`istack engine could not start on port ${port}: ${(error as Error).message}`);
  process.exit(1);
}
