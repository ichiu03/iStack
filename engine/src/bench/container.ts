// The benchmark's container (bench/container/; docs/architecture.md, "Benchmark container"), as the
// harness sees it: whether this process is in it, whether agents' sandboxes work there, and what
// Claude Code's sandbox needs told differently on Linux.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { CLONE_GIT_DENIED, type Sandbox } from "../conductor/claude-worker.ts";

/** Left in the image by its Dockerfile. */
const MARKER = "/etc/istack-bench-container";

export const inContainer = () => process.platform === "linux" && existsSync(MARKER);

/**
 * What Claude Code's sandbox does for each command: a bubblewrap with its own /proc, then a second
 * user namespace inside it. Where the second is refused, claude still starts but every command
 * fails, so a run would grade nothing but that.
 */
const NESTED = [
  ...["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-all", "--proc", "/proc"],
  ...["unshare", "--user", "--map-root-user", "--pid", "--fork", "--mount-proc", "true"],
];

/** Throws unless a run here can mean something: in the container, with agents' sandboxes working. */
export async function requireContainer(): Promise<void> {
  if (!inContainer()) {
    throw new Error(
      "A benchmark run only works in its container: bench/container/run.sh run [the same flags]. Outside it agents and graded tests can't serve on 127.0.0.1, so even a correct fix is graded as a failure.",
    );
  }
  await promisify(execFile)("bwrap", NESTED, { timeout: 30_000 }).catch((error: Error) => {
    throw new Error(
      `Claude Code's sandbox can't run in this container, so every command an agent ran would fail: ${error.message.trim()}\nOn a Docker host with AppArmor (Ubuntu, Colima), see "Benchmark container" in docs/architecture.md.`,
    );
  });
}

/**
 * `sandbox` as Linux can enforce it. Where a path it denies doesn't exist, bubblewrap has to put an
 * empty, unreadable file there for the mount, and git refuses a repository with one at
 * `commondir`: every git command fails. So the clone's git files that don't exist yet aren't
 * denied, except that `objects/info` is denied whole. Harvest refuses a clone that gained any of
 * them (checkCloneGit, isolation.ts), so an attempt that makes one still can't use it. `exists` is
 * for a clone this process can't see into: one taken for absent would be left open to writes.
 */
export function linuxSandbox(sandbox: Sandbox, clone: string, exists = existsSync): Sandbox {
  const absent = CLONE_GIT_DENIED.map((name) => `${clone}/.git/${name}`).filter(
    (path) => !exists(path),
  );
  const denyWrite = sandbox.denyWrite.filter((path) => !absent.includes(path));
  return { ...sandbox, denyWrite: [...denyWrite, `${clone}/.git/objects/info`] };
}

/** Where Claude Code's sandbox can leave an empty file, and the folders that lead there. */
const PLACEHOLDERS = [
  { folders: [], names: ["commondir", "config.worktree", "shallow"] },
  { folders: ["objects", "objects/info"], names: ["alternates", "http-alternates"] },
];

/**
 * Removes the empty files Claude Code's own sandbox leaves in the clone's git folder for paths it
 * protects that don't exist (`config.worktree` and `objects/info/alternates`, seen with 2.1.347):
 * harvest refuses a clone that has one. Only an empty file goes, which git reads as nothing, so one
 * an attempt put something in is still refused; and nothing is reached through a link.
 */
export async function dropPlaceholders(clone: string): Promise<void> {
  const gitDir = join(clone, ".git");
  const info = (path: string) => lstat(path).catch(() => null);
  for (const { folders, names } of PLACEHOLDERS) {
    const parents = [gitDir, ...folders.map((name) => join(gitDir, name))];
    const real = await Promise.all(parents.map(async (dir) => (await info(dir))?.isDirectory()));
    if (!real.every(Boolean)) continue;
    for (const path of names.map((name) => join(parents.at(-1) as string, name))) {
      const found = await info(path);
      if (found?.isFile() && found.size === 0) await rm(path, { force: true });
    }
  }
}
