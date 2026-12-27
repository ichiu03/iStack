// What the done check reads from GitHub, through `gh` and the user's login: the PR and the ticket it
// closes, CI's run on the head (found by workflow path, through the Actions API), the head's
// `test-guard` status, CI's proof comment, and, only when the PR names them, the head's files and
// the screenshots in CI's `e2e-results`. Every `gh` command that takes `-R` gets it; `gh api` takes
// none, so its endpoints start `repos/<owner>/<name>/`. All of it is untrusted data.

import { lstat, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  E2E_ARTIFACT,
  type Job,
  MAX_ARTIFACT_BYTES,
  type Run,
  skipReason,
} from "../../../ci/proof-comment.ts";
import { removeTemp } from "../conductor/delete.ts";
import { forRepo, type Gh } from "../gh.ts";
import { isOwnRepo } from "../repos.ts";
import { type CiEnd, ciEnd } from "./ci-end.ts";
import { proofRefs, proofRows } from "./markdown.ts";

export interface CommitStatus {
  context: string;
  state: string;
  description: string | null;
  target_url: string | null;
}

export interface IssueComment {
  id: number;
  body?: string;
  user: { login: string } | null;
}

export interface PrFacts {
  repo: string;
  /** It is iStack's own repo, whose settings say which tests are run. */
  is_own: boolean;
  number: number;
  title: string;
  body: string;
  head: string;
  /** The issues of this repo the PR closes ("Closes #n"), as GitHub links them. */
  closes: number[];
  /** The ticket, when the PR closes exactly one, or the one the conductor ran it for. */
  ticket: { number: number; title: string; body: string } | null;
  /** The ticket the conductor opened the PR for: the PR must close it and no other. */
  routed?: number;
  /** CI's latest run on the head, or null when none has started. */
  run: Run | null;
  jobs: Job[];
  /** GitHub says that the run has more jobs than those. */
  more_jobs?: boolean;
  /** Set once CI brings nothing more by itself. */
  ended?: CiEnd;
  statuses: CommitStatus[];
  comments: IssueComment[];
  /** Every file at the head, read only when a row names a test; null otherwise. */
  files: string[] | null;
  /** The `e2e-results` artifact's files, read only when a row names a screenshot. */
  screenshots: Shots | { error: string } | null;
  /** The files kept of what the ticket's runs showed (keptFiles), where whoever asks knows them. */
  kept?: string[];
}

interface JobsPage {
  jobs: Job[];
  total_count?: number;
}

const NO_JOBS: JobsPage = { jobs: [] };

/** A pull request as GitHub has it now, for its CI. */
export interface PrOnGithub {
  headRefOid: string;
  updatedAt?: string;
  url?: string;
}

interface PullView extends PrOnGithub {
  number: number;
  title: string;
  body: string;
  closingIssuesReferences: {
    number: number;
    repository: { name: string; owner: { login: string } };
  }[];
}

const PR_FIELDS = "number,title,body,headRefOid,updatedAt,url,closingIssuesReferences";

/** The repo's name as GitHub writes it now: iStack may have it in another case, or from before it was renamed. */
const nameOn = ({ url = "" }: PrOnGithub, repo: string) =>
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? repo;

/** `gh api` on an endpoint of this repo, every page of it, parsed. */
function api(gh: Gh, repo: string) {
  return async <T>(endpoint: string, paginate = false): Promise<T> => {
    const flags = paginate ? ["--paginate", "--slurp"] : [];
    return JSON.parse(await gh(["api", ...flags, `repos/${repo}/${endpoint}`])) as T;
  };
}

/** CI's latest run of `ci.yml` on the head, for a PR from this repo; matched by path, not name. */
async function ciRun(get: ReturnType<typeof api>, named: string, head: string) {
  const { workflow_runs } = await get<{ workflow_runs: Run[] }>(
    `actions/runs?head_sha=${head}&event=pull_request&per_page=100`,
  );
  const runs = workflow_runs.filter((run) => !skipReason(run, named) && run.head_sha === head);
  return runs.sort((a, b) => b.id - a.id)[0] ?? null;
}

