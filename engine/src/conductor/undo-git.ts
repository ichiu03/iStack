// The undo of one merge, made and checked with git in the engine's own mirror of the repo, never in the
// user's checkout: `git revert -m 1` on the default branch's newest commit, and whether that takes out
// exactly what the merge brought. Nothing here goes by what a pull request says.
// See docs/architecture.md, "When main breaks".
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolEnv } from "./claude-worker.ts";
import {
  freshMirror,
  git,
  gitBytes,
  hardened,
  type IsolationPlaces,
  mirrorOf,
  pushOwn,
  SAFE,
  SAVER,
  scanObjects,
  serial,
} from "./isolation.ts";

/** Where git runs for an undo. */
export interface UndoPlace {
  isolation: IsolationPlaces;
  env: NodeJS.ProcessEnv;
  repo: string;
}

/** The merge to undo: its PR, and the commit GitHub made of it. */
export interface Merged {
  pr: number;
  commit: string;
}

/**
 * An undo of a merge as one commit on the default branch's newest commit, `tip`: whether it is exact;
 * or why there is none: what the merge brought is `gone` from the branch already, or taking it out
 * `clashes` with what came since.
 */
export type Undo = { tip: string } & (
  | { head: string; exact: boolean }
  | { none: "gone" | "clashes" }
);

/** The undo's branch: one name per merge, so that GitHub never has two of them. */
export const undoBranch = (pr: number) => `istack/undo-${pr}`;
/** Where the undo is kept in the mirror. */
const undoRef = (pr: number) => `refs/istack/undo/${pr}`;

type Run = (...args: string[]) => Promise<string>;

/** Runs `work` on the repo's mirror as GitHub has it now, one at a time. */
function onMirror<T>(
  { isolation, env, repo }: UndoPlace,
  work: (g: Run, mirror: string, branch: string) => Promise<T>,
): Promise<T> {
  const tools = toolEnv(env);
  return serial(mirrorOf(isolation, repo), async () => {
    const { mirror, branch } = await freshMirror(isolation, repo, tools);
    const g: Run = async (...args) =>
      (await git(["-C", mirror, ...SAFE, ...args], hardened(tools))).trim();
    return work(g, mirror, branch);
  });
}

const holds = (asked: Promise<string>) =>
  asked.then(
    () => true,
    () => false,
  );

const isAncestor = (g: Run, old: string, of: string) =>
  holds(g("merge-base", "--is-ancestor", old, of));

