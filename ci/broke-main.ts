// Whether a merge broke the branch it went into: one rule, for the engine that then undoes it
// (`engine/src/conductor/undo.ts`) and for the test-change guard that lets that undo in without a label. It
// goes by GitHub's own runs of the checks it requires, on commits of the branch itself, never by what a pull
// request says. Only a check that ran and failed is `red`: one that was cancelled, ran out of time or never
// ran says nothing of the code. See docs/architecture.md, "When main breaks".

/** Reads a path of the repo's in GitHub's API, such as `commits/main`. What it answers is quoted as it is. */
export type Get = <T>(path: string) => Promise<T>;

/** What started the runs that count: a commit reaching the branch, or a PR's head. */
type Event = "push" | "pull_request";

export interface Checks<J = Job> {
  /** `none`: none has started yet. `unknown`: they ended, or can't run, without an answer. */
  state: "green" | "red" | "pending" | "none" | "unknown";
  /** For `red` and `unknown`: which check, and how it ended, in plain words. */
  why: string;
  /** For `unknown`: what the user does about it. */
  todo?: string;
  /** For `red`: every job that failed in those runs. */
  failed: J[];
  /** GitHub requires no check there, so `check` was judged by itself. */
  unrequired?: true;
}

interface Run {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string | null;
  status: string;
}

export interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps: { number: number; name: string; conclusion: string | null }[];
}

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

const named = (jobs: Job[]) => jobs.map(({ name }) => `"${name.slice(0, 80)}"`).join(", ");

/** Whether GitHub ended a job before its first step, as when an account has no minutes left. */
export const neverRan = ({ conclusion, steps }: { conclusion: string | null; steps?: unknown[] }) =>
  conclusion === "failure" && !steps?.length;
const didFail = (job: Job) => job.conclusion === "failure" && !neverRan(job);
const wasCut = (job: Job) => neverRan(job) || (job.conclusion !== null && job.conclusion in CUT);

/**
 * One run's jobs that count: its required checks, or what one stands for when it failed. `check` in
 * ci.yml only gathers other jobs, and also fails when one of those was cut short, which says nothing of
 * the code: then that job counts in its place, unless another really failed.
 */
function counting(jobs: Job[], required: Set<string>): Job[] {
  const checks = jobs.filter((job) => required.has(job.name));
  const others = jobs.filter((job) => !required.has(job.name));
  const broke = others.filter(didFail);
  if (checks.some(neverRan) && broke.length) return broke;
  if (!checks.some(didFail) || broke.length) return checks;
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
    const ended = ENDED[odd.conclusion ?? ""] ?? "ended without an answer";
    const how = neverRan(odd) ? "was never started by GitHub" : ended;
    return { state: "unknown", why: `${named([odd])} ${how}`, todo: RUN_THEM };
  }
  if (jobs.length) return { state: "green", why: "" };
  const why = "none of the checks GitHub requires ran on it";
  return { state: "unknown", why, todo: RUN_THEM };
}

/** What to do once GitHub requires no check at all, which says itself that they are off. */
export const REQUIRE_THEM = "have GitHub require them again";

/** The check that is judged where GitHub requires none: CI's one job that needs all the others. */
const CHECK = "check";
const RUN_ONE = `have CI run a job named "${CHECK}" on every push to it`;

/** How GitHub refuses to be asked for what a repo's plan hasn't. */
export const NO_RULES = "Upgrade to GitHub";

/** What GitHub asks of a branch. For a private repo its free plan has no rules, and refuses to be asked. */
const rulesOf = (get: Get, branch: string) =>
  get<Rule[]>(`rules/branches/${encodeURIComponent(branch)}?per_page=100`).catch((error) => {
    const said = String(error);
    if (/\bHTTP 403\b/.test(said) && said.includes(NO_RULES)) return [];
    throw error;
  });

/**
 * The required checks of `branch` on `sha`, from the runs that `event` started there: GitHub also hangs
 * the runs of other PRs' workflows on the default branch's newest commit. A required check that never
 * runs on such a commit, as `test-guard` doesn't on `main`'s, isn't judged. Where GitHub requires none, CHECK is.
 */
export async function checksOn(
  get: Get,
  { sha, branch, event }: { sha: string; branch: string; event: Event },
  asked: Promise<Rule[]> = rulesOf(get, branch),
): Promise<Checks> {
  const [rules, { workflow_runs }] = await Promise.all([
    asked,
    get<{ workflow_runs: Run[] }>(`actions/runs?head_sha=${sha}&event=${event}&per_page=100`),
  ]);
  const named = rules.flatMap(({ parameters }) =>
    (parameters?.required_status_checks ?? []).map(({ context }) => context),
  );
  const required = new Set(named.length ? named : [CHECK]);
  const how = named.length ? {} : { unrequired: true as const };
  const ours = workflow_runs.filter(
    (run) =>
      run.head_sha === sha &&
      run.event === event &&
      (event !== "push" || run.head_branch === branch),
  );
  // Of a workflow's runs on it, the last to start counts; a run started again keeps its id.
  const latest = new Map(ours.sort((a, b) => a.id - b.id).map((run) => [run.path, run]));
  if (!latest.size) return { state: "none", why: "", failed: [], ...how };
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
  if (!named.length && !counted.length && checks.state === "unknown") {
    const why = `GitHub requires no checks on ${branch}, and none named "${CHECK}" ran on it`;
    return { ...how, state: "unknown", why, todo: RUN_ONE, failed: [] };
  }
  // Every job that failed beside it, since a check that only gathers others prints nothing of use.
  const failed = checks.state === "red" ? jobs.flat().filter(didFail) : [];
  return { ...checks, failed, ...how };
}

