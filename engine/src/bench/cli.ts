// The benchmark's command line: `node engine/src/bench/cli.ts <validate|report|review>`. See
// docs/architecture.md, "Benchmark scoring", and bench/golden/README.md.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runCli } from "../cli-run.ts";
import { readCases } from "./golden.ts";
import { renderBenchReport } from "./report.ts";
import { ARMS, type Arm, foldResults, readResults } from "./results.ts";
import { startReview } from "./review.ts";
import { renderResults, validateCases } from "./validate.ts";

const REPO = resolve(import.meta.dirname, "../../..");

const USAGE = `Usage:
  node engine/src/bench/cli.ts validate [--cases <dir>] [--only <id,id>] [--concurrency <n>] [--work <dir>] [--keep]
  node engine/src/bench/cli.ts report --results <results.jsonl> [--treatment istack] [--reference control] [--seed 1] [--out <file.md>]
  node engine/src/bench/cli.ts review --results <results.jsonl> --golden <bench/golden> [--arms istack,control] [--seed <n>] [--port 0]`;

function fail(message: string): never {
  throw new Error(`${message}\n${USAGE}`);
}

function arm(value: string | undefined, fallback: Arm): Arm {
  const name = value ?? fallback;
  return ARMS.includes(name as Arm) ? (name as Arm) : fail(`unknown arm "${name}"`);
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
  let cases = await readCases(resolve(values.cases ?? join(REPO, "bench", "golden")));
  if (values.only) {
    const only = values.only.split(",");
    const unknown = only.filter((id) => !cases.some((one) => one.id === id));
    if (unknown.length > 0) fail(`No case ${unknown.join(", ")}`);
    cases = cases.filter((one) => only.includes(one.id));
  }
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
  if (command !== "report" && command !== "review") {
    return fail(`Unknown command ${JSON.stringify(command)}`);
  }
  const results = values.results ?? fail("--results is required");
  const attempts = foldResults(await readResults(results));
  return command === "report" ? report(values, attempts) : review(values, attempts, results);
}

runCli(main);
