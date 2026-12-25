// `pnpm done-check --pr <n> [--repo <owner>/<name>] [--verdict <file>] [--json]`: Layer 6's done check on one
// PR of the repo `.istack/agents.yaml` names, or of another that is on, read from GitHub through gh. See docs/architecture.md.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { type EvidencePage, type Gate, settingsPath } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { type Gh, runGh } from "../gh.ts";
import { registryPath } from "../registry.ts";
import { repoFor } from "../repos.ts";
import { doneCheck } from "./done-check.ts";
import { readFacts } from "./facts.ts";
import { parseVerdict } from "./verdict.ts";

const USAGE =
  "Usage: pnpm done-check --pr <n> [--repo <owner>/<name>] [--verdict <ReviewResult JSON file>] [--json]";

const gate = (name: string, { state, summary, link }: Gate) =>
  `${name}: ${state}. ${summary}${link ? ` (${link})` : ""}`;

const list = (title: string, items: string[]) =>
  items.length === 0 ? [] : [`${title}:`, ...items.map((item) => `  - ${item}`)];

function result(page: EvidencePage): string {
  if (page.done) return page.flags.length ? "DONE, flagged" : "DONE";
  return page.gatesPass && page.verdict === null
    ? "NOT DONE: gates pass, not reviewed"
    : "NOT DONE";
}

/** The page as text for a terminal. Its PR text is already plain (see `plain` in done-check.ts). */
export function renderText(page: EvidencePage): string {
  const { pr, ticket, verdict } = page;
  const review = verdict
    ? `${verdict.verdict} by ${verdict.adapter} on ${verdict.reviewedHead.slice(0, 7)}` +
      `${verdict.current ? "" : " (stale)"}, ${verdict.findings} findings. ${verdict.summary}`
    : "none given";
  const criteria = page.criteria.flatMap((c) => [
    `  ${c.id} ${c.status}: ${c.text}`,
    `     why: ${c.why}`,
    ...c.proof.map((p) => `     ${p.ok ? "ok" : "not ok"} ${p.kind} ${p.name}: ${p.note}`),
    ...(c.review ? [`     reviewer: ${c.review}`] : []),
  ]);
  return [
    `PR #${pr.number}: ${pr.title} (${pr.link})`,
    `Head ${pr.head}`,
    ticket ? `Ticket #${ticket.number}: ${ticket.title} (${ticket.link})` : "Ticket: none",
    `Result: ${result(page)}`,
    ...list("Reasons", page.reasons),
    ...list("Flags", page.flags),
    gate("CI", page.ci),
    gate("test-guard", page.guard),
    `Proof comment: ${page.proofComment.state}${page.proofComment.link ? ` (${page.proofComment.link})` : ""}`,
    `Review: ${review}`,
    ...(criteria.length ? ["Criteria:", ...criteria] : []),
  ].join("\n");
}

function prNumber(value: string | undefined): number {
  const pr = Number(value);
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error(`--pr must be a PR number\n${USAGE}`);
  return pr;
}

/** The verdict file parsed, or why it doesn't fit; a file that can't be read is an error. */
async function verdictFrom(file: string | undefined) {
  if (file === undefined) return null;
  const text = await readFile(file, "utf8");
  try {
    return parseVerdict(JSON.parse(text));
  } catch {
    return "not JSON";
  }
}

export async function main(argv: string[], gh: Gh = runGh()): Promise<string> {
  const { values } = parseArgs({
    args: argv,
    options: {
      pr: { type: "string" },
      repo: { type: "string" },
      verdict: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const pr = prNumber(values.pr);
  const verdict = await verdictFrom(values.verdict);
  const registry = registryPath(import.meta.dirname);
  const repo = await repoFor(settingsPath(process.env), registry, values.repo);
  const page = doneCheck(await readFacts(gh, repo, pr), verdict);
  return values.json ? JSON.stringify(page, null, 2) : renderText(page);
}

if (import.meta.main) runCli(main);
