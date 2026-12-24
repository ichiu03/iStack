// A clean copy of a PR's head for a review, fetched as data: the PR's ref, its base branch and the
// repo's default branch into a fresh repository, the diff and the default branch's rules read with
// git (never the base's: a PR can be based on a branch its author made), then the head checked out
// with no symlinks (a link to `~/.ssh` would be a plain file holding its target's path) and the git
// folder removed, so the reviewer sees only the PR's files. Every git command has no global or
// system config and no inherited GIT_* variable, no hooks, fsmonitor or background maintenance, no
// prompt, no lazy fetch, every fetched object checked, only https and local transports, and a
// timeout that kills the process group.
// git itself and its base environment are the conductor's (`conductor/isolation.ts`).
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  hardened as isolated,
  NO_MAINTENANCE,
  git as runGit,
  unsafePackages,
} from "../conductor/isolation.ts";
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
    await rm(join(clone, ".git"), { recursive: true, force: true });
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
  await rm(join(before, ".git"), { force: true });
  const since = ["--raw", "-z", "--no-renames", "--no-ext-diff", `${rules}...${mergeBase}`];
  return { before, unsafePackages: unsafePackages(await git(["diff", ...since])) };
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
  const plain = ["--no-color", "--no-ext-diff", "--no-textconv"];
  const diff = join(dir, "diff.patch");
  await writeFile(diff, await git(["diff", ...plain, mergeBase, head]), { mode: 0o600 });
  const names = ["diff", "--name-status", "-z", "--find-renames", "--no-ext-diff"];
  const changed = changedFiles(await git([...names, mergeBase, head]));
  const rules = (await git(["rev-parse", "--verify", "refs/istack/rules^{commit}"])).trim();
  const rule = (name: string) => git(["show", `${rules}:${name}`]).catch(() => null);
  const read = { review: await rule("REVIEW.md"), agents: await rule("AGENTS.md") };
  const old = both ? await oldVersion(git, dir, mergeBase, rules) : {};
  await keepFiles(head);
  return { clone, diff, changed, mergeBase, rules: read, ...old };
}
