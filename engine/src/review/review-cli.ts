// `pnpm review --pr <n> [--adapter fake|claude] [--post]`: review one PR of the repo
// `.istack/agents.yaml` names, now, from any folder, and print the result. Only `--post` writes to
// GitHub: it marks an older review comment stale, then posts or edits the one review comment, and
// never when the PR's head moved during the review. `ISTACK_REMOTE_URL` overrides where git fetches
// the PR from (tests). See docs/plans/reviewer-v1.md.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { runCli } from "../cli-run.ts";
import { type Gh, runGh } from "../gh.ts";
import { readRepo, registryPath } from "../registry.ts";
import { claudeReviewer } from "./claude.ts";
import { linkablePaths, markStale, postReview, renderReview } from "./comment.ts";
import { fakeReviewer } from "./fake.ts";
import { gatherInput, viewPr } from "./gather.ts";
import { type Reviewer, type ReviewInput, runReview } from "./port.ts";
import type { ReviewResult } from "./result.ts";

const USAGE =
  "Usage: pnpm review --pr <n> [--adapter fake|claude] [--post] [--model <id>] [--effort <level>] [--transcript <file>]";

/** A review's budget by the ticket's size, the plan's defaults (`review:` in agents.yaml later). */
const BUDGETS: Record<string, { minutes: number; usd: number }> = {
  S: { minutes: 20, usd: 5 },
  M: { minutes: 40, usd: 10 },
};

/** The engine's state files that ISTACK_* moves out of `~/.istack`, denied to the reviewer. */
const engineFiles = (env: NodeJS.ProcessEnv) =>
  ["ISTACK_SETTINGS", "ISTACK_LEDGER", "ISTACK_DB"].flatMap((name) => env[name] ?? []);

function adapter(name: string, model?: string, effort?: string): Reviewer {
  if (name === "fake") return fakeReviewer();
  if (name === "claude")
    return claudeReviewer({ model, effort, engineFiles: engineFiles(process.env) });
  throw new Error(`unknown adapter ${name}: fake or claude\n${USAGE}`);
}

const budgetFor = (size: string | null) => BUDGETS[size ?? ""] ?? { minutes: 40, usd: 10 };

/** Posts the review unless the PR's head moved since it was judged; says what happened. */
async function post(gh: Gh, input: ReviewInput, result: ReviewResult) {
  const { repo, number: pr } = input.pr;
  const now = (await viewPr(gh, repo, pr)).headRefOid;
  if (now !== result.reviewedHead) {
    await markStale(gh, repo, pr, now);
    return `Not posted: the PR's head moved to ${now} during the review.`;
  }
  const diff = await readFile(input.pr.diff, "utf8");
  const linkable = await linkablePaths(result.findings, diff, input.pr.clone);
  const body = renderReview(result, repo, input.proof.ci.runId, linkable);
  const { id, action } = await postReview(gh, repo, pr, body);
  return `Review comment ${action} (id ${id}).`;
}

export async function main(argv: string[], gh: Gh = runGh()): Promise<string> {
  const { values } = parseArgs({
    options: {
      pr: { type: "string" },
      adapter: { type: "string", default: "fake" },
      post: { type: "boolean", default: false },
      model: { type: "string" },
      effort: { type: "string" },
      transcript: { type: "string" },
    },
    args: argv,
  });
  const pr = Number(values.pr);
  if (!Number.isSafeInteger(pr) || pr < 1) throw new Error(USAGE);
  const reviewer = adapter(values.adapter, values.model, values.effort);
  const repo = await readRepo(registryPath(import.meta.dirname));
  const transcript = values.transcript ? await readFile(values.transcript, "utf8") : null;
  const dir = await mkdtemp(join(tmpdir(), "istack-review-"));
  try {
    const signal = new AbortController().signal;
    const url = process.env.ISTACK_REMOTE_URL; // tests: a local repository standing in for GitHub
    const request = { gh, repo, pr, dir, url, env: process.env, transcript, budgetFor, signal };
    const input = await gatherInput(request);
    if (values.post) await markStale(gh, repo, pr, input.pr.head);
    const result = await runReview(reviewer, input);
    const posted = values.post ? await post(gh, input, result) : "Not posted (no --post).";
    return `${JSON.stringify(result, null, 2)}\n${posted}`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) runCli((argv) => main(argv));