const DIFF = [
  ...["diff", "-U0", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"],
  ...["--full-index", "--binary"],
];

/**
 * What changes from one commit to another, as one text per run of changed lines with its file's name and
 * mode, and how often each is there. Where in the file it is doesn't count, since others may have added
 * lines above it; nor do blob ids, which name the whole file.
 */
async function changes(mirror: string, env: NodeJS.ProcessEnv, from: string, to: string) {
  const bytes = await gitBytes(["-C", mirror, ...SAFE, ...DIFF, from, to], hardened(env));
  const found = new Map<string, number>();
  const add = (one: string) => found.set(one, (found.get(one) ?? 0) + 1);
  // As latin1, which keeps every byte. A changed line starts with + or -, so none reads as a header.
  for (const file of bytes.toString("latin1").split(/^(?=diff --git )/m)) {
    if (!file) continue;
    const [head = "", ...parts] = file.split(/^@@ .*\n/m);
    const header = head.replace(/^index .*\n/m, "");
    if (!parts.length) add(header);
    for (const part of parts) add(`${header}${part}`);
  }
  return found;
}

/**
 * Whether `head` is an exact undo of the merge on top of `tip`: the files are as they were before that
 * merge, or every change it makes is one the merge made, backwards.
 */
async function isExact(
  g: Run,
  mirror: string,
  env: NodeJS.ProcessEnv,
  { commit, tip, head }: { commit: string; tip: string; head: string },
): Promise<boolean> {
  const tree = (of: string) => g("rev-parse", "--verify", `${of}^{tree}`);
  if ((await tree(head)) === (await tree(`${commit}^1`))) return true;
  const back = await changes(mirror, env, commit, `${commit}^1`);
  const made = await changes(mirror, env, tip, head);
  return [...made].every(([one, times]) => times <= (back.get(one) ?? 0));
}

/**
 * The files as they are on `tip` with the merge taken out, as a tree in the mirror's objects; null when
 * that clashes. Done in a throwaway repo that reads the mirror's objects and writes only its own.
 */
async function revert(
  mirror: string,
  env: NodeJS.ProcessEnv,
  { pr, commit }: Merged,
  tip: string,
  commitOn: (g: Run, tree: string) => Promise<string>,
): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), "istack-undo-"));
  try {
    const own = { ...hardened(env), ...SAVER };
    const g: Run = async (...args) => (await git(["-C", dir, ...SAFE, ...args], own)).trim();
    await g("init", "--quiet", "--template=");
    await writeFile(join(dir, ".git", "objects", "info", "alternates"), `${mirror}/objects\n`);
    await g("checkout", "--quiet", "--detach", tip);
    try {
      await g("revert", "--no-commit", "-m", "1", commit);
    } catch (error) {
      if (await g("ls-files", "--unmerged")) return null;
      throw error;
    }
    const head = await commitOn(g, await g("write-tree"));
    const ref = undoRef(pr);
    await g("update-ref", ref, head);
    const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", dir, `+${ref}:${ref}`];
    await git(["-C", mirror, ...SAFE, ...fetch], hardened(env));
    return head;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Makes the undo of a merge on the default branch's newest commit, in the mirror only. `onto` is the
 * undo as it was made before the branch moved on: the new one goes on from it, so it never needs force.
 */
export function makeUndo(place: UndoPlace, merged: Merged, onto?: string): Promise<Undo> {
  const env = toolEnv(place.env);
  return onMirror(place, async (g, mirror, branch) => {
    const { pr, commit } = merged;
    const tip = await g("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
    if (!(await isAncestor(g, commit, tip))) return { tip, none: "gone" };
    const said = `Undo pull request #${pr}\n\n${branch} stopped passing its checks with it. This reverts its merge, ${commit}.`;
    const head = await revert(mirror, env, merged, tip, (own, tree) => {
      const parents = [...(onto ? [onto] : []), tip].flatMap((one) => ["-p", one]);
      return own("commit-tree", tree, ...parents, "-m", said);
    });
    if (head === null) return { tip, none: "clashes" };
    if ((await g("diff", "--name-only", "--no-ext-diff", tip, head)) === "")
      return { tip, none: "gone" };
    const secret = await scanObjects(mirror, `${tip}..${head}`, env);
    if (secret) throw new Error(`its undo would push what looks like a secret: ${secret}`);
    return { tip, head, exact: await isExact(g, mirror, env, { commit, tip, head }) };
  });
}

/** What git says of an undo on GitHub now. */
export interface UndoJudged {
  tip: string;
  /** It starts from the default branch's newest commit, so merging it gives exactly its own files. */
  current: boolean;
  exact: boolean;
}

/** Judges the commit `head`, which has to be on GitHub, as the undo of a merge. */
export function judgeUndo(place: UndoPlace, merged: Merged, head: string): Promise<UndoJudged> {
  const env = toolEnv(place.env);
  return onMirror(place, async (g, mirror, branch) => {
    const tip = await g("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
    const current = await isAncestor(g, tip, head);
    const of = { commit: merged.commit, tip, head };
    return { tip, current, exact: current && (await isExact(g, mirror, env, of)) };
  });
}

/**
 * Pushes the undo `head` to its branch, unless that already has it. `lost`: the mirror no longer has
 * that commit. `taken`: the branch holds commits that aren't in it.
 */
export function pushUndo(
  place: UndoPlace,
  pr: number,
  head: string,
): Promise<"pushed" | "lost" | "taken"> {
  return onMirror(place, async (g, mirror) => {
    if (!(await holds(g("cat-file", "-e", `${head}^{commit}`)))) return "lost";
    const there = await g("for-each-ref", "--format=%(objectname)", `refs/heads/${undoBranch(pr)}`);
    if (there === head) return "pushed";
    if (there && !(await isAncestor(g, there, head))) return "taken";
    await pushOwn(mirror, head, undoBranch(pr), toolEnv(place.env));
    return "pushed";
  });
}
