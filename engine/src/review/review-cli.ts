// `pnpm review --pr <n> [--repo <owner>/<name>] [--adapter fake|fresh-agent] [--post]`: review one PR of the
// repo `.istack/agents.yaml` names, or of another that is on, now, from any folder, and print the result. Only `--post` writes to
// GitHub: it marks an older review comment stale, then posts or edits the one review comment, and
// never when the PR's head moved during the review. `ISTACK_REMOTE_URL` overrides where git fetches
// the PR from (tests). See docs/plans/reviewer-v1.md.

import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { settingsPath } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { removeTemp } from "../conductor/delete.ts";
import { storePath } from "../conductor/store.ts";
import { type Gh, runGh } from "../gh.ts";
import { everyPlace, othersTemps } from "../kept-places.ts";
import { ledgerPath } from "../ledger/ledger.ts";
import { apart, guarded } from "../private-names.ts";
import { readRepo, readReviewSettings, registryPath, reviewBudget } from "../registry.ts";
import { askedRepo, type Repos, readRepos, remoteUrl } from "../repos.ts";
import { linkablePaths, markStale, postReview, renderReview } from "./comment.ts";
import { fakeReviewer } from "./fake.ts";
import { gatherInput, viewPr } from "./gather.ts";
import { type Reviewer, type ReviewInput, runReview } from "./port.ts";
import type { ReviewResult } from "./result.ts";
import { reviewerNamed, reviewers } from "./reviewers.ts";

const USAGE =
  "Usage: pnpm review --pr <n> [--repo <owner>/<name>] [--adapter fake|fresh-agent] [--post] [--model <id>] [--effort <level>] [--transcript <file>]";

/** How a user stops it: Ctrl-C, a `kill`, or the terminal closed. */
const STOPS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** All the engine keeps, wherever ISTACK_* puts it, denied to the reviewer. */
const engineFiles = (env: NodeJS.ProcessEnv) =>
  everyPlace({
    ...{
      ticketsFile: storePath(env),
      settingsFile: settingsPath(env),
      ledgerFile: ledgerPath(env),
    },
  });

function adapter(
  name: string,
  { model, effort }: { model?: string | undefined; effort?: string | undefined },
  repos: () => Promise<Repos>,
): Reviewer {
  if (name === "fake") return fakeReviewer();
  const checksDir = join(dirname(storePath(process.env)), "checks");
  const shut = () => othersTemps(repos);
  const real = reviewers({ model, effort, engineFiles: engineFiles(process.env), shut, checksDir });
  const found = reviewerNamed(real, name);
  if (found) return found;
  throw new Error(`unknown adapter ${name}: fake or ${real.map((one) => one.name)}\n${USAGE}`);
}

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

export async function main(argv: string[], any: Gh = runGh()): Promise<string> {
  const { values } = parseArgs({
    options: {
      pr: { type: "string" },
      repo: { type: "string" },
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
  const registry = registryPath(import.meta.dirname);
  const [own, settings] = await Promise.all([readRepo(registry), readReviewSettings(registry)]);
  const repos = () => readRepos(settingsPath(process.env), own);
  const repo = values.repo ? askedRepo(await repos(), values.repo) : own;
  const reviewer = adapter(values.adapter, values, repos);
  const gh = guarded(any, apart(any, repos));
  const budgetFor = (size: string | null) => reviewBudget(settings, size);
  const transcript = values.transcript ? await readFile(values.transcript, "utf8") : null;
  const dir = await mkdtemp(join(tmpdir(), "istack-review-"));
  const stopping = new AbortController();
  const { signal } = stopping;
  // The reviewer's claude is no part of this program's group: left alone it goes on, and spends.
  const stop = () => stopping.abort(new Error("Stopped: nothing was posted."));
  for (const name of STOPS) process.on(name, stop);
  try {
    const url = remoteUrl(process.env)?.(repo); // tests: a local repository standing in for GitHub
    const request = {
      ...{ gh, repo, pr, dir, url, env: process.env, transcript, budgetFor, signal },
      kinds: [], // nobody keeps them here
    };
    const input = await gatherInput(request);
    if (values.post) await markStale(gh, repo, pr, input.pr.head);
    const result = await runReview(reviewer, input);
    signal.throwIfAborted();
    const posted = values.post ? await post(gh, input, result) : "Not posted (no --post).";
    return `${JSON.stringify(result, null, 2)}\n${posted}`;
  } finally {
    await removeTemp(dir);
    for (const name of STOPS) process.off(name, stop);
  }
}

if (import.meta.main) runCli((argv) => main(argv));
