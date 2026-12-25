// A clean copy of a PR's head for a review, fetched as data: the PR's ref, its base branch and the
// repo's default branch into a fresh repository, the diff and the default branch's rules read with
// git (never the base's: a PR can be based on a branch its author made), then the head checked out
// with no symlinks (a link to `~/.ssh` would be a plain file holding its target's path) and the git
// folder removed, so the reviewer sees only the PR's files. Every git command has no global or
// system config and no inherited GIT_* variable, no hooks, fsmonitor or background maintenance, no
// prompt, no lazy fetch, every fetched object checked, only https and local transports, and a
// timeout that kills the process group.
// git itself and its base environment are the conductor's (`conductor/isolation.ts`).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { remove } from "../conductor/delete.ts";
import {
  hardened as isolated,
  NO_MAINTENANCE,
  git as runGit,
  unsafePackages,
} from "../conductor/isolation.ts";
import { hasOwnTool } from "../conductor/prove-tool.ts";
import { type ChangedFile, changedFiles } from "./diff.ts";

const SAFE = [
  ...NO_MAINTENANCE,
  ...["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.symlinks=false"],
  ...["-c", "protocol.allow=never", "-c", "protocol.https.allow=always"],
  ...["-c", "protocol.file.allow=always", "-c", "transfer.fsckObjects=true"],
  // gh's login, the one credential the engine uses; for a public repo nothing is asked.
  ...["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"],
];

