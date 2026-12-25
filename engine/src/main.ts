// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import type { ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { rulesPath } from "./alfred/rules.ts";
import { buildId, enginePort, settingsPath } from "./api.ts";
import { Cleanups } from "./conductor/cleanup.ts";
import { Runner } from "./conductor/run.ts";
import { storePath } from "./conductor/store.ts";
import { runGh } from "./gh.ts";
import { everyPlace, othersTemps } from "./kept-places.ts";
import { ledgerPath } from "./ledger/ledger.ts";
import { keptPrices, loadPrices } from "./ledger/prices.ts";
import { OtherRepos } from "./other-repos.ts";
import { type Apart, apart, guarded } from "./private-names.ts";
import { PSTACK_URL } from "./pstack/copy.ts";
import { Newest } from "./pstack/newest.ts";
import { readRepo, registryPath } from "./registry.ts";
import { RepoWork } from "./repo-work.ts";
import { readRepos, remoteUrl } from "./repos.ts";
import { dropLeft } from "./review/check-place.ts";
import { reviewers } from "./review/reviewers.ts";
import { roleTerms } from "./roles.ts";
import { type EngineOptions, startEngine } from "./server.ts";
import { within } from "./within.ts";

const port = enginePort(process.env);
const settingsFile = settingsPath(process.env);
// ISTACK_REGISTRY, for tests, names another agents.yaml.
const registryFile = process.env.ISTACK_REGISTRY || registryPath(import.meta.dirname);
const ticketsFile = storePath(process.env);
const ledgerFile = ledgerPath(process.env);
/** All the engine keeps, which neither Alfred nor a reviewer may read. */
const engineFiles = everyPlace({ ticketsFile, settingsFile, ledgerFile });

/** The engine's home (`~/.istack`), and in it where the fresh agent works (review/check-place.ts). */
const home = dirname(ticketsFile);
const checksDir = join(home, "checks");

/** Where repos are fetched from, when ISTACK_REMOTE_URL (for tests) names that instead of GitHub. */
const remote = remoteUrl(process.env);

/**
 * What runs workers. Beside the ticket store (`~/.istack`): `mirrors/` (the engine's own mirror
 * of each repo, from GitHub), `work/` (each run's private clone) and `runs/` (logs). The engine
 * never touches the user's checkout.
 */
function dispatch(gh: EngineOptions["gh"], names: Apart): NonNullable<EngineOptions["dispatch"]> {
  const isolation = {
    mirrorsDir: join(home, "mirrors"),
    workDir: join(home, "work"),
    apart: names,
    ...(remote && { remote }),
  };
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const runner = new Runner({
    storeFile: ticketsFile,
    registryFile,
    settingsFile,
    ledgerFile,
    claudeProjects: join(claudeHome, "projects"),
    prices: keptPrices(() => loadPrices(join(dirname(registryFile), "prices.yaml"))),
    gh,
    env: process.env,
    isolation,
    // Workers run only in Claude Code's sandbox; ISTACK_WORKER_SANDBOX=0, for a machine where
    // it can't run, turns dispatch off.
    sandbox: process.env.ISTACK_WORKER_SANDBOX !== "0",
  });
  return { runner, places: { workDir: isolation.workDir, runsDir: join(home, "runs") } };
}

/**
 * Runs a stopped engine left open. A store that can't be opened (newer than this code, say)
 * mustn't stop the engine starting: the conductor's routes report it when used.
 */
function leftOpen(runs: ReturnType<typeof dispatch>) {
  try {
    return runs.runner.openAttempts();
  } catch (error) {
    console.error(`istack engine: no check for runs left open: ${(error as Error).message}`);
    return [];
  }
}

