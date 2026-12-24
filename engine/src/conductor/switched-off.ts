// Whether the checks every change must pass are still on, by what GitHub says now: `check` and
// `test-guard` required on the default branch, every workflow enabled, and both still reporting on pull
// requests. While one is off, or GitHub can't say, nothing merges by itself (merges.ts). iStack only
// reads: switching a check back on is the user's. See docs/architecture.md, "Switched-off checks".
import { CI_WORKFLOW } from "../../../ci/proof-comment.ts";
import { CONTEXT, TRIGGER_WORKFLOW } from "../../../ci/test-guard.ts";
import type { ChecksOff } from "../api.ts";
import { type Gh, listed } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { ghProblem } from "./gh-problem.ts";
import type { TicketStore } from "./store.ts";
import type { ChecksLook } from "./switched-off-rows.ts";

/** The checks a pull request can't merge without: CI's one job that needs all the others, and the guard. */
const REQUIRED = ["check", CONTEXT];
/** The workflows those come from. */
const NEEDED = [CI_WORKFLOW, ".github/workflows/test-guard.yml", TRIGGER_WORKFLOW];

/** How long after a push its checks must have reported. */
const REPORTED_BY_MS = 60 * 60_000;
/** How many of the last pull requests must lack a check for it to have stopped: one that was pushed to
 * again at once may have missed it. */
const LAST_PULLS = 3;

/** Reads from one repo; `path` starts after its name. */
type Read = <T>(path: string) => Promise<T>;

const quoted = (name: string) => `“${plain(name, 60)}”`;

interface Rule {
  type: string;
  parameters?: { required_status_checks?: { context: string }[] };
}

/** The checks no longer required, by neither of GitHub's two ways of requiring one. */
async function notRequired(gh: Gh, repo: string, read: Read): Promise<string[]> {
  const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const branch = encodeURIComponent(base);
  const [rules, { protection }] = await Promise.all([
    listed<Rule>(gh, `repos/${repo}/rules/branches/${branch}`),
    read<{ protection?: { required_status_checks?: { contexts?: string[] } } }>(
      `branches/${branch}`,
    ),
  ]);
  const byRule = rules
    .filter(({ type }) => type === "required_status_checks")
    .flatMap(({ parameters }) => parameters?.required_status_checks ?? [])
    .map(({ context }) => context);
  const required = [...byRule, ...(protection?.required_status_checks?.contexts ?? [])];
  return REQUIRED.filter((name) => !required.includes(name)).map(
    (name) => `the check ${quoted(name)} is no longer required on ${plain(base, 60)}`,
  );
}

/** The workflows that are disabled, and those the checks run in that are gone. */
async function disabled(read: Read): Promise<string[]> {
  const { workflows, total_count } = await read<{
    total_count: number;
    workflows: { name: string; path: string; state: string }[];
  }>("actions/workflows?per_page=100");
  if (total_count > workflows.length) throw new Error("GitHub listed only part of the workflows");
  const off = workflows.filter(({ state }) => state.startsWith("disabled"));
  const there = workflows.filter(({ state }) => state !== "deleted").map(({ path }) => path);
  return [
    ...off.map(({ name }) => `the workflow ${quoted(name)} is disabled`),
    ...NEEDED.filter((path) => !there.includes(path)).map(
      (path) => `the workflow ${path.split("/").at(-1)} is gone`,
    ),
  ];
}

interface PullRun {
  head_branch: string;
  head_sha: string;
  status: string;
  head_repository: { full_name: string } | null;
}

/** The newest commit of each of the repo's branches in `runs`, which are newest first, once all its runs
 * have ended. */
function settledHeads(runs: PullRun[], repo: string): string[] {
  const ours = runs.filter((run) => run.head_repository?.full_name === repo);
  const heads = Map.groupBy(ours, (run) => run.head_branch).values();
  return [...heads].flatMap((ofBranch) => {
    const head = ofBranch[0]?.head_sha ?? "";
    const going = ofBranch.some((run) => run.head_sha === head && run.status !== "completed");
    return going ? [] : [head];
  });
}

