// Whether the checks every change must pass are still on, by what GitHub says now: `check` and
// `test-guard` required on the default branch from GitHub Actions, the workflows behind them and the
// new-tests check's enabled, and both still reporting on pull requests. While one is off, or GitHub can't
// say, nothing merges by itself (merges.ts). iStack only reads: switching a check back on is the user's.
// See docs/architecture.md, "Switched-off checks".
import { CI_WORKFLOW } from "../../../ci/proof-comment.ts";
import { isPieceBranch } from "../../../ci/small-pr.ts";
import { CONTEXT, TRIGGER_WORKFLOW } from "../../../ci/test-guard.ts";
import type { ChecksOff } from "../api.ts";
import { type Gh, listed } from "../gh.ts";
import { sameRepo } from "../repos.ts";
import { plain, quoted } from "../review/plain.ts";
import { FREE_PLAN, ghProblem } from "./gh-problem.ts";
import type { TicketStore } from "./store.ts";
import type { ChecksLook, ChecksPart } from "./switched-off-rows.ts";

/** The checks a pull request can't merge without: CI's one job that needs all the others, and the guard. */
const REQUIRED = ["check", CONTEXT];
/** The workflows those come from, and the new-tests check's. Any other may be off: nothing waits for it. */
const NEEDED = [
  ...[CI_WORKFLOW, ".github/workflows/test-guard.yml", TRIGGER_WORKFLOW],
  ".github/workflows/new-tests.yml",
];
/** GitHub Actions, the one app whose word on a check counts: anyone with a login can post a status. */
const ACTIONS_APP = 15368;

/** How long after a push its checks must have reported. */
const REPORTED_BY_MS = 60 * 60_000;
/** How many of the last pull requests must lack a check for it to have stopped: one that was pushed to
 * again at once may have missed it. */
const LAST_PULLS = 3;
/** How many of the pull requests pushed to since are asked whether one has it again. */
const NEWER_PULLS = 5;

/** Reads from one repo; `path` starts after its name. */
type Read = <T>(path: string) => Promise<T>;

interface Rule {
  type: string;
  parameters?: { required_status_checks?: { context: string; integration_id?: number }[] };
}

/** The older branch protection's checks. */
interface Protected {
  protection?: {
    required_status_checks?: { checks?: { context: string; app_id: number | null }[] };
  };
}

/** What GitHub requires of a branch; null where the repo's plan has no such rules. */
const rulesOn = (gh: Gh, repo: string, branch: string) =>
  listed<Rule>(gh, `repos/${repo}/rules/branches/${branch}`).catch((error: unknown) => {
    if (ghProblem(error).why === FREE_PLAN) return null;
    throw error;
  });

/**
 * The checks no longer required of GitHub Actions, by neither of GitHub's two ways of requiring one. None are
 * where the plan lets nobody require one: the user's word is that iStack's own check is enough there, which asks for
 * both of them on the very commit it merges (`doneCheck`).
 */
async function notRequired(gh: Gh, repo: string, read: Read): Promise<string[]> {
  const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const branch = encodeURIComponent(base);
  const [rules, { protection }] = await Promise.all([
    rulesOn(gh, repo, branch),
    read<Protected>(`branches/${branch}`),
  ]);
  if (!rules) return [];
  const byRule = rules
    .filter(({ type }) => type === "required_status_checks")
    .flatMap(({ parameters }) => parameters?.required_status_checks ?? [])
    .map(({ context, integration_id: app }) => ({ context, app }));
  const older = protection?.required_status_checks?.checks ?? [];
  const required = [...byRule, ...older.map(({ context, app_id: app }) => ({ context, app }))];
  return REQUIRED.flatMap((name) => {
    const ways = required.filter(({ context }) => context === name);
    if (ways.some(({ app }) => app === ACTIONS_APP)) return [];
    const [from, on] = [ways.length ? " to come from GitHub Actions" : "", plain(base, 60)];
    return [`the check ${quoted(name, 60)} is no longer required${from} on ${on}`];
  });
}

