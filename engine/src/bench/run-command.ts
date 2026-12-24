// `node engine/src/bench/cli.ts run`: everything a run needs from the machine, then runBenchmark.
// Apart from the CLI so tests can run it in this process with their own environment and, where the
// platform has no grading sandbox, one of their own. See docs/architecture.md, "Benchmark runs".
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { cloudBeside } from "../conductor/cloud-kept.ts";
import { conversationsBeside } from "../conductor/conversations.ts";
import { evidenceBeside } from "../conductor/evidence-kept.ts";
import { routingInput } from "../conductor/route.ts";
import { loadPrices } from "../ledger/prices.ts";
import { readRepo, readReviewSettings, readRunLimits } from "../registry.ts";
import { usualTerms } from "../roles.ts";
import { readCases } from "./golden.ts";
import { type GradeSandbox, openGradeSandbox } from "./grade-sandbox.ts";
import { DEFAULTS, type Judge, type RunSummary, runBenchmark } from "./harness.ts";
import { type JudgeOptions, type OpenJudge, openJudge } from "./judge.ts";

/** This checkout: iStack's own routing, prices and golden set. */
const REPO = resolve(import.meta.dirname, "../../..");

export interface RunRequest {
  cases?: string[];
  repeats?: number;
  capUsd?: number;
  concurrency?: number;
  seed?: number;
  model?: string;
  attemptUsd?: number;
  attemptMinutes?: number;
  golden?: string;
  root?: string;
  /** Where the run's records are copied too: the container's folder from the host. */
  exportDir?: string;
  repo?: string;
}

export interface RunDeps {
  /** The environment workers start from; its HOME is the home folder. */
  env: NodeJS.ProcessEnv;
  /** Default: the platform's (openGradeSandbox), which refuses where there is none. */
  gradeSandbox?: GradeSandbox;
  signal?: AbortSignal;
  say: (line: string) => void;
  /** Tests' own reviewer; by default the one that judges real PRs (judge.ts). */
  judge?: Judge;
}

/** Only the cases named in `ids`, when given; an unknown id throws. */
export function pick<T extends { id: string }>(cases: T[], ids: string[] | undefined): T[] {
  if (!ids) return cases;
  const unknown = ids.filter((id) => !cases.some((one) => one.id === id));
  if (unknown.length > 0) throw new Error(`No case ${unknown.join(", ")}`);
  return cases.filter((one) => ids.includes(one.id));
}

/**
 * The live engine's state, denied to every attempt's sandbox: what ~/.istack holds now but
 * `bench/`, and the files the engine makes there (or where ISTACK_* moves them) whether or not they
 * exist yet.
 */
export async function liveFiles(home: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const dir = join(home, ".istack");
  const known = [
    ...["conductor.db", "ledger.jsonl", "settings"],
    ...["mirrors", "runs", "work", "conversations", "checks", "cloud", "evidence"],
  ];
  const names = await readdir(dir).catch(() => [] as string[]);
  const db = env.ISTACK_DB;
  const beside = [conversationsBeside, cloudBeside, evidenceBeside];
  const kept = db ? [...beside.map((of) => of(db)), join(dirname(db), "checks")] : [];
  const moved = [db, ...kept, env.ISTACK_LEDGER, env.ISTACK_SETTINGS].filter(Boolean);
  const files = [...known, ...names.filter((name) => name !== "bench")].map((name) =>
    join(dir, name),
  );
  const all = [...files, ...(moved as string[])];
  const sqlite = all
    .filter((file) => file.endsWith(".db"))
    .flatMap((db) => [`${db}-wal`, `${db}-shm`]);
  return [...new Set([...all, ...sqlite])];
}

/**
 * The run's folder, the repo and the golden set must be in the home folder: the worker sandbox
 * hides it, so an attempt can't read another's clone or config, the source repo's history or the
 * hidden tests.
 */
async function insideHome(home: string, paths: Record<string, string>) {
  const real = await realpath(home);
  for (const [flag, path] of Object.entries(paths)) {
    const at = await realpath(path).catch(() => resolve(path));
    const inside = relative(real, at);
    if (!inside || inside.startsWith("..") || inside.startsWith("/")) {
      throw new Error(`--${flag} ${path} must be inside the home folder ${home}`);
    }
  }
}

