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
import { hardened as isolated, NO_MAINTENANCE, git as runGit } from "../conductor/isolation.ts";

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
  /** Where the PR's branch left its base branch (the diff's left side). */
  mergeBase: string;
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
}

const BRANCH = /^(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Fetches, reads and checks out the PR as PrCopy describes. */
export async function copyPr(request: CopyRequest): Promise<PrCopy> {
  const { url, pr, baseRef, defaultBranch, head, dir } = request;
  for (const branch of [baseRef, defaultBranch]) {
    if (!BRANCH.test(branch)) throw new Error(`odd branch name: ${JSON.stringify(branch)}`);
  }
  const env = hardened(request.env);
  const clone = join(dir, "clone");
  const git = (args: string[], timeout = 120_000) =>
    runGit(["-C", clone, ...SAFE, ...args], env, timeout);
  await mkdir(clone, { recursive: true, mode: 0o700 });
  await git(["init", "--quiet"]);
  const refs = [
    `+refs/pull/${pr}/head:refs/istack/head`,
    `+refs/heads/${baseRef}:refs/istack/base`,
    `+refs/heads/${defaultBranch}:refs/istack/rules`,
  ];
  await git(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", url, ...refs], 600_000);
  const fetched = (await git(["rev-parse", "--verify", "refs/istack/head^{commit}"])).trim();
  if (fetched !== head) throw new Error(`the PR's head moved to ${fetched} (gh said ${head})`);
  const base = (await git(["rev-parse", "--verify", "refs/istack/base^{commit}"])).trim();
  const mergeBase = (await git(["merge-base", base, head])).trim();
  const plain = ["--no-color", "--no-ext-diff", "--no-textconv"];
  const diff = join(dir, "diff.patch");
  await writeFile(diff, await git(["diff", ...plain, mergeBase, head]), { mode: 0o600 });
  const rules = (await git(["rev-parse", "--verify", "refs/istack/rules^{commit}"])).trim();
  const rule = (name: string) => git(["show", `${rules}:${name}`]).catch(() => null);
  const read = { review: await rule("REVIEW.md"), agents: await rule("AGENTS.md") };
  await git(["checkout", "--quiet", "--detach", head]);
  await rm(join(clone, ".git"), { recursive: true, force: true });
  return { clone, diff, mergeBase, rules: read };
}
