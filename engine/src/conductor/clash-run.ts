// A PR that clashes with what has merged since it was made: which files clash, which PRs changed them,
// and the start of the merge its own agent settles. The engine brings the newest base into the agent's
// clone, in one merge commit the agent finishes: never a rebase, so nothing on the PR is rewritten. See
// docs/architecture.md, "Settling a clash".
import type { TicketKey } from "../api.ts";
import { plain } from "../review/plain.ts";
import { CLASH, type Finding, LIMITS, type ReviewResult } from "../review/result.ts";
import {
  type Clone,
  git,
  hardened,
  type Left,
  SAFE,
  SAVER,
  tryMerge,
  type Unsettled,
} from "./isolation.ts";
import type { TicketStore } from "./store.ts";
import { queuedTastes } from "./taste.ts";

/** The tag the newest base has in the clone of a run that settles a clash. */
export const NEWEST_TAG = "newest-base";

/** A clash of a PR with the branch it goes into. */
export interface PrClash {
  branch: string;
  /** That branch's commit now. */
  commit: string;
  files: ClashingFile[];
}

export interface ClashingFile extends Unsettled {
  /** What changed it there since: `PR #12`, or a commit that names none. */
  by: string[];
}

/** The most changes of a file that are named, the newest first. */
const MOST_NAMED = 5;

/** The PR a commit on the default branch says it merged, or the commit itself, in words. */
function changeNamed(line: string): string {
  const [hash = "", subject = ""] = line.split("\0");
  const pr = /^Merge pull request #(\d+) /.exec(subject)?.[1] ?? /\(#(\d+)\)$/.exec(subject)?.[1];
  return pr ? `PR #${pr}` : `commit ${hash} (${plain(subject, 100)})`;
}

/**
 * How the commit `head` clashes with `commit` of `branch`, both in the mirror: the files git can't
 * merge by itself, none when it can. Nothing is checked out and no ref moves.
 */
export async function prClash(
  mirror: string,
  head: string,
  { branch, commit }: Pick<PrClash, "branch" | "commit">,
  env: NodeJS.ProcessEnv,
): Promise<PrClash> {
  const at = ["-C", mirror, ...SAFE];
  const files: ClashingFile[] = [];
  for (const one of (await tryMerge(mirror, head, commit, env)).files) {
    const log = ["log", "--first-parent", `-n${MOST_NAMED}`, "--format=%h%x00%s"];
    const range = [`${head}..${commit}`, "--", `:(literal)${one.file}`];
    const lines = (await git([...at, ...log, ...range], hardened(env))).split("\n");
    files.push({ ...one, by: [...new Set(lines.filter(Boolean).map(changeNamed))] });
  }
  return { branch, commit, files };
}

/** For `pack-objects --revs`: leaves out what the commits have that the work began from, and merges in. */
export const addsTo = (base: string, merged?: string) =>
  [base, merged].flatMap((one) => (one ? [`^${one}\n`] : [])).join("");

const listed = (all: string[]) => all.join(", ").replace(/, ([^,]*)$/, " and $1");

const LEFT: Record<Left, (branch: string) => string> = {
  "deleted there": (branch) => `deleted on ${branch}, changed here: left as it is here`,
  "deleted here": (branch) => `deleted here, changed on ${branch}: put back as it is on ${branch}`,
  "no text": (branch) =>
    `changed on both, and git can't merge it: left as it is here, without what ${branch} changed`,
  moved: (branch) => `moved or deleted here and on ${branch}, not the same way`,
};

/** What changed a file on the branch, and how the merge left one it put no markers in, in sentences. */
export function changedBy({ by, left }: ClashingFile, branch: string): string {
  const who = by.length ? `Changed on ${branch} by ${listed(by)}.` : `Changed on ${branch} too.`;
  return left ? `${who} It has no markers: ${LEFT[left](branch)}.` : who;
}

/** Whether a finding may name the path (REVIEW_RESULT_SCHEMA): not when it is too long or odd. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is what it looks for
const namable = (file: string) => file.length <= 300 && !/[\u0000-\u001f]/.test(file);

/** A clash as a `fix`, with a blocker per file, and no review spent. */
export function clashResult(head: string, { branch, commit, files }: PrClash): ReviewResult {
  const findings = files.slice(0, LIMITS.findings).map(
    (one): Finding => ({
      ...{ file: namable(one.file) ? one.file : null, line: null, severity: "blocker" },
      title: `Clashes with what merged into ${branch}`.slice(0, LIMITS.title),
      body: changedBy(one, branch).slice(0, LIMITS.body),
      category: "clash",
    }),
  );
  const many = files.length === 1 ? "1 file clashes" : `${files.length} files clash`;
  const summary = `It can't merge: ${many} with ${branch} as it is now (${commit.slice(0, 7)}). No AI review was run.`;
  return {
    ...{ verdict: "fix", findings, criteria: [], summary: summary.slice(0, LIMITS.summary) },
    ...{ reviewedHead: head, adapter: CLASH, model: null, costUsd: 0, minutes: 0 },
  };
}

