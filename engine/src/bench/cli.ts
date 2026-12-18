// The benchmark's command line: `node engine/src/bench/cli.ts <validate|run|report|review>`. See
// docs/architecture.md, "Benchmark scoring" and "Benchmark runs", and bench/golden/README.md.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { runCli } from "../cli-run.ts";
import { routingInput } from "../conductor/route.ts";
import { loadPrices } from "../ledger/prices.ts";
import { readRepo, readRunLimits } from "../registry.ts";
import { readCases } from "./golden.ts";
import { DEFAULTS, PINNED_MODEL, runBenchmark } from "./harness.ts";
import { renderBenchReport } from "./report.ts";
import { ARMS, type Arm, foldResults, readResults } from "./results.ts";
import { startReview } from "./review.ts";
import { renderResults, validateCases } from "./validate.ts";

const REPO = resolve(import.meta.dirname, "../../..");

const USAGE = `Usage:
  node engine/src/bench/cli.ts validate [--cases <dir>] [--only <id,id>] [--concurrency <n>] [--work <dir>] [--keep]
  node engine/src/bench/cli.ts run [--cases <id,id>] [--repeats 3] [--cap-usd 600] [--concurrency 2] [--attempt-usd <n>] [--attempt-minutes <n>] [--seed <n>] [--golden <dir>] [--root ~/.istack/bench] [--repo <checkout>]
  node engine/src/bench/cli.ts report --results <results.jsonl> [--treatment istack] [--reference control] [--seed 1] [--out <file.md>]
  node engine/src/bench/cli.ts review --results <results.jsonl> --golden <bench/golden> [--arms istack,control] [--seed <n>] [--port 0]`;

function fail(message: string): never {
  throw new Error(`${message}\n${USAGE}`);
}

function arm(value: string | undefined, fallback: Arm): Arm {
  const name = value ?? fallback;
  return ARMS.includes(name as Arm) ? (name as Arm) : fail(`unknown arm "${name}"`);
}

function amount(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fail(`--${name} must be a number above 0`);
}

function whole(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : fail(`--${name} must be a whole number`);
}

/** A seed from the run ids, so a review restarted on the same run shows the same sample. */
function runSeed(runs: string[]): number {
  return Number.parseInt(createHash("sha256").update(runs.join(",")).digest("hex").slice(0, 8), 16);
}

const FLAGS = [
  "results",
  "treatment",
  "reference",
  "seed",
  "out",
  "golden",
  "arms",
  "port",
  "cases",
  "only",
  "concurrency",
  "work",
  "repeats",
  "cap-usd",
  "attempt-usd",
  "attempt-minutes",
  "root",
  "repo",
  "model",
];
const OPTIONS = {
  ...Object.fromEntries(FLAGS.map((flag) => [flag, { type: "string" as const }])),
  keep: { type: "boolean" as const },
};

type Attempts = ReturnType<typeof foldResults>;
type Values = Record<string, string | undefined> & { keep?: boolean };

/** Each case runs its suite, which uses several cores; a third of the machine per case. */
function defaultConcurrency(): number {
  return Math.max(1, Math.floor(availableParallelism() / 3));
}

/** Checks the golden set before a benchmark run, with no model tokens; exit 1 if a case fails. */
async function validate(values: Values): Promise<string> {
  const concurrency = whole("concurrency", values.concurrency) ?? defaultConcurrency();
  if (concurrency < 1) fail("--concurrency must be at least 1");
  const all = await readCases(resolve(values.cases ?? join(REPO, "bench", "golden")));
  const cases = pick(all, values.only);
  const { workRoot, results } = await validateCases(cases, {
    repo: REPO,
    workRoot: values.work,
    concurrency,
    keep: values.keep,
  });
  if (results.some((result) => !result.ok)) process.exitCode = 1;
  const kept = values.keep ? `\nThrowaway repos kept in ${workRoot}` : "";
  return `${renderResults(results)}${kept}`;
}

/** The live engine's state in ~/.istack, everything but the bench runs: denied to every attempt. */
async function liveFiles(): Promise<string[]> {
  const dir = join(homedir(), ".istack");
  const names = await readdir(dir).catch(() => [] as string[]);
  return names.filter((name) => name !== "bench").map((name) => join(dir, name));
}