/** The conductor's hardened git environment, after dropping the engine's own GIT_* (GIT_DIR...). */
export const hardened = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  isolated(Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_"))));

/** The PR's head checked out (no git folder), the diff base...head, and the default branch's rules. */
export interface PrCopy {
  clone: string;
  diff: string;
  /** The files it touches. */
  changed: ChangedFile[];
  /** Where the PR's branch left its base branch (the diff's left side). */
  mergeBase: string;
  /** With `both`: the merge base's files, like `clone`. */
  before?: string;
  /** With `both`: why the packages `before` names mustn't be installed outside a sandbox, or null. */
  unsafePackages?: string | null;
  rules: { review: string | null; agents: string | null };
  /** Whether the default branch has a tool of its own that opens the repo's app (hasOwnTool). */
  ownTool: boolean;
}

export interface CopyRequest {
  /** Where to fetch from: `https://github.com/<repo>.git`, or a local repository in tests. */
  url: string;
  pr: number;
  baseRef: string;
  /** The repo's default branch, where the review rules are read. */
  defaultBranch: string;
  /** The head gh reported: the copy is refused if the PR's ref has moved on since. */
  head: string;
  /** An empty folder for the copy; it gets `clone/` and `diff.patch`. */
  dir: string;
  env: NodeJS.ProcessEnv;
  /** Also copies the version before the PR, to `dir`/before. */
  both?: boolean;
  /** Stops it, with whatever git is running. */
  signal?: AbortSignal;
}

const BRANCH = /^(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

function checkBranch(branch: string): void {
  if (!BRANCH.test(branch)) throw new Error(`odd branch name: ${JSON.stringify(branch)}`);
}

/** Where a copy goes, and what its git commands run with. */
type CopyPlace = Pick<CopyRequest, "url" | "dir" | "env"> & { signal?: AbortSignal };

/** A fresh repository at `dir`/clone holding `refs`, and git in it. */
async function fetchInto({ url, dir, env: from, signal }: CopyPlace, refs: string[]) {
  const env = hardened(from);
  const clone = join(dir, "clone");
  const git = (args: string[], timeout = 120_000) =>
    runGit(["-C", clone, ...SAFE, ...args], env, timeout, signal);
  await mkdir(clone, { recursive: true, mode: 0o700 });
  await git(["init", "--quiet"]);
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules"];
  await git([...fetch, url, ...refs], 600_000);
  /** Leaves only the files of `commit`: checked out, and the git folder removed. */
  const keepFiles = async (commit: string) => {
    await git(["checkout", "--quiet", "--detach", commit]);
    await remove(join(clone, ".git"), { in: clone });
  };
  return { clone, git, keepFiles };
}

/** The files of `mergeBase` in `dir`/before, and whether its packages are the default branch's own. */
async function oldVersion(
  git: (args: string[]) => Promise<string>,
  dir: string,
  mergeBase: string,
  rules: string,
) {
  const before = join(dir, "before");
  await git(["worktree", "add", "--quiet", "--detach", before, mergeBase]);
  await remove(join(before, ".git"), { in: before });
  const since = ["--raw", "-z", "--no-renames", "--no-ext-diff", `${rules}...${mergeBase}`];
  return { before, unsafePackages: unsafePackages(await git(["diff", ...since])) };
}

/** The file with every change iStack plants (planted-changes.ts), in iStack's own repo. */
const PLANTS = "engine/src/review/planted-changes.ts";
const BLANK = `// Left out of every copy that is checked: it has the changes iStack plants to test its checks.
import type { PlantedChange } from "./plant.ts";

export const PLANTED_CHANGES: readonly PlantedChange[] = [];
`;

/**
 * Blanks that file in both versions of a copy, real or planted alike, so whoever checks one can't look up
 * which it was given. Not where the change itself is to that file: then that is what is checked.
 */
async function withoutPlants(before: string, clone: string): Promise<void> {
  const files = [before, clone].map((dir) => join(dir, PLANTS));
  const [was, is] = await Promise.all(
    files.map((file) => readFile(file, "utf8").catch(() => null)),
  );
  if (was === null || was !== is) return;
  for (const file of files) await writeFile(file, BLANK);
}

const TIP = /^ref: refs\/heads\/(\S+)\tHEAD\n([0-9a-f]{40,64})\tHEAD$/m;

/** The repo's default branch and its newest commit; asked from `dir`, an existing folder. */
export async function tipOf({ url, dir, env, signal }: CopyPlace) {
  const args = ["-C", dir, ...SAFE, "ls-remote", "--symref", url, "HEAD"];
  const [, branch, commit] = TIP.exec(await runGit(args, hardened(env), 120_000, signal)) ?? [];
  if (!branch || !commit) throw new Error("the repo has no default branch");
  return { branch, commit };
}

/** A copy of `branch` alone, as data (no git folder), in `dir`/clone; `signal` stops it. */
export async function copyBranch(place: CopyPlace & { branch: string }): Promise<string> {
  checkBranch(place.branch);
  const ref = "refs/istack/head";
  const { clone, keepFiles } = await fetchInto(place, [`+refs/heads/${place.branch}:${ref}`]);
  await keepFiles(ref);
  return clone;
}

type Git = (args: string[]) => Promise<string>;

/** What two commits differ by: the diff, in `dir`, and the files it touches, real or planted alike. */
async function writeChange(git: Git, dir: string, from: string, to: string) {
  const plain = ["--no-color", "--no-ext-diff", "--no-textconv"];
  const diff = join(dir, "diff.patch");
  await writeFile(diff, await git(["diff", ...plain, from, to]), { mode: 0o600 });
  const names = ["diff", "--name-status", "-z", "--find-renames", "--no-ext-diff"];
  return { diff, changed: changedFiles(await git([...names, from, to])) };
}

/** The repo's review rules at a commit. */
async function rulesAt(git: Git, commit: string): Promise<PrCopy["rules"]> {
  const rule = (name: string) => git(["show", `${commit}:${name}`]).catch(() => null);
  return { review: await rule("REVIEW.md"), agents: await rule("AGENTS.md") };
}

/** Fetches, reads and checks out the PR as PrCopy describes. */
export async function copyPr(request: CopyRequest): Promise<PrCopy> {
  const { pr, baseRef, defaultBranch, head, dir, both } = request;
  for (const branch of [baseRef, defaultBranch]) checkBranch(branch);
  const { clone, git, keepFiles } = await fetchInto(request, [
    `+refs/pull/${pr}/head:refs/istack/head`,
    `+refs/heads/${baseRef}:refs/istack/base`,
    `+refs/heads/${defaultBranch}:refs/istack/rules`,
  ]);
  const fetched = (await git(["rev-parse", "--verify", "refs/istack/head^{commit}"])).trim();
  if (fetched !== head) throw new Error(`the PR's head moved to ${fetched} (gh said ${head})`);
  const base = (await git(["rev-parse", "--verify", "refs/istack/base^{commit}"])).trim();
  const mergeBase = (await git(["merge-base", base, head])).trim();
  const change = await writeChange(git, dir, mergeBase, head);
  const rules = (await git(["rev-parse", "--verify", "refs/istack/rules^{commit}"])).trim();
  const read = await rulesAt(git, rules);
  const ownTool = await hasOwnTool(git, rules);
  const old: Partial<PrCopy> = both ? await oldVersion(git, dir, mergeBase, rules) : {};
  await keepFiles(head);
  if (old.before) await withoutPlants(old.before, clone);
  return { clone, ...change, mergeBase, rules: read, ownTool, ...old };
}

/** Files by path, and what the change would be called. */
export interface MadeChange {
  title: string;
  files: Record<string, string>;
}

/**
 * The same copy of a change nobody made: the newest commit of the repo's default branch, and what
 * `make`, told every path in it, adds. The commit is made in the copy's own git folder, which goes with
 * it: it is never in another repository, and has no way to GitHub.
 */
export async function copyMade(
  place: CopyPlace & { branch: string; make: (paths: string[]) => MadeChange },
): Promise<PrCopy & { head: string }> {
  const { dir, branch, make } = place;
  checkBranch(branch);
  const { clone, git, keepFiles } = await fetchInto(place, [
    `+refs/heads/${branch}:refs/istack/rules`,
  ]);
  const base = (await git(["rev-parse", "--verify", "refs/istack/rules^{commit}"])).trim();
  const paths = (await git(["ls-tree", "-r", "-z", "--name-only", base])).split("\0");
  const { title, files } = make(paths.filter(Boolean));
  const made = join(dir, "made");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(made, path)), { recursive: true });
    await writeFile(join(made, path), text);
  }
  await git(["read-tree", base]);
  await git([`--work-tree=${made}`, "add", "--force", "--", ...Object.keys(files)]);
  const tree = (await git(["write-tree"])).trim();
  const who = ["-c", "user.name=istack", "-c", "user.email=istack@localhost"];
  const head = (await git([...who, "commit-tree", tree, "-p", base, "-m", title])).trim();
  await remove(made, { in: dir });
  await git(["read-tree", "--empty"]); // so that every file is written now, as in a real copy
  const change = await writeChange(git, dir, base, head);
  const rules = await rulesAt(git, base);
  const ownTool = await hasOwnTool(git, base);
  const old = await oldVersion(git, dir, base, base);
  await keepFiles(head);
  await withoutPlants(old.before, clone);
  return { clone, ...change, mergeBase: base, rules, ownTool, head, ...old };
}