try {
  const repo = await readRepo(registryFile);
  // Whatever goes to GitHub for one repo is looked over for the name of another that may be private.
  const repos = () => readRepos(settingsFile, repo);
  const names = apart(runGh(), repos);
  const gh = guarded(runGh(), names);
  const runs = dispatch(gh, names);
  // Runs a stopped engine left open, noted before listening but recovered only once this engine
  // holds the port, so an engine that fails to start never touches another's runs.
  const left = leftOpen(runs);
  const asAlfred = {
    ...{ storeFile: ticketsFile, registryFile, settingsFile, gh, env: process.env },
    ...{ own: repo, rulesDir: rulesPath(import.meta.dirname), engineFiles },
    owner: () => runs.runner.owner(),
    ...{ agents: runs.runner.agents, prices: runs.runner.deps.prices },
  };
  // All that is done for iStack's own repo, and the same for each other one that the settings name.
  const shared = { runs, asAlfred, tries: { env: process.env }, ...(remote && { remote }) };
  const work = new RepoWork(shared, { repo });
  const others = new OtherRepos({ shared, repos });
  const { alfred, problems, rough, autopilot, tries } = work;
  const server = await startEngine({
    port,
    settingsFile,
    ledgerFile,
    registryFile,
    ticketsFile,
    gh,
    repo,
    build: await buildId(import.meta.dirname),
    dispatch: runs,
    ...{ alfred, problems, rough },
    ...{ tries, autopilot, others },
  });
  // Said once, as it starts: from then on whatever would write to GitHub refuses, saying the same.
  await repos().then(
    ({ others }) => others.length && console.log(`istack engine: other repos: ${others.length}`),
    ({ message }: Error) =>
      console.error(`istack engine: ${message}. Nothing goes to GitHub until it is put right`),
  );
  console.log(`istack engine listening on http://127.0.0.1:${port} (settings: ${settingsFile})`);
  // Only once it holds the port, as for runs: from here on it works on what is there and what comes.
  const checkers = reviewers({
    engineFiles,
    shut: () => othersTemps(repos),
    checksDir,
    terms: () => roleTerms("checker", { registryFile, settingsFile }),
  });
  work.start({ reviewers: checkers });
  others.begin({ reviewers: checkers });
  // Likewise, whether it reviews or not: what the fresh agent of an engine that died left behind.
  void dropLeft(checksDir).catch((error: Error) =>
    console.error(`istack engine: the checks' folder: ${error.message}`),
  );
  // Likewise: once a day, whether there is a newer pstack. An engine on another store than the user's, as a
  // test's or a sample's, looks only where ISTACK_PSTACK_URL says.
  const pstackUrl = process.env.ISTACK_PSTACK_URL || (process.env.ISTACK_DB ? null : PSTACK_URL);
  const pstack = pstackUrl
    ? new Newest({ runner: runs.runner, url: pstackUrl, engineFiles })
    : undefined;
  pstack?.start();
  // Likewise: clears this Mac of what was made for tickets that are over, whichever repo they are of.
  const cleanups = new Cleanups({ runner: runs.runner });
  cleanups.start();
  if (left.length) {
    // The engine is up by now: a failure here is reported, never a reason to exit.
    await runs.runner
      .recover(left)
      .then((taken) =>
        console.log(
          `open runs: took over ${taken} of ${left.length}; the rest have a running engine`,
        ),
      )
      .catch((error) => console.error(`istack engine: open runs: ${(error as Error).message}`));
  }
  const answering = new Map<ServerResponse, string>();
  server.prependListener("request", (req, res) => {
    answering.set(res, `${req.method} ${req.url?.split("?")[0]}`);
    res.once("close", () => answering.delete(res));
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
      // Stop listening at once, as before runs existed; then stop the workers and record each
      // as orphaned before exiting (SIGKILL comes 10 s after SIGTERM; 20 s at most), so an
      // engine that replaces this one finds no ticket left running. No worker outlives it.
      const closed = new Promise((done) => server.close(done));
      // close() ends idle connections only: one that is busy now ends with its answer, or it would go
      // on being served for as long as it is used.
      server.prependListener("request", (_req, res) => res.setHeader("connection", "close"));
      for (const res of answering.keys())
        if (!res.headersSent) res.setHeader("connection", "close");
      // Starts first: from this call on it claims no run, so shutdown sees every one there is.
      // A request that never gets its answer, or has sent only half of itself, holds none of it up for good.
      const left = await within(20_000, {
        ...work.stops(),
        "the work on other repos": others.stop(),
        "the clean-up": cleanups.stop(),
        "the runs": runs.runner.shutdown(20_000),
        ...(pstack && { "the look for a newer pstack": pstack.stop() }),
        "its answers": closed,
      });
      if (left.length) {
        const owed = [...answering.values()].map((one) => ` (${one})`).join("");
        console.error(
          `istack engine: stopped without waiting any longer for ${left.join(", ")}${owed}`,
        );
      }
      process.exit(0);
    });
  }
} catch (error) {
  console.error(`istack engine could not start on port ${port}: ${(error as Error).message}`);
  process.exit(1);
}