/** The required checks that none of the last pull requests has a result from. */
async function silent(repo: string, read: Read, now: Date): Promise<string[]> {
  const before = new Date(now.getTime() - REPORTED_BY_MS).toISOString().slice(0, 19);
  const { workflow_runs } = await read<{ workflow_runs: PullRun[] }>(
    `actions/runs?event=pull_request&created=${encodeURIComponent(`<=${before}Z`)}&per_page=100`,
  );
  let missing = REQUIRED;
  const heads = settledHeads(workflow_runs, repo).slice(0, LAST_PULLS);
  for (const head of heads) {
    const [{ check_runs }, { statuses }] = await Promise.all([
      read<{ check_runs: { name: string }[] }>(`commits/${head}/check-runs?per_page=100`),
      read<{ statuses: { context: string }[] }>(`commits/${head}/status?per_page=100`),
    ]);
    const reported = [...check_runs.map((one) => one.name), ...statuses.map((one) => one.context)];
    missing = missing.filter((name) => !reported.includes(name));
    if (!missing.length) return [];
  }
  if (!heads.length) return [];
  return missing.map((name) => `the check ${quoted(name)} stopped reporting on pull requests`);
}

/** What GitHub says of the checks now, and why it couldn't say all of it. */
async function readChecks(gh: Gh, repo: string, now: Date) {
  const read: Read = async (path) => JSON.parse(await gh(["api", `repos/${repo}/${path}`]));
  const parts = await Promise.allSettled([
    notRequired(gh, repo, read),
    disabled(read),
    silent(repo, read, now),
  ]);
  const failed = parts.find((part) => part.status === "rejected");
  return {
    off: parts.flatMap((part) => (part.status === "fulfilled" ? part.value : [])),
    unread: failed ? ghProblem(failed.reason).why : null,
  };
}

const isOn = ({ off, unread }: ChecksOff) => !off.length && !unread;

/**
 * Asks GitHub whether the checks are on, and keeps what it says with when each was first seen off. What
 * can't be read takes nothing back: a check that was seen off stays so until GitHub says it is on.
 */
export async function lookAtChecks(
  store: TicketStore,
  gh: Gh,
  repo: string,
  clock: () => Date,
): Promise<ChecksOff> {
  const now = await readChecks(gh, repo, clock());
  const at = clock().toISOString();
  return store.transaction(() => {
    const had = store.checksLook(repo);
    const kept = now.unread ? (had?.off ?? []) : [];
    const known = [...kept, ...(had?.off ?? [])];
    const all = new Set([...kept.map(({ what }) => what), ...now.off]);
    const look: ChecksLook = {
      looked_at: at,
      off: [...all].map((what) => known.find((one) => one.what === what) ?? { what, since: at }),
      unread: now.unread ? { why: now.unread, since: had?.unread?.since ?? at } : null,
    };
    store.setChecksLook(repo, look);
    return look;
  });
}

/** How long a look stands while nothing is about to merge; less while something is off or unread. */
const LOOK_MS = 5 * 60_000;
const SOON_MS = 60_000;

/** Whether it is time for another look. */
export function checksDue(store: TicketStore, repo: string, now: Date): boolean {
  const last = store.checksLook(repo);
  if (!last) return true;
  return now.getTime() - Date.parse(last.looked_at) >= (isOn(last) ? LOOK_MS : SOON_MS);
}

/** What the last look found off or unreadable; null while all is on, or nobody has looked. */
export function checksOff(store: TicketStore, repo: string): ChecksOff | null {
  const last = store.checksLook(repo);
  return last && !isOn(last) ? { off: last.off, unread: last.unread } : null;
}

/** Why nothing merges by itself while that is so, in plain words; null while it may. */
export function heldByChecks(checks: ChecksOff | null): string | null {
  if (!checks || isOn(checks)) return null;
  const { off, unread } = checks;
  if (!off.length)
    return `iStack couldn't read from GitHub whether its checks are still on (${unread?.why}), so nothing merges by itself until it can`;
  const [are, back] =
    off.length > 1 ? [`${off.length} checks are`, "they are"] : ["a check is", "it is"];
  const what = off.map((one) => one.what).join("; ");
  return `${are} switched off on GitHub (${what}), so nothing merges by itself until ${back} back on`;
}