async function claudeVersion(env: NodeJS.ProcessEnv): Promise<string> {
  const run = promisify(execFile);
  const { stdout } = await run("claude", ["--version"], { timeout: 30_000, env });
  return stdout.trim();
}

/** The request's choices, the defaults where it makes none: both arms run one model, the `usual` one. */
function defaults(request: RunRequest, usual: string) {
  return {
    repeats: request.repeats ?? DEFAULTS.repeats,
    capUsd: request.capUsd ?? DEFAULTS.capUsd,
    concurrency: Math.max(1, request.concurrency ?? DEFAULTS.concurrency),
    seed: request.seed ?? randomBytes(4).readUInt32BE(),
    model: request.model ?? usual,
  };
}

function summaryLine(summary: RunSummary): string {
  const stopped = summary.unscheduled
    ? `; ${summary.unscheduled} block(s) not started: the run cap couldn't cover them`
    : "";
  const skipped = summary.skipped.map((line) => `\nSkipped ${line}`).join("");
  const results = join(summary.runDir, "results.jsonl");
  return `${summary.results.length} attempts, $${summary.spentUsd.toFixed(2)}${stopped}. Results: ${results}${skipped}`;
}

/** The run's judge: a test's own, or the reviewer that judges real PRs, with a folder of its own. */
async function runJudge(
  deps: RunDeps,
  registry: string,
  options: Omit<JudgeOptions, "settings">,
): Promise<OpenJudge> {
  const given = deps.judge;
  if (!given) return openJudge({ settings: await readReviewSettings(registry), ...options });
  return {
    places: given.places ?? [],
    maxUsd: (golden) => given.maxUsd(golden),
    review: (input) => given.review(input),
    close: async () => {},
  };
}

/** Runs golden cases in both arms; answers the summary line. */
export async function runCommand(request: RunRequest, deps: RunDeps): Promise<string> {
  const { env } = deps;
  const home = env.HOME ?? homedir();
  const registry = join(REPO, ".istack", "agents.yaml");
  const goldenDir = resolve(request.golden ?? join(REPO, "bench", "golden"));
  const root = resolve(request.root ?? join(home, ".istack", "bench"));
  const repo = resolve(request.repo ?? REPO);
  const exportDir = request.exportDir && resolve(request.exportDir);
  await insideHome(home, { root, repo, golden: goldenDir });
  if (exportDir) await insideHome(home, { export: exportDir });
  const cases = pick(await readCases(goldenDir), request.cases);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runId = `${stamp}-${randomBytes(3).toString("hex")}`;
  const runDir = join(root, runId);
  const limits = await readRunLimits(registry);
  const sandbox = deps.gradeSandbox ?? (await openGradeSandbox());
  // What the reviewer may never read: the run's records, the golden set and the checkout.
  const denied = [runDir, goldenDir, repo, ...(exportDir ? [exportDir] : [])];
  let judge: OpenJudge | null = null;
  try {
    judge = await runJudge(deps, registry, {
      attemptUsd: request.attemptUsd,
      repo,
      env,
      engineFiles: denied,
    });
    const summary = await runBenchmark({
      repo,
      slug: await readRepo(registry),
      cases,
      runDir,
      runId,
      ...defaults(request, (await usualTerms(registry)).model),
      routing: await routingInput(registry, join(runDir, "settings")),
      hardMultiplier: limits.hard_multiplier,
      maxAttempts: limits.max_failed_attempts,
      prices: await loadPrices(join(REPO, ".istack", "prices.yaml")),
      env,
      claude: "claude",
      claudeVersion: await claudeVersion(env),
      liveFiles: await liveFiles(home, env),
      attemptCaps: { usd: request.attemptUsd, minutes: request.attemptMinutes },
      gradeSandbox: sandbox,
      exportDir,
      signal: deps.signal,
      judge,
      say: deps.say,
    });
    return summaryLine(summary);
  } finally {
    await judge?.close();
    if (!deps.gradeSandbox) await sandbox.close();
  }
}
