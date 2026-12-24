// A PR that clashes with what has merged since it was made: which files clash, which PRs changed them,
// and the start of the merge its own agent settles. The engine brings the newest base into the agent's
// clone, in one merge commit the agent finishes: never a rebase, so nothing on the PR is rewritten. See
// docs/architecture.md, "Settling a clash".
import { plain } from "../review/plain.ts";
import { CLASH, type Finding, LIMITS, type ReviewResult } from "../review/result.ts";
import {
  type Clone,
  git,
  hardened,
  type Left,
  MERGE_STYLE,
  SAFE,
  SAVER,
  tryMerge,
  type Unsettled,
} from "./isolation.ts";
import { type ByHand, type Kept, lookedOver, whyKept } from "./settled.ts";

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
    // Where one side made a folder of the file, git keeps the file as `<name>~<side>`.
    const paths = [one.file, one.file.replace(/~[^~/]*$/, "")].map((name) => `:(literal)${name}`);
    const range = [`${head}..${commit}`, "--", ...new Set(paths)];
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
  moved: (branch) => `moved, deleted or made a folder here and on ${branch}, not the same way`,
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

/** The most merges of a PR that are looked at for clashes, the newest first, and files changed by hand in one. */
const MOST_MERGES = 5;
const MOST_BY_HAND = 100;

/** What a PR's reviewer and the user are told of the clashes settled in it. */
export interface Settled {
  /** For its reviewer: each file that clashed or was changed by hand, one line each. */
  lines: string[];
  /** For the user too: what was handed in just as the merge left it. */
  kept: Finding[];
}

/** The category of a finding of the engine's own: a file handed in as the merge left it. */
export const KEPT = "kept-as-left";

/** Why a file is as the merge left it, as the user and the reviewer read it. */
function reasonOf(kept: Kept, body: string): string {
  const why = whyKept({ body, before: "" }, kept);
  return why ? `Its agent says why: "${plain(why, 500)}"` : "Its pull request doesn't say why";
}

function keptFinding({ file, as, left }: Kept, branch: string, reason: string): Finding {
  const moved = as === file ? "" : `, now as ${plain(as, 100)}`;
  return {
    ...{ file: namable(as) ? as : null, line: null, severity: "nit", category: KEPT },
    title: `${plain(file, 100)} was handed in as the merge left it${moved}`.slice(0, LIMITS.title),
    body: `It clashed: ${LEFT[left](branch)}. ${reason}.`,
  };
}

function byHandLine({ file, undoes, later }: ByHand): string {
  const by = later
    ? "a later commit takes back something others changed there"
    : `was changed by hand in the merge${undoes ? ", which takes back something others changed there" : ""}`;
  return `${plain(file, 300)}: it didn't clash, and ${by}.`;
}

/** Those that take others' work back come first, as a long list is cut. */
function byHandLines(all: ByHand[]): string[] {
  const named = [...all].sort((a, b) => Number(b.undoes) - Number(a.undoes)).slice(0, MOST_BY_HAND);
  const more = all.length - named.length;
  return [
    ...named.map(byHandLine),
    ...(more ? [`${more} more files that didn't clash were changed by hand.`] : []),
  ];
}

/**
 * What a PR's `head` settled, by the merges of `branch` it holds: how each file clashed, which are as git
 * left them, with the reason its `body` gives, what was changed by hand besides, and what a later commit takes
 * back of the others' work. Nothing when git settled all of it and it is as git did.
 */
export async function clashesSettled(
  mirror: string,
  { head, branch, body }: { head: string; branch: string; body: string },
  env: NodeJS.ProcessEnv,
): Promise<Settled> {
  const list = ["rev-list", "--first-parent", "--merges", "--parents", `-n${MOST_MERGES}`, head];
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const merges = await g(...list, `^refs/heads/${branch}`);
  const found: Settled = { lines: [], kept: [] };
  if (!merges.trim()) return found;
  const newest = (await g("merge-base", head, `refs/heads/${branch}`)).trim();
  for (const line of merges.split("\n").filter(Boolean)) {
    const [now = "", ours = "", theirs = ""] = line.split(" ");
    const { files } = await prClash(mirror, ours, { branch, commit: theirs }, env);
    const { kept, byHand } = await lookedOver({ mirror, ours, theirs, now }, { head, newest }, env);
    const reasons = new Map(kept.map((one) => [one.file, reasonOf(one, body)]));
    found.kept.push(...kept.map((one) => keptFinding(one, branch, reasons.get(one.file) ?? "")));
    for (const one of files) {
      const reason = reasons.get(one.file);
      const said = reason ? ` Handed in just as the merge left it. ${reason}.` : "";
      found.lines.push(`${plain(one.file, 300)}: ${changedBy(one, branch)}${said}`);
    }
    found.lines.push(...byHandLines(byHand));
  }
  // One file may be lost to more than one of the merges.
  return { ...found, lines: [...new Set(found.lines)] };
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
  const how = [...MERGE_STYLE, "merge", "--quiet", "--no-ff", "--no-commit"];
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
