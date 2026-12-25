// The undo of one merge, made and checked with git in the engine's own mirror of the repo, never in the
// user's checkout: `git revert -m 1` on the default branch's newest commit, and whether that takes out
// exactly what the merge brought. Nothing here goes by what a pull request says.
// See docs/architecture.md, "When main breaks".
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, inGithub, isExactUndo } from "../../../ci/exact-undo.ts";
import { toolEnv } from "./claude-worker.ts";
import { removeTemp } from "./delete.ts";
import {
  freshMirror,
  git,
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
 * An undo of a merge as one commit on the default branch's newest commit; or why there is none: what the
 * merge brought is `gone` from the branch already, taking it out `clashes` with what came since, or that
 * would push what looks like a `secret`, which `found` names.
 */
export type Undo =
  { head: string } | { none: "gone" | "clashes" } | { none: "secret"; found: string };

/** Git, or the disk under it, failed on this Mac: nothing GitHub said. */
export class GitFailed extends Error {}

/** How git says that it is GitHub, or the way there, that failed. */
const REMOTE =
  /unable to access|could not (?:resolve|read from remote)|connection|timed out|HTTP|remote:|remote end/i;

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
    try {
      const { mirror, branch } = await freshMirror(isolation, repo, tools);
      const g: Run = async (...args) =>
        (await git(["-C", mirror, ...SAFE, ...args], hardened(tools))).trim();
      return await work(g, mirror, branch);
    } catch (error) {
      const { message } = error as Error;
      throw REMOTE.test(message) ? error : new GitFailed(message);
    }
  });
}

const holds = (asked: Promise<string>) =>
  asked.then(
    () => true,
    () => false,
  );

const isAncestor = (g: Run, old: string, of: string) =>
  holds(g("merge-base", "--is-ancestor", old, of));

/** Git on a mirror, as `exact-undo.ts` runs it: its output whole. */
const raw = (mirror: string, env: NodeJS.ProcessEnv) => (args: string[]) =>
  git(["-C", mirror, ...SAFE, ...args], hardened(env));

/**
 * What `use` makes of the files as they are on `tip` with the merge taken out, a tree; null when that
 * clashes. Done in a throwaway repo that reads the mirror's objects and writes only its own.
 */
async function reverted<T>(
  mirror: string,
  env: NodeJS.ProcessEnv,
  { commit, tip }: { commit: string; tip: string },
  use: (g: Run, tree: string, dir: string) => Promise<T>,
): Promise<T | null> {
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
    return await use(g, await g("write-tree"), dir);
  } finally {
    await removeTemp(dir);
  }
}

const tipOf = (g: Run, branch: string) =>
  g("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);

/** Whether what the merge brought is out of the default branch's newest commit, however that came. */
export function isOut(place: UndoPlace, { commit }: Merged): Promise<boolean> {
  const env = toolEnv(place.env);
  return onMirror(place, async (g, mirror, branch) => {
    const tip = await tipOf(g, branch);
    if (!(await isAncestor(g, commit, tip))) return true;
    const now = await g("rev-parse", `${tip}^{tree}`);
    return (await reverted(mirror, env, { commit, tip }, async (_, tree) => tree === now)) ?? false;
  });
}

/**
 * Makes the undo of a merge on the default branch's newest commit, in the mirror only. `onto` is the
 * undo as it was made before the branch moved on: the new one goes on from it, so it never needs force.
 */
export function makeUndo(place: UndoPlace, merged: Merged, onto?: string): Promise<Undo> {
  const env = toolEnv(place.env);
  return onMirror(place, async (g, mirror, branch) => {
    const { pr, commit } = merged;
    const tip = await tipOf(g, branch);
    if (!(await isAncestor(g, commit, tip))) return { none: "gone" };
    const said = `Undo pull request #${pr}\n\n${branch} stopped passing its checks with it. This reverts its merge, ${commit}.`;
    const head = await reverted(mirror, env, { commit, tip }, async (own, tree, dir) => {
      const parents = [...(onto ? [onto] : []), tip].flatMap((one) => ["-p", one]);
      const made = await own("commit-tree", tree, ...parents, "-m", said);
      const ref = undoRef(pr);
      await own("update-ref", ref, made);
      const from = ["--quiet", "--no-tags", "--no-write-fetch-head", dir, `+${ref}:${ref}`];
      await g("fetch", ...from);
      return made;
    });
    if (head === null) return { none: "clashes" };
    if (!(await changedFiles(raw(mirror, env), tip, head)).length) return { none: "gone" };
    const found = await scanObjects(mirror, [`${tip}..${head}`], env, tip);
    return found ? { none: "secret", found } : { head };
  });
}

/** What git says of an undo on GitHub now. */
export interface UndoJudged {
  /** It starts from the default branch's newest commit, so merging it gives exactly its own files. */
  current: boolean;
  /** By the rule in `ci/exact-undo.ts`. */
  exact: boolean;
  /** It changes something in `.github/`. */
  github: boolean;
}

/** Judges the commit `head`, which has to be on GitHub, as the undo of a merge. */
export function judgeUndo(place: UndoPlace, merged: Merged, head: string): Promise<UndoJudged> {
  const env = toolEnv(place.env);
  return onMirror(place, async (g, mirror, branch) => {
    const tip = await tipOf(g, branch);
    if (!(await isAncestor(g, tip, head))) return { current: false, exact: false, github: false };
    const git = raw(mirror, env);
    const exact = await isExactUndo(git, { merge: merged.commit, tip, head });
    return { current: true, exact, github: inGithub(await changedFiles(git, tip, head)) };
  });
}

/**
 * Pushes the undo `head` to its branch, unless that already has it. `lost`: the mirror no longer has
 * that commit. `taken`: the branch holds commits that aren't in it. The push itself is started by `ask`,
 * once it is the mirror's turn and all else is done, so what `ask` goes by is as it is then; `refused` when
 * it didn't start it.
 */
export function pushUndo(
  place: UndoPlace,
  pr: number,
  head: string,
  ask: (push: () => Promise<void>) => Promise<boolean> = (push) => push().then(() => true),
): Promise<"pushed" | "lost" | "taken" | "refused"> {
  return onMirror(place, async (g, mirror) => {
    if (!(await holds(g("cat-file", "-e", `${head}^{commit}`)))) return "lost";
    const there = await g("for-each-ref", "--format=%(objectname)", `refs/heads/${undoBranch(pr)}`);
    if (there === head) return "pushed";
    if (there && !(await isAncestor(g, there, head))) return "taken";
    const push = () => pushOwn(mirror, head, undoBranch(pr), toolEnv(place.env));
    return (await ask(push)) ? "pushed" : "refused";
  });
}
