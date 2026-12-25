// `pnpm ledger <record|mark|report>`: the attempt ledger's command line. See docs/architecture.md.
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPORT_WINDOWS, type ReportWindow, settingsPath } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { runGh } from "../gh.ts";
import { registryPath } from "../registry.ts";
import { reposOf, reposOn, sameRepo } from "../repos.ts";
import { claudeCodeReader } from "./claude-code.ts";
import { ledgerPath, type Outcome, readLedger } from "./ledger.ts";
import { loadPrices } from "./prices.ts";
import { markOutcome, recordAttempt } from "./record.ts";
import { renderReport } from "./report.ts";

const USAGE = `Usage:
  pnpm ledger record --pr <n> [--review-minutes <n>] [--transcript <file>] [--from <ISO time>] [--to <ISO time>] [--repo <owner/name>]
  pnpm ledger mark --pr <n> --outcome <merged|closed|reverted> [--repo <owner/name>]
  pnpm ledger report --window <7d|30d|all>`;

const MARKS: Outcome[] = ["merged", "closed", "reverted"];

function fail(message: string): never {
  throw new Error(`${message}\n${USAGE}`);
}

function prNumber(value: string | undefined): number {
  const pr = Number(value);
  return Number.isSafeInteger(pr) && pr > 0 ? pr : fail("--pr must be a PR number");
}

function optionalTime(name: string, value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? fail(`--${name} must be an ISO time`) : at;
}

function optionalMinutes(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes >= 0
    ? minutes
    : fail("--review-minutes must be a number");
}

/** The repo a pull request is of: iStack's own, or the one of `--repo`, which must be on. */
async function whose(
  asked: string | undefined,
): Promise<{ repo: string; own: string; several: boolean }> {
  const repos = await reposOf(settingsPath(process.env), registryPath(import.meta.dirname));
  const repo = asked ? reposOn(repos).find((one) => sameRepo(one, asked)) : repos.own;
  return {
    repo: repo ?? fail(`--repo must be one iStack is on for, not ${asked}`),
    own: repos.own,
    several: repos.others.length > 0,
  };
}

async function main(argv: string[]): Promise<string> {
  const [command, ...args] = argv;
  const { values } = parseArgs({
    args,
    options: {
      pr: { type: "string" },
      transcript: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      "review-minutes": { type: "string" },
      outcome: { type: "string" },
      window: { type: "string" },
      repo: { type: "string" },
    },
  });
  const ledger = ledgerPath();
  const now = () => new Date();
  if (command === "record") {
    const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const deps = {
      ledger,
      now,
      gh: runGh(),
      ...(await whose(values.repo)),
      reader: claudeCodeReader(join(claudeHome, "projects")),
      prices: await loadPrices(),
    };
    const options = {
      pr: prNumber(values.pr),
      transcript: values.transcript,
      from: optionalTime("from", values.from),
      to: optionalTime("to", values.to),
      reviewMinutes: optionalMinutes(values["review-minutes"]),
    };
    const row = await recordAttempt(options, deps);
    return `Recorded PR ${row.pr}: ${row.models.join(", ")}, $${row.usd.toFixed(2)}, ${row.outcome}`;
  }
  if (command === "mark") {
    const outcome = values.outcome as Outcome;
    if (!MARKS.includes(outcome)) fail("--outcome must be merged, closed or reverted");
    const deps = { ledger, now, ...(await whose(values.repo)) };
    const line = await markOutcome(prNumber(values.pr), outcome, deps);
    return `Marked PR ${line.pr} ${line.outcome}`;
  }
  if (command === "report") {
    const window = values.window as ReportWindow;
    if (!REPORT_WINDOWS.includes(window)) fail("--window must be 7d, 30d or all");
    return renderReport(await readLedger(ledger), window, now());
  }
  return fail(`Unknown command ${JSON.stringify(command)}`);
}

runCli(main);