async function claudeVersion(): Promise<string> {
  const { stdout } = await promisify(execFile)("claude", ["--version"], { timeout: 30_000 });
  return stdout.trim();
}

/** Only the cases named in `--cases`, when it is given. */
function pick<T extends { id: string }>(cases: T[], ids: string | undefined): T[] {
  if (!ids) return cases;
  const only = ids.split(",");
  const unknown = only.filter((id) => !cases.some((one) => one.id === id));
  if (unknown.length > 0) fail(`No case ${unknown.join(", ")}`);
  return cases.filter((one) => only.includes(one.id));
}

/** Runs golden cases in both arms; see docs/architecture.md, "Benchmark runs". */
async function runCases(values: Values): Promise<string> {
  const registry = join(REPO, ".istack", "agents.yaml");
  const golden = await readCases(resolve(values.golden ?? join(REPO, "bench", "golden")));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runId = `${stamp}-${randomBytes(3).toString("hex")}`;
  const runDir = join(resolve(values.root ?? join(homedir(), ".istack", "bench")), runId);
  const limits = await readRunLimits(registry);
  const summary = await runBenchmark({
    repo: resolve(values.repo ?? REPO),
    slug: await readRepo(registry),
    cases: pick(golden, values.cases),
    runDir,
    runId,
    repeats: whole("repeats", values.repeats) ?? DEFAULTS.repeats,
    capUsd: amount("cap-usd", values["cap-usd"]) ?? DEFAULTS.capUsd,
    concurrency: Math.max(1, whole("concurrency", values.concurrency) ?? DEFAULTS.concurrency),
    seed: whole("seed", values.seed) ?? randomBytes(4).readUInt32BE(),
    model: values.model ?? PINNED_MODEL,
    routing: await routingInput(registry, join(runDir, "settings")),
    hardMultiplier: limits.hard_multiplier,
    maxAttempts: limits.max_failed_attempts,
    prices: await loadPrices(join(REPO, ".istack", "prices.yaml")),
    env: process.env,
    claude: "claude",
    claudeVersion: await claudeVersion(),
    liveFiles: await liveFiles(),
    attemptCaps: {
      usd: amount("attempt-usd", values["attempt-usd"]),
      minutes: amount("attempt-minutes", values["attempt-minutes"]),
    },
    say: (line) => console.log(line),
  });
  const stopped = summary.unscheduled
    ? `; ${summary.unscheduled} block(s) not started: the run cap couldn't cover them`
    : "";
  const skipped = summary.skipped.map((line) => `\nSkipped ${line}`).join("");
  const results = join(summary.runDir, "results.jsonl");
  return `${summary.results.length} attempts, $${summary.spentUsd.toFixed(2)}${stopped}. Results: ${results}${skipped}`;
}

async function report(values: Values, attempts: Attempts): Promise<string> {
  const treatment = arm(values.treatment, "istack");
  const reference = arm(values.reference, "control");
  const seed = whole("seed", values.seed) ?? 1;
  const text = renderBenchReport(attempts, { treatment, reference, seed });
  if (!values.out) return text;
  await writeFile(values.out, text);
  return `Wrote ${values.out}`;
}

async function review(values: Values, attempts: Attempts, results: string): Promise<string> {
  const [a, b] = (values.arms ?? "istack,control").split(",");
  const seed =
    whole("seed", values.seed) ?? runSeed([...new Set(attempts.map((x) => x.run))].sort());
  const golden = values.golden ?? fail("--golden is required");
  const port = whole("port", values.port) ?? 0;
  const started = await startReview({
    results,
    golden,
    seed,
    arms: [arm(a, "istack"), arm(b, "control")],
    port,
  });
  return `Blinded review at ${started.url}: ${started.remaining} of ${started.total} reviews left. Ctrl-C to stop.`;
}

async function main(argv: string[]): Promise<string> {
  const [command, ...args] = argv;
  const values = parseArgs({ args, options: OPTIONS }).values as Values;
  if (command === "validate") return validate(values);
  if (command === "run") return runCases(values);
  if (command !== "report" && command !== "review") {
    return fail(`Unknown command ${JSON.stringify(command)}`);
  }
  const results = values.results ?? fail("--results is required");
  const attempts = foldResults(await readResults(results));
  return command === "report" ? report(values, attempts) : review(values, attempts, results);
}

runCli(main);
