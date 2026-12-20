// The benchmark's command line: `node engine/src/bench/cli.ts <validate|run|report|review>`. See
// docs/architecture.md, "Benchmark scoring" and "Benchmark runs", and bench/golden/README.md.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runCli } from "../cli-run.ts";
import { requireContainer } from "./container.ts";
import { comparisonGaps } from "./gaps.ts";
import { readCases } from "./golden.ts";
import { renderBenchReport } from "./report.ts";
import { ARMS, type Arm, foldResults, type ResultLine, readResults } from "./results.ts";
import { startReview } from "./review.ts";
import { pick, runCommand } from "./run-command.ts";
import { renderResults, validateCases } from "./validate.ts";

const REPO = resolve(import.meta.dirname, "../../..");

const USAGE = `Usage:
  node engine/src/bench/cli.ts validate [--cases <dir>] [--only <id,id>] [--concurrency <n>] [--work <dir>] [--keep]
  node engine/src/bench/cli.ts run [--cases <id,id>] [--repeats 3] [--cap-usd 600] [--concurrency 2] [--attempt-usd <n>] [--attempt-minutes <n>] [--seed <n>] [--golden <dir>] [--root ~/.istack/bench] [--export <dir>] [--repo <checkout>]   (only in the container: bench/container/run.sh run ...)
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
  "export",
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
  const cases = pick(all, values.only?.split(","));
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

/** Runs golden cases in both arms; Ctrl-C or SIGTERM stops the attempts running and starts no more. */
async function runCases(values: Values): Promise<string> {
  await requireContainer();
  const stop = new AbortController();
  // Every signal is handled, so a second Ctrl-C can't kill the run before it has cleaned up.
  const onSignal = () => {
    console.log(
      stop.signal.aborted
        ? "Still stopping: the running attempts are being recorded and cleaned up."
        : "Stopping: the running attempts are stopped, recorded and cleaned up.",
    );
    stop.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    return await runCommand(
      {
        cases: values.cases?.split(","),
        repeats: whole("repeats", values.repeats),
        capUsd: amount("cap-usd", values["cap-usd"]),
        concurrency: whole("concurrency", values.concurrency),
        seed: whole("seed", values.seed),
        model: values.model,
        attemptUsd: amount("attempt-usd", values["attempt-usd"]),
        attemptMinutes: amount("attempt-minutes", values["attempt-minutes"]),
        golden: values.golden,
        root: values.root,
        exportDir: values.export,
        repo: values.repo,
      },
      { env: process.env, signal: stop.signal, say: (line) => console.log(line) },
    );
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

async function report(values: Values, lines: ResultLine[]): Promise<string> {
  const treatment = arm(values.treatment, "istack");
  const reference = arm(values.reference, "control");
  const seed = whole("seed", values.seed) ?? 1;
  const text = renderBenchReport(foldResults(lines), {
    treatment,
    reference,
    seed,
    gaps: comparisonGaps(lines, [treatment, reference]),
  });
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
  const lines = await readResults(results);
  return command === "report" ? report(values, lines) : review(values, foldResults(lines), results);
}

runCli(main);