/** CI on a pull request's head: its latest run, that run's jobs, and whether anything more comes of it. */
export async function ciOn(gh: Gh, repo: string, pr: PrOnGithub, now: Date) {
  const get = api(gh, repo);
  const run = await ciRun(get, nameOn(pr, repo), pr.headRefOid);
  const { jobs, total_count = 0 } = run
    ? await get<JobsPage>(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
    : NO_JOBS;
  const ended = ciEnd(repo, { run, jobs }, pr.updatedAt, now);
  return { run, jobs, more_jobs: total_count > jobs.length, ...(ended && { ended }) };
}

/** Every file in the head commit. */
async function headFiles(get: ReturnType<typeof api>, head: string): Promise<string[]> {
  const { tree, truncated } = await get<{
    tree: { path: string; type: string }[];
    truncated: boolean;
  }>(`git/trees/${head}?recursive=1`);
  if (truncated) throw new Error(`GitHub listed only part of ${head}'s files; too many to check`);
  return tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
}

/**
 * What an artifact may unzip to. gh does the unzipping, so this can't stop a zip bomb filling the
 * disk while it runs (the zip itself is capped first); it stops one being read as proof.
 */
const MAX_UNZIPPED_BYTES = 200 * 2 ** 20;
const MAX_UNZIPPED_FILES = 10_000;

async function unzippedBytes(dir: string, files: string[]) {
  let total = 0;
  for (const file of files) total += (await lstat(join(dir, file))).size;
  return total;
}

/** CI's `e2e-results` artifact: its id, and its files as paths in it. */
export interface Shots {
  artifactId: number;
  files: string[];
}

/**
 * CI's `e2e-results` artifact on that run of `repo`, downloaded to a temp folder that `read` gets
 * with its files, and that is deleted after; or why it couldn't be had.
 */
export async function withScreenshots<T>(
  gh: Gh,
  repo: string,
  runId: number,
  read: (shots: Shots, dir: string) => T | Promise<T>,
): Promise<T | { error: string }> {
  const { artifacts } = await api(
    gh,
    repo,
  )<{
    artifacts: { id: number; name: string; expired: boolean; size_in_bytes: number }[];
  }>(`actions/runs/${runId}/artifacts?name=${E2E_ARTIFACT}&per_page=100`);
  const artifact = artifacts.find((one) => one.name === E2E_ARTIFACT && !one.expired);
  if (!artifact) return { error: `CI uploaded no ${E2E_ARTIFACT} artifact on run ${runId}` };
  if (!(artifact.size_in_bytes <= MAX_ARTIFACT_BYTES)) {
    return { error: `the ${E2E_ARTIFACT} artifact is too large to download` };
  }
  const dir = await mkdtemp(join(tmpdir(), "istack-done-check-"));
  try {
    await forRepo(gh, repo)(["run", "download", String(runId), "-n", E2E_ARTIFACT, "-D", dir]);
    const files = (await readdir(dir, { recursive: true })).map((file) => file.replace(/\\/g, "/"));
    if (
      files.length > MAX_UNZIPPED_FILES ||
      (await unzippedBytes(dir, files)) > MAX_UNZIPPED_BYTES
    ) {
      return {
        error: `the ${E2E_ARTIFACT} artifact unzips to more than ${MAX_UNZIPPED_BYTES / 2 ** 20} MB`,
      };
    }
    return await read({ artifactId: artifact.id, files }, dir);
  } finally {
    await removeTemp(dir);
  }
}

/**
 * Everything the done check needs about PR `number` of `repo`. `approved` is the ticket the
 * conductor opened it for, with the body the user approved; without one, the ticket is the issue
 * the PR closes, as it is now.
 */
export async function readFacts(
  gh: Gh,
  repo: string,
  number: number,
  approved?: NonNullable<PrFacts["ticket"]>,
  now = new Date(),
): Promise<PrFacts> {
  const cli = forRepo(gh, repo);
  const get = api(gh, repo);
  const pr = JSON.parse(await cli(["pr", "view", String(number), "--json", PR_FIELDS])) as PullView;
  const head = pr.headRefOid;
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`gh gave PR #${number} no head commit`);
  const named = nameOn(pr, repo);
  const closes = pr.closingIssuesReferences
    .filter((ref) => `${ref.repository.owner.login}/${ref.repository.name}` === named)
    .map((ref) => ref.number);
  const refs = proofRows(pr.body).map(proofRefs);
  const names = (kind: "tests" | "screenshots") => refs.some((ref) => ref[kind].length > 0);
  // Independent reads go together: a gh call takes a while, and these are many.
  const [ticket, ci, status, comments, files] = await Promise.all([
    approved
      ? approved
      : closes.length === 1
        ? cli(["issue", "view", String(closes[0]), "--json", "number,title,body"]).then(JSON.parse)
        : null,
    ciOn(gh, repo, pr, now),
    get<{ statuses: CommitStatus[] }>(`commits/${head}/status`),
    get<IssueComment[][]>(`issues/${number}/comments?per_page=100`, true),
    names("tests") ? headFiles(get, head) : null,
  ]);
  const { run } = ci;
  const shots =
    run && names("screenshots") ? await withScreenshots(gh, repo, run.id, (one) => one) : null;
  return {
    repo,
    is_own: await isOwnRepo(repo),
    number: pr.number,
    title: pr.title,
    body: pr.body,
    head,
    closes,
    ticket,
    routed: approved?.number,
    ...ci,
    statuses: status.statuses,
    comments: comments.flat(),
    files,
    screenshots: shots,
  };
}
