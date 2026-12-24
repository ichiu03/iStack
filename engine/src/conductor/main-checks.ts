// What GitHub's required checks said of one commit: of the default branch after a merge, and of an
// undo's own head. Only a check that ran and failed is `red`: one that was cancelled, ran out of time or
// never ran says nothing of the code. See docs/architecture.md, "When main breaks".
import type { Gh } from "../gh.ts";
import { withOutput } from "../review/ci-log.ts";
import { plain } from "../review/plain.ts";
import type { CiJob } from "../review/port.ts";

/** What started the runs that count: a commit reaching the branch, or a PR's head. */
type Event = "push" | "pull_request";

export interface Checks {
  /** `none`: none has started yet. `unknown`: they ended, or can't run, without an answer. */
  state: "green" | "red" | "pending" | "none" | "unknown";
  /** For `red` and `unknown`: which check, and how it ended, in plain words. */
  why: string;
  /** The jobs that failed. */
  failed: CiJob[];
}

interface Run {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string | null;
  status: string;
}

type Job = CiJob & { status: string };

interface Rule {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
}

/** How a check that didn't pass or fail ended, in words; any other conclusion says itself. */
const ENDED: Record<string, string> = {
  cancelled: "was cancelled",
  timed_out: "ran out of time",
};
const PASSED: readonly (string | null)[] = ["success", "neutral", "skipped"];

const named = (jobs: Job[]) => jobs.map(({ name }) => `"${plain(name, 80)}"`).join(", ");

/** What the required checks among `jobs` came to; `running` while a run may still bring more. */
function judged(jobs: Job[], running: boolean): Checks {
  const failed = jobs.filter((job) => job.conclusion === "failure");
  if (failed.length) return { state: "red", why: `${named(failed)} failed`, failed };
  if (running || jobs.some((job) => job.status !== "completed"))
    return { state: "pending", why: "", failed };
  const odd = jobs.find((job) => !PASSED.includes(job.conclusion));
  if (odd) {
    const how = ENDED[odd.conclusion ?? ""] ?? "ended without an answer";
    return { state: "unknown", why: `${named([odd])} ${how}`, failed };
  }
  if (jobs.length) return { state: "green", why: "", failed };
  return { state: "unknown", why: "none of the checks GitHub requires ran on it", failed };
}

/**
 * The required checks of `branch` on `sha`, from the runs that `event` started there: GitHub also hangs
 * the runs of other PRs' workflows on the default branch's newest commit. A required check that never
 * runs on such a commit, as `test-guard` doesn't on `main`'s, isn't judged.
 */
export async function checksOn(
  gh: Gh,
  repo: string,
  { sha, branch, event }: { sha: string; branch: string; event: Event },
): Promise<Checks> {
  const get = async <T>(path: string) =>
    JSON.parse(await gh(["api", `repos/${repo}/${path}`])) as T;
  const [rules, { workflow_runs }] = await Promise.all([
    get<Rule[]>(`rules/branches/${branch}?per_page=100`),
    get<{ workflow_runs: Run[] }>(`actions/runs?head_sha=${sha}&event=${event}&per_page=100`),
  ]);
  const required = new Set(
    rules.flatMap(({ parameters }) =>
      (parameters?.required_status_checks ?? []).map(({ context }) => context),
    ),
  );
  if (!required.size)
    return { state: "unknown", why: `GitHub requires no checks on ${branch}`, failed: [] };
  const ours = workflow_runs.filter(
    (run) =>
      run.head_sha === sha &&
      run.event === event &&
      (event !== "push" || run.head_branch === branch),
  );
  // Of a workflow's runs on it, the last to start counts; a run started again keeps its id.
  const latest = new Map(ours.sort((a, b) => a.id - b.id).map((run) => [run.path, run]));
  if (!latest.size) return { state: "none", why: "", failed: [] };
  const runs = [...latest.values()];
  const lists = await Promise.all(
    runs.map((run) =>
      get<{ jobs: Job[] }>(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`),
    ),
  );
  const jobs = lists.flatMap((list) => list.jobs).filter((job) => required.has(job.name));
  return judged(
    jobs,
    runs.some((run) => run.status !== "completed"),
  );
}

/** What the failed checks printed, made safe to quote, for whoever does the work again. */
export async function whatBroke(gh: Gh, repo: string, failed: CiJob[]): Promise<string> {
  const ci = { state: "red" as const, runId: null, conclusion: "failure", jobs: failed };
  const { jobs } = await withOutput(gh, repo, ci);
  return jobs
    .map(({ name, steps, output, noOutput }) => {
      const step = steps?.find((one) => one.conclusion === "failure");
      const at = step ? `, at "${plain(step.name, 80)}"` : "";
      const said = output ?? `(its log couldn't be read: ${noOutput ?? "GitHub gave none"})`;
      return `The check "${plain(name, 80)}" failed${at}:\n${said}`;
    })
    .join("\n\n");
}