/** The most merges of a PR that are looked at for clashes, the newest first. */
const MOST_MERGES = 5;

/**
 * The files a PR's `head` settled a clash in, one line each, by the merges of `branch` it holds: how
 * each clashed, for its reviewer. None when git settled all of it.
 */
export async function clashesSettled(
  mirror: string,
  head: string,
  branch: string,
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const list = ["rev-list", "--first-parent", "--merges", "--parents", `-n${MOST_MERGES}`, head];
  const merges = await git(
    ["-C", mirror, ...SAFE, ...list, `^refs/heads/${branch}`],
    hardened(env),
  );
  const found: string[] = [];
  for (const line of merges.split("\n").filter(Boolean)) {
    const [, onto = "", commit = ""] = line.split(" ");
    const { files } = await prClash(mirror, onto, { branch, commit }, env);
    found.push(...files.map((one) => `${plain(one.file, 300)}: ${changedBy(one, branch)}`));
  }
  return found;
}

type State = "approved" | "running";

/** Whether the ticket's next run, or the one going on, settles a clash of its PR. */
export function settles(store: TicketStore, { repo, number }: TicketKey): boolean {
  if (store.lastLook(repo, number)) return false; // it changes nothing
  if (queuedTastes(store, { repo, number }).length) return false; // the user's pick goes first
  return store.pendingFix(repo, number)?.review.adapter === CLASH;
}

/** Whether only the daily limit holds a ticket's approved run back, so that nobody should wait for it. */
export const lacksRoom = (store: TicketStore, { repo, number }: TicketKey): boolean =>
  store.start(repo, number)?.wait === "daily_limit";

/**
 * The other ticket whose clash is being settled, as why this one's waits; null when none is. One at a
 * time, so that no two redo each other's work. One that waits for the user, or for room in the daily
 * limit, holds up nobody.
 */
export function settledFirst(
  store: TicketStore,
  { repo, number }: TicketKey,
  states: readonly State[] = ["approved", "running"],
): string | null {
  const other = store
    .tickets()
    .filter((one) => one.repo === repo && one.number !== number)
    .filter((one) => !lacksRoom(store, one))
    .find((one) => states.some((state) => state === one.state) && settles(store, one));
  return other
    ? `ticket #${other.number}'s clash is being settled, and iStack settles one at a time`
    : null;
}

/** Gives the clone the newest base, as NEWEST_TAG: from here on its work may hold a merge of that. */
export async function bringBase(clone: Clone, commit: string, env: NodeJS.ProcessEnv) {
  const at = ["-C", clone.dir, ...SAFE];
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", clone.mirror];
  const branch = `refs/heads/${clone.defaultBranch}`;
  await git([...at, ...fetch, `+${branch}:refs/tags/${NEWEST_TAG}`], hardened(env));
  // Its tip may have moved since: the tag is then of a later commit, which holds this one.
  await git([...at, "tag", "--force", NEWEST_TAG, commit], hardened(env));
  clone.merged = commit;
}

/** git in a clone, with these variables besides; answers its output, trimmed. */
type InClone = (args: string[], vars: NodeJS.ProcessEnv) => Promise<string>;

/**
 * Starts the merge of `commit` in a clone: what doesn't clash is merged, the files that do hold both
 * sides with git's markers, and the agent's commit ends it. Answers the tree of its files as they are
 * then, by an index of its own at `index`: work that adds nothing to it is none.
 */
export async function startMerge(g: InClone, commit: string, index: string): Promise<string> {
  const how = ["-c", "merge.conflictStyle=diff3", "merge", "--quiet", "--no-ff", "--no-commit"];
  const failed = await g([...how, commit], SAVER).then(
    () => null,
    (error: Error) => error, // as it does when files clash, too: the next line tells
  );
  const merging = await g(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {}).catch(() => "");
  if (merging !== commit) throw failed ?? new Error("its branch has the newest changes already");
  const own = { GIT_INDEX_FILE: index };
  await g(["read-tree", "HEAD"], own);
  await g(["add", "-A"], own);
  return g(["write-tree"], own);
}