/** A commit as GitHub tells of it. */
export interface Commit {
  sha: string;
  parents: { sha: string }[];
  commit: { tree: { sha: string }; committer: { date: string } };
}

/** Whether a merge has the files of its PR's head, and the checks had passed there. */
async function hadPassed(get: Get, merge: Commit, head: string, branch: string): Promise<boolean> {
  const own = await get<Commit>(`commits/${head}`);
  if (own.commit.tree.sha !== merge.commit.tree.sha) return false;
  return (await checksOn(get, { sha: head, branch, event: "pull_request" })).state === "green";
}

/**
 * What came of a merge the branch made, by the required checks on it and on the commit before it. `broke`:
 * they failed on it and had passed before it, so it broke the branch. `waits`: nobody can tell yet. `spared`:
 * they failed, but that isn't known to be its doing.
 */
export interface Blame {
  verdict: "broke" | "waits" | "spared" | "passed" | "unknown";
  /** For all but `broke` and `passed`: why. */
  why:
    | "not a merge"
    | "failed before"
    | "unknown before"
    | "unfinished before"
    | "none before"
    | "same files passed"
    | null;
  /** The checks on the merge itself. */
  checks: Checks;
  /** For `unknown before`: how the checks on the commit before it ended, in plain words. */
  before: string;
}

/** What the commit before a merge says of the merge's failed checks, unless it passed. */
const BEFORE = {
  red: { verdict: "spared", why: "failed before" },
  unknown: { verdict: "spared", why: "unknown before" },
  pending: { verdict: "waits", why: "unfinished before" },
  none: { verdict: "waits", why: "none before" },
} as const;

/**
 * Whether the merge commit `sha`, of `branch` itself, broke that branch when it went in. Whether that is still
 * why it fails is `everSince`.
 */
export async function blame(
  get: Get,
  { sha, branch }: { sha: string; branch: string },
): Promise<Blame> {
  const checks = await checksOn(get, { sha, branch, event: "push" });
  const said = { checks, why: null, before: "" };
  if (checks.state === "green") return { ...said, verdict: "passed" };
  if (checks.state === "unknown") return { ...said, verdict: "unknown" };
  if (checks.state !== "red") return { ...said, verdict: "waits" };
  const merge = await get<Commit>(`commits/${sha}`);
  const [before, head] = merge.parents;
  if (!before || !head || merge.parents.length !== 2)
    return { ...said, verdict: "spared", why: "not a merge" };
  const { state, why } = await checksOn(get, { sha: before.sha, branch, event: "push" });
  if (state !== "green") return { ...said, ...BEFORE[state], before: why };
  if (await hadPassed(get, merge, head.sha, branch))
    return { ...said, verdict: "spared", why: "same files passed" };
  return { ...said, verdict: "broke" };
}

/** How many commits since a merge are looked through: each takes three calls to GitHub, at every look. */
const MOST_SINCE = 10;

/**
 * What the branch's checks came to on a merge that failed them and its commits since. `failed`: on every one, so
 * the branch has failed ever since. `passed`: on one at least, so something newer broke it. `unknown`:
 * neither can be shown.
 */
export interface Since {
  state: "failed" | "passed" | "unknown";
  /** For `unknown`: why, in plain words. */
  why: string;
  /** For `unknown`: what the user can do about it, when that is known. */
  todo?: string;
  /** For `unknown`: it is known once the checks that still run end. */
  settles?: true;
}

/** What a commit whose checks didn't fail or pass leaves open. */
function leftOpen(sha: string, { state, why, todo }: Checks): Since {
  const on = `on ${sha.slice(0, 7)}`;
  if (state === "pending")
    return { state: "unknown", why: `${on}, the checks haven't finished`, settles: true };
  if (state === "none") return { state: "unknown", why: `${on}, no check ran` };
  return { state: "unknown", why: `${on}, ${why}`, todo };
}

/**
 * Whether the branch, now at `tip`, has failed its checks ever since `merge`, a commit of its own whose checks
 * failed. That is asked of each commit the branch itself had since, and of the merge again, as its checks may have
 * been run again. Only then may the merge be undone for it: once they passed with the merge in, taking it out would leave in what broke the branch after that.
 */
export async function everSince(
  get: Get,
  { merge, tip, branch }: { merge: string; tip: string; branch: string },
): Promise<Since> {
  const rules = rulesOf(get, branch);
  let open: Since | null = null;
  let sha = tip;
  for (let seen = 0; seen <= MOST_SINCE; seen++) {
    const [checks, commit] = await Promise.all([
      checksOn(get, { sha, branch, event: "push" }, rules),
      get<Commit>(`commits/${sha}`),
    ]);
    if (checks.state === "green") return { state: "passed", why: "" };
    if (checks.state !== "red") open ??= leftOpen(sha, checks);
    if (sha === merge) return open ?? { state: "failed", why: "" };
    const [before] = commit.parents;
    if (!before) return { state: "unknown", why: "it isn't one of the branch's own commits" };
    sha = before.sha;
  }
  return { state: "unknown", why: `more than ${MOST_SINCE} commits came after it` };
}
