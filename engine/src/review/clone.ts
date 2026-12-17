// A clean copy of a PR's head for a review, fetched as data: the PR's ref and its base branch into a
// fresh repository, the diff and the base branch's rules read with git, then the head checked out
// with no symlinks (a link to `~/.ssh` would be a plain file holding its target's path) and the git
// folder removed, so the reviewer sees only the PR's files. Every git command has no global or
// system config, no hooks or fsmonitor, no prompt, only https and local transports, and a timeout.
// TODO(after #39 merges): share `hardened`, `git` and the mirror with `conductor/isolation.ts`.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const SAFE = [
  ...["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.symlinks=false"],
  ...["-c", "protocol.allow=never", "-c", "protocol.https.allow=always"],
  ...["-c", "protocol.file.allow=always"],
  // gh's login, the one credential the engine uses; for a public repo nothing is asked.
  ...["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"],
];

const hardened = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
});

/** The PR's head checked out (no git folder), the diff base...head, and the base branch's rules. */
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
  /** The head gh reported: the copy is refused if the PR's ref has moved on since. */
  head: string;
  /** An empty folder for the copy; it gets `clone/` and `diff.patch`. */
  dir: string;
  env: NodeJS.ProcessEnv;
}

const BRANCH = /^(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Fetches, reads and checks out the PR as PrCopy describes. */
export async function copyPr(request: CopyRequest): Promise<PrCopy> {
  const { url, pr, baseRef, head, dir } = request;
  if (!BRANCH.test(baseRef)) throw new Error(`odd base branch name: ${JSON.stringify(baseRef)}`);
  const env = hardened(request.env);
  const clone = join(dir, "clone");
  const git = async (args: string[], timeout = 120_000) =>
    (
      await promisify(execFile)("git", ["-C", clone, ...SAFE, ...args], {
        env,
        timeout,
        maxBuffer: 64 * 1024 * 1024,
      })
    ).stdout;
  await mkdir(clone, { recursive: true, mode: 0o700 });
  await git(["init", "--quiet"]);
  const refs = [
    `+refs/pull/${pr}/head:refs/istack/head`,
    `+refs/heads/${baseRef}:refs/istack/base`,
  ];
  await git(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", url, ...refs], 600_000);
  const fetched = (await git(["rev-parse", "--verify", "refs/istack/head^{commit}"])).trim();
  if (fetched !== head) throw new Error(`the PR's head moved to ${fetched} (gh said ${head})`);
  const base = (await git(["rev-parse", "--verify", "refs/istack/base^{commit}"])).trim();
  const mergeBase = (await git(["merge-base", base, head])).trim();
  const plain = ["--no-color", "--no-ext-diff", "--no-textconv"];
  const diff = join(dir, "diff.patch");
  await writeFile(diff, await git(["diff", ...plain, mergeBase, head]), { mode: 0o600 });
  const rule = (name: string) => git(["show", `${base}:${name}`]).catch(() => null);
  const rules = { review: await rule("REVIEW.md"), agents: await rule("AGENTS.md") };
  await git(["checkout", "--quiet", "--detach", head]);
  await rm(join(clone, ".git"), { recursive: true, force: true });
  return { clone, diff, mergeBase, rules };
}
