// The benchmark's command line: `node engine/src/bench/cli.ts <report|review>`. See
// docs/architecture.md, "Benchmark scoring".
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runCli } from "../cli-run.ts";
import { renderBenchReport } from "./report.ts";
import { ARMS, type Arm, foldResults, readResults } from "./results.ts";
import { startReview } from "./review.ts";

const USAGE = `Usage:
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

const FLAGS = ["results", "treatment", "reference", "seed", "out", "golden", "arms", "port"];
const OPTIONS = Object.fromEntries(FLAGS.map((flag) => [flag, { type: "string" as const }]));

async function main(argv: string[]): Promise<string> {
  const [command, ...args] = argv;
  const values = parseArgs({ args, options: OPTIONS }).values as Record<string, string | undefined>;
  const results = values.results ?? fail("--results is required");
  const attempts = foldResults(await readResults(results));
  if (command === "report") {
    const treatment = arm(values.treatment, "istack");
    const reference = arm(values.reference, "control");
    const seed = whole("seed", values.seed) ?? 1;
    const report = renderBenchReport(attempts, { treatment, reference, seed });
    if (!values.out) return report;
    await writeFile(values.out, report);
    return `Wrote ${values.out}`;
  }
  if (command === "review") {
    const [a, b] = (values.arms ?? "istack,control").split(",");
    const seed =
      whole("seed", values.seed) ?? runSeed([...new Set(attempts.map((x) => x.run))].sort());
    const golden = values.golden ?? fail("--golden is required");
    const port = whole("port", values.port) ?? 0;
    const review = await startReview({
      results,
      golden,
      seed,
      arms: [arm(a, "istack"), arm(b, "control")],
      port,
    });
    return `Blinded review at ${review.url}: ${review.remaining} of ${review.total} reviews left. Ctrl-C to stop.`;
  }
  return fail(`Unknown command ${JSON.stringify(command)}`);
}

runCli(main);
