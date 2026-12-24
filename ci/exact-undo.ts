// What makes a change the exact undo of one merge: one rule, for the engine that opens such an undo
// (`engine/src/conductor/undo-git.ts`) and for the test-change guard that judges it. It goes by git's own
// objects, never by what a pull request says, who opened it or what its branch is called.

/** Runs git in a repo that has the commits, and answers what it printed. */
type Git = (args: string[]) => string | Promise<string>;

/** Every file that differs between two commits, NUL-separated: its mode and blob in each, and its name. */
const RAW = [
  ...["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames"],
  "--ignore-submodules=none",
];

/** The files that differ between two commits. */
export async function changedFiles(git: Git, from: string, to: string): Promise<string[]> {
  const raw = await git([...RAW, from, to]);
  return raw.split("\0").filter((_, i) => i % 2 === 1);
}

/** Whether `head` has all of `tip` in its past; false too when git can't tell. */
async function isOn(git: Git, tip: string, head: string): Promise<boolean> {
  try {
    await git(["merge-base", "--is-ancestor", tip, head]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether merging `head` into the branch at `tip` undoes `merge` and nothing else: each file the merge
 * touched is on `tip` just as the merge left it, `head` has it just as it was before the merge, and no other
 * file changes. A file anyone changed since makes it inexact, wherever in it they did.
 *
 * `head` has to have `tip` in its past: only then is what GitHub merges the files `head` has. From an older
 * commit it takes over only what `head` changed since that, so files compared with `tip` say nothing of it.
 */
export async function isExactUndo(
  git: Git,
  { merge, tip, head }: { merge: string; tip: string; head: string },
): Promise<boolean> {
  if (!(await isOn(git, tip, head))) return false;
  const back = await git([...RAW, merge, `${merge}^1`]);
  return back !== "" && back === (await git([...RAW, tip, head]));
}

/** Whether any of the files is in `.github/`, whose undo always waits for the user. */
export const inGithub = (files: string[]) => files.some((file) => /^\.github(\/|$)/i.test(file));

/**
 * The merge that `head` undoes exactly, or null: one the branch at `tip` made itself, with two parents.
 * Null too for an undo in `.github/`, and for a `head` that hasn't all of that branch.
 */
export async function undoneMerge(git: Git, tip: string, head: string): Promise<string | null> {
  const files = await changedFiles(git, tip, head);
  const [file] = files;
  if (!file || inGithub(files)) return null;
  // The last commit of the branch's own to touch a file: only that one left it as it is on `tip`.
  const last = ["--literal-pathspecs", "rev-list", "-1", "--first-parent", tip];
  const merge = (await git([...last, "--", file])).trim();
  // Asked for without the file: with one, git leaves out the parents that don't have it.
  const [, ...parents] = (await git(["rev-list", "--parents", "-1", merge])).trim().split(" ");
  if (parents.length !== 2) return null;
  return (await isExactUndo(git, { merge, tip, head })) ? merge : null;
}
