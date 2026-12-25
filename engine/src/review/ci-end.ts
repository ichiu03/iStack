// Whether CI on a commit will bring anything more by itself: GitHub may start none, end every job before its
// first step (as when an account has no minutes left), or finish without what else is waited for. What then
// waits is the user's. See docs/architecture.md, "When checks never come".
import { neverRan } from "../../../ci/broke-main.ts";
import type { Job, Run } from "../../../ci/proof-comment.ts";

/** How long after CI ended, or after anything last happened on a pull request without CI, more may still come. */
const LATE_MS = 60 * 60_000;

export const NOT_STARTED = "GitHub didn't start its checks";

/** CI's one job that needs all the others: it fails by itself for one that never started. */
const GATHERS = "check";

/** Whether GitHub ended the jobs of a run before their first step, which says nothing of the code. */
export function neverStarted(
  jobs: { name: string; conclusion: string | null; steps?: unknown[] }[],
): boolean {
  const failed = jobs.filter(({ conclusion }) => conclusion === "failure");
  return failed.some(neverRan) && failed.every((job) => neverRan(job) || job.name === GATHERS);
}

export const runLink = (repo: string, id: number) =>
  `https://github.com/${repo}/actions/runs/${id}`;

/** CI brings nothing more by itself; `why` when it gave no result at all. */
export interface CiEnd {
  why: string | null;
}

export interface CiSeen {
  run: (Pick<Run, "id" | "status" | "conclusion"> & { updated_at?: string }) | null;
  jobs: Job[];
}

/** Null while more may come. `touched` is when anything last happened on the pull request. */
export function ciEnd(
  repo: string,
  { run, jobs }: CiSeen,
  touched: string | undefined,
  now: Date,
): CiEnd | null {
  const late = (at = "") => now.getTime() - Date.parse(at) >= LATE_MS;
  if (!run) return late(touched) ? { why: "GitHub started no CI on it" } : null;
  if (run.status !== "completed") return null;
  if (neverStarted(jobs)) return { why: `${NOT_STARTED}: ${runLink(repo, run.id)}` };
  if (!late(run.updated_at)) return null;
  const cut = run.conclusion === "cancelled";
  return { why: cut ? `its CI was cancelled: ${runLink(repo, run.id)}` : null };
}
