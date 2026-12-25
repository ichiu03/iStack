// Engine entry point: `pnpm engine`, or spawned by the app when no engine is running.
import type { ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Alfred } from "./alfred/alfred.ts";
import { rulesPath } from "./alfred/rules.ts";
import { buildId, enginePort, settingsPath } from "./api.ts";
import { AutopilotWatch } from "./conductor/autopilot-watch.ts";
import { Cleanups } from "./conductor/cleanup.ts";
import { Merges } from "./conductor/merges.ts";
import { Pieces } from "./conductor/pieces.ts";
import { Plants } from "./conductor/planted.ts";
import { ReviewMinutes } from "./conductor/review-minutes.ts";
import { Reviews } from "./conductor/reviews.ts";
import { Runner } from "./conductor/run.ts";
import { Starts } from "./conductor/starts.ts";
import { storePath } from "./conductor/store.ts";
import { Undos } from "./conductor/undo.ts";
import { runGh } from "./gh.ts";
import { everyPlace, othersTemps } from "./kept-places.ts";
import { ledgerPath } from "./ledger/ledger.ts";
import { keptPrices, loadPrices } from "./ledger/prices.ts";
import { type Apart, apart, guarded } from "./private-names.ts";
import { Problems } from "./problems/problems.ts";
import { PSTACK_URL } from "./pstack/copy.ts";
import { Newest } from "./pstack/newest.ts";
import { readRepo, registryPath } from "./registry.ts";
import { readRepos } from "./repos.ts";
import { dropLeft } from "./review/check-place.ts";
import { reviewers } from "./review/reviewers.ts";
import { roleTerms } from "./roles.ts";
import { Rough } from "./rough/rough.ts";
import { type EngineOptions, startEngine } from "./server.ts";
import { Tries } from "./try/runner.ts";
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

/**
 * What runs workers. Beside the ticket store (`~/.istack`): `mirrors/` (the engine's own mirror
 * of each repo, from GitHub), `work/` (each run's private clone) and `runs/` (logs). The engine
 * never touches the user's checkout. ISTACK_REMOTE_URL, for tests, names the repo's origin
 * instead of GitHub.
 */
function dispatch(gh: EngineOptions["gh"], names: Apart): NonNullable<EngineOptions["dispatch"]> {
  const remoteUrl = process.env.ISTACK_REMOTE_URL;
  const isolation = {
    mirrorsDir: join(home, "mirrors"),
    workDir: join(home, "work"),
    apart: names,
    ...(remoteUrl && { remote: () => remoteUrl }),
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
    ...{ storeFile: ticketsFile, registryFile, settingsFile, repo, gh, env: process.env },
    ...{ own: repo, rulesDir: rulesPath(import.meta.dirname), engineFiles },
    owner: () => runs.runner.owner(),
    ...{ agents: runs.runner.agents, prices: runs.runner.deps.prices },
    ...(process.env.ISTACK_REMOTE_URL && { url: process.env.ISTACK_REMOTE_URL }),
  };
  const rough = new Rough({ ...asAlfred, sandbox: runs.runner.deps.sandbox === true });
  const alfred = new Alfred({ ...asAlfred, rough });
  const problems = new Problems({ ...asAlfred, starts: runs.runner.deps.sandbox === true });
  const tries = new Tries({ env: process.env });
  const autopilot = new AutopilotWatch({ runner: runs.runner, repo });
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
    ...{ tries, autopilot },
  });
  // Said once, as it starts: from then on whatever would write to GitHub refuses, saying the same.
  await repos().then(
    ({ others }) => others.length && console.log(`istack engine: other repos: ${others.length}`),
    ({ message }: Error) =>
      console.error(`istack engine: ${message}. Nothing goes to GitHub until it is put right`),
  );
  console.log(`istack engine listening on http://127.0.0.1:${port} (settings: ${settingsFile})`);
  // Only once it holds the port, as for runs: reviews what comes into review from here on.
  const checkers = reviewers({
    engineFiles,
    shut: () => othersTemps(repos),
    checksDir,
    terms: () => roleTerms("checker", { registryFile, settingsFile }),
  });
  const checks = { runner: runs.runner, repo, reviewers: checkers };
  const reviews = new Reviews(checks);
  reviews.start();
  // Likewise: now and then, a change that is wrong on purpose, to see whether they catch it.
  const plants = new Plants({ runner: runs.runner, repo, reviewers: checkers });
  plants.start();
  // Likewise: opens, checks and lands the small pull requests that runs hand in, then the big one.
  const pieces = new Pieces(checks);
  pieces.start();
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
  // Likewise: starts the work of approvals that asked for it, those left by the last engine too.
  const starts = new Starts({ ...runs, repo });
  starts.start();
  // Likewise: merges by itself what passed everything, while the user's setting is on.
  const merges = new Merges({ runner: runs.runner, repo });
  merges.start();
  // Likewise: clears this Mac of what was made for tickets that are over.
  const cleanups = new Cleanups({ runner: runs.runner });
  cleanups.start();
  // Likewise: goes on with autopilot, if the user has it on.
  autopilot.start();
  // Likewise: watches what those merges do to the default branch, and undoes one that breaks it.
  const undos = new Undos({ runner: runs.runner, repo });
  undos.start();
  // Likewise: puts the time the user looked at a change in the ledger once they have answered.
  const minutes = new ReviewMinutes({ runner: runs.runner, repo });
  minutes.start();
  // Likewise: settles what a stopped engine left Alfred doing.
  void alfred.start();
  // Likewise: makes drafts of what agents report.
  problems.start();
  // Likewise: makes the rough versions that were asked for.
  rough.start();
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
        "starting runs": starts.stop(),
        merges: merges.stop(),
        "the clean-up": cleanups.stop(),
        autopilot: autopilot.stop(),
        "undoing merges": undos.stop(),
        "the review minutes": minutes.stop(),
        "the runs": runs.runner.shutdown(20_000),
        "the checks": reviews.stop(),
        "the planted check": plants.stop(),
        "the small pull requests": pieces.stop(),
        ...(pstack && { "the look for a newer pstack": pstack.stop() }),
        Alfred: alfred.stop(),
        "the drafts": problems.stop(),
        "the rough versions": rough.stop(),
        "the tried pull request": tries.close(),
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
