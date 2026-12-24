// A PR that clashes with what has merged since it was made: which files clash, which PRs changed them,
// and the start of the merge its own agent settles. The engine brings the newest base into the agent's
// clone, in one merge commit the agent finishes: never a rebase, so nothing on the PR is rewritten. See
// docs/architecture.md, "Settling a clash".
import type { TicketKey } from "../api.ts";
import { plain } from "../review/plain.ts";
import { CLASH, type Finding, LIMITS, type ReviewResult } from "../review/result.ts";
import { type Clone, git, gitBytes, hardened, SAFE, SAVER } from "./isolation.ts";
import type { TicketStore } from "./store.ts";

/** The tag the newest base has in the clone of a run that settles a clash. */
export const NEWEST_TAG = "newest-base";

/** A clash of a PR with the branch it goes into. */
export interface PrClash {
  branch: string;
  /** That branch's commit now. */
  commit: string;
  files: ClashingFile[];
}

export interface ClashingFile {
  file: string;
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
  // From stdin, a clash is an answer; as arguments, it would be a failure like any other.
  const ask = [...at, "merge-tree", "--stdin", "--name-only", "--no-messages"];
  const said = await gitBytes(ask, hardened(env), 120_000, `${head} ${commit}\n`);
  const [clean, , ...rest] = said.toString("utf8").split("\0");
  const names = clean === "0" ? rest.slice(0, rest.indexOf("")) : [];
  const files: ClashingFile[] = [];
  for (const file of new Set(names)) {
    const log = ["log", "--first-parent", `-n${MOST_NAMED}`, "--format=%h%x00%s"];
    const range = [`${head}..${commit}`, "--", `:(literal)${file}`];
    const lines = (await git([...at, ...log, ...range], hardened(env))).split("\n");
    files.push({ file, by: [...new Set(lines.filter(Boolean).map(changeNamed))] });
  }
  return { branch, commit, files };
}

/** For `pack-objects --revs`: leaves out what the commits have that the work began from, and merges in. */
export const addsTo = (base: string, merged?: string) =>
  [base, merged].flatMap((one) => (one ? [`^${one}\n`] : [])).join("");

const listed = (all: string[]) => all.join(", ").replace(/, ([^,]*)$/, " and $1");

/** What changed a file on the branch, in a sentence. */
export const changedBy = ({ by }: ClashingFile, branch: string): string =>
  by.length ? `Changed on ${branch} by ${listed(by)}.` : `Changed on ${branch} too.`;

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

type State = "approved" | "running";

/** Whether the ticket's next run, or the one going on, settles a clash of its PR. */
export function settles(store: TicketStore, { repo, number }: TicketKey): boolean {
  if (store.lastLook(repo, number)) return false; // it changes nothing
  return store.pendingFix(repo, number)?.review.adapter === CLASH;
}

/**
 * The other ticket whose clash is being settled, as why this one's waits; null when none is. One at a
 * time, so that no two redo each other's work. One that waits for the user holds up nobody.
 */
export function settledFirst(
  store: TicketStore,
  { repo, number }: TicketKey,
  states: readonly State[] = ["approved", "running"],
): string | null {
  const other = store
    .tickets()
    .filter((one) => one.repo === repo && one.number !== number)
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

/**
 * Refuses the work of a run that was to settle a clash and didn't: it lacks the newest base, or still
 * holds the markers of its merge.
 */
export async function checkSettled(clone: Clone, tip: string, env: NodeJS.ProcessEnv) {
  const { mirror, merged } = clone;
  if (!merged) return;
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  await g("merge-base", "--is-ancestor", merged, tip).catch(() => {
    throw new Error("it didn't settle the clash: the newest changes aren't in its work");
  });
  // Named with what was merged, so never a file that only speaks of markers.
  const ends = ["-e", `^>>>>>>> ${merged}`, "-e", `^>>>>>>> ${NEWEST_TAG}$`]; // or a merge it began again
  const left = await g("grep", "-l", "-z", ...ends, tip).catch((error) => {
    if ((error as Error).message === "git grep failed") return ""; // it found none, and says nothing
    throw error;
  });
  const [file] = left.split("\0");
  if (file)
    throw new Error(
      `it didn't settle the clash: ${file.slice(tip.length + 1)} still holds both sides`,
    );
}
