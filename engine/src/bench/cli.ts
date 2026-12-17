// `node engine/src/bench/cli.ts validate`: checks the golden set before a benchmark run. See
// bench/golden/README.md.
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runCli } from "../cli-run.ts";
import { readCases } from "./golden.ts";
import { renderResults, validateCases } from "./validate.ts";

const REPO = resolve(import.meta.dirname, "../../..");

const USAGE = `Usage:
  node engine/src/bench/cli.ts validate [--cases <dir>] [--only <id,id>] [--concurrency <n>] [--work <dir>] [--keep]`;

function fail(message: string): never {
  throw new Error(`${message}\n${USAGE}`);
}

/** Each case runs its suite, which uses several cores; a third of the machine per case. */
function defaultConcurrency(): number {
  return Math.max(1, Math.floor(availableParallelism() / 3));
}

async function main(argv: string[]): Promise<string> {
  const [command, ...args] = argv;
  if (command !== "validate") fail(`Unknown command ${JSON.stringify(command)}`);
  const { values } = parseArgs({
    args,
    options: {
      cases: { type: "string" },
      only: { type: "string" },
      concurrency: { type: "string" },
      work: { type: "string" },
      keep: { type: "boolean" },
    },
  });
  const concurrency =
    values.concurrency === undefined ? defaultConcurrency() : Number(values.concurrency);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) fail("--concurrency must be a number");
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

runCli(main);