/** The workflows the checks run in that are disabled or gone. */
async function disabled(read: Read): Promise<string[]> {
  const { workflows, total_count } = await read<{
    total_count: number;
    workflows: { name: string; path: string; state: string }[];
  }>("actions/workflows?per_page=100");
  if (total_count > workflows.length) throw new Error("GitHub listed only part of the workflows");
  const off = workflows.filter(
    ({ path, state }) => /^disabled/.test(state) && NEEDED.includes(path),
  );
  const there = workflows.filter(({ state }) => state !== "deleted").map(({ path }) => path);
  return [
    ...off.map(({ name }) => `the workflow ${quoted(name, 60)} is disabled`),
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
  created_at: string;
}

/** The newest commit of each of the repo's branches in `runs`, which are newest first, and whether all its
 * runs have ended. Not of a ticket's small pull requests, which the guard leaves to the big one. */
function headsOf(runs: PullRun[], repo: string): { sha: string; ended: boolean }[] {
  const ours = runs.filter(
    ({ head_repository: from, head_branch }) =>
      from && sameRepo(from.full_name, repo) && !isPieceBranch(head_branch ?? ""),
  );
  return [...Map.groupBy(ours, (run) => run.head_branch).values()].map((ofBranch) => {
    const sha = ofBranch[0]?.head_sha ?? "";
    const onIt = ofBranch.filter((run) => run.head_sha === sha);
    return { sha, ended: onIt.every((run) => run.status === "completed") };
  });
}

/** Which of `names` none of these commits has a result from. A skipped job reports, and GitHub takes that
 * for a pass, but it checked nothing. */
async function unreported(read: Read, names: string[], commits: string[]): Promise<string[]> {
  let missing = names;
  for (const sha of commits) {
    if (!missing.length) return [];
    const [{ check_runs }, { statuses }] = await Promise.all([
      read<{ check_runs: { name: string; conclusion: string | null }[] }>(
        `commits/${sha}/check-runs?per_page=100`,
      ),
      read<{ statuses: { context: string }[] }>(`commits/${sha}/status?per_page=100`),
    ]);
    const ran = check_runs.filter(({ conclusion }) => conclusion !== "skipped");
    const reported = [...ran.map((one) => one.name), ...statuses.map((one) => one.context)];
    missing = missing.filter((name) => !reported.includes(name));
  }
  return missing;
}

/** The required checks that none of the last pull requests has a result from, nor any pushed to since. */
async function silent(repo: string, read: Read, now: Date): Promise<string[]> {
  const runs = async (created: string) => {
    const path = `actions/runs?event=pull_request&created=${encodeURIComponent(created)}&per_page=100`;
    return headsOf((await read<{ workflow_runs: PullRun[] }>(path)).workflow_runs, repo);
  };
  const before = `${new Date(now.getTime() - REPORTED_BY_MS).toISOString().slice(0, 19)}Z`;
  const settled = (await runs(`<=${before}`)).filter(({ ended }) => ended).slice(0, LAST_PULLS);
  if (!settled.length) return [];
  const shas = (heads: { sha: string }[]) => heads.map(({ sha }) => sha);
  const old = await unreported(read, REQUIRED, shas(settled));
  if (!old.length) return [];
  const newer = (await runs(`>${before}`)).slice(0, NEWER_PULLS);
  const missing = await unreported(read, old, shas(newer));
  return missing.map((name) => `the check ${quoted(name, 60)} stopped reporting on pull requests`);
}

/** What GitHub says of the checks now, by each read, which of them failed, and why the first did. */
async function readChecks(gh: Gh, repo: string, now: Date) {
  const read: Read = async (path) => JSON.parse(await gh(["api", `repos/${repo}/${path}`]));
  const reads: Record<ChecksPart, Promise<string[]>> = {
    required: notRequired(gh, repo, read),
    workflows: disabled(read),
    reports: silent(repo, read, now),
  };
  const parts = Object.keys(reads) as ChecksPart[];
  const found = await Promise.allSettled(parts.map((part) => reads[part]));
  const failed = found.find((one) => one.status === "rejected");
  return {
    off: found.flatMap((one, i) =>
      one.status === "fulfilled"
        ? one.value.map((what) => ({ what, part: parts[i] as ChecksPart }))
        : [],
    ),
    failed: parts.filter((_, i) => found[i]?.status === "rejected"),
    unread: failed ? ghProblem(failed.reason).why : null,
  };
}

const isOn = ({ off, unread }: ChecksOff) => !off.length && !unread;

/**
 * Asks GitHub whether the checks are on, and keeps what it says with when each was first seen off. A read
 * that fails takes nothing back that it found: such a check stays off until GitHub says it is on.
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
    const before = had?.off ?? [];
    const kept = before.filter(({ part }) => now.failed.includes(part));
    const found = now.off.map(
      (one) => before.find(({ what }) => what === one.what) ?? { ...one, since: at },
    );
    const look: ChecksLook = {
      looked_at: at,
      off: [...kept, ...found],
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
  if (!last || isOn(last)) return null;
  return { off: last.off.map(({ what, since }) => ({ what, since })), unread: last.unread };
}

/** Whether a reason a PR wasn't merged is this one. */
export const isHeldByChecks = (why: string) => why.includes("so nothing merges by itself until ");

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
