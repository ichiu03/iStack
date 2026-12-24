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
  /** For `unknown`: what the user does about it. */
  todo?: string;
  /** For `red`: every job that failed in those runs. */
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

/** How a check that was cut short ended, in words. */
const CUT: Record<string, string> = {
  cancelled: "was cancelled",
  timed_out: "ran out of time",
};
/** GitHub lets a skipped check pass, but it says nothing of the code. */
const ENDED: Record<string, string> = { ...CUT, skipped: "was skipped" };
/** What ends it when the checks of the default branch's newest commit gave no answer. */
export const RUN_THEM = "run its checks again on GitHub";

const named = (jobs: Job[]) => jobs.map(({ name }) => `"${plain(name, 80)}"`).join(", ");

const didFail = (job: Job) => job.conclusion === "failure";
const wasCut = ({ conclusion }: Job) => conclusion !== null && conclusion in CUT;

/**
 * One run's jobs that count: its required checks, or what one stands for when it failed. `check` in
 * ci.yml only gathers other jobs, and also fails when one of those was cut short, which says nothing of
 * the code: then that job counts in its place, unless another really failed.
 */
function counting(jobs: Job[], required: Set<string>): Job[] {
  const checks = jobs.filter((job) => required.has(job.name));
  const others = jobs.filter((job) => !required.has(job.name));
  if (!checks.some(didFail) || others.some(didFail)) return checks;
  const cut = others.filter(wasCut);
  return cut.length ? [...checks.filter((job) => !didFail(job)), ...cut] : checks;
}

/** What the jobs that count came to; `running` while a run may still bring more. */
function judged(jobs: Job[], running: boolean): Omit<Checks, "failed"> {
  const failed = jobs.filter(didFail);
  if (failed.length) return { state: "red", why: `${named(failed)} failed` };
  if (running || jobs.some((job) => job.status !== "completed"))
    return { state: "pending", why: "" };
  const odd = jobs.find((job) => job.conclusion !== "success");
  if (odd) {
    const how = ENDED[odd.conclusion ?? ""] ?? "ended without an answer";
    return { state: "unknown", why: `${named([odd])} ${how}`, todo: RUN_THEM };
  }
  if (jobs.length) return { state: "green", why: "" };
  const why = "none of the checks GitHub requires ran on it";
  return { state: "unknown", why, todo: RUN_THEM };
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
    return {
      ...{ state: "unknown", why: `GitHub requires no checks on ${branch}`, failed: [] },
      todo: "have GitHub require them again",
    };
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
  const jobs = lists.map((list) => list.jobs);
  const counted = jobs.flatMap((list) => counting(list, required));
  const running = runs.some((run) => run.status !== "completed");
  const checks = judged(counted, running);
  // Every job that failed beside it, since a check that only gathers others prints nothing of use.
  const failed = checks.state === "red" ? jobs.flat().filter(didFail) : [];
  return { ...checks, failed };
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
