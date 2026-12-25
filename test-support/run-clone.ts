// A run's private clone on real git, without an engine, for tests of what is let through to GitHub:
// the world's bare repo is GitHub, and its checkout the machine the work is done on.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Attempt } from "../engine/src/api.ts";
import { claudeTemp } from "../engine/src/conductor/claude-worker.ts";
import { type Clone, isolatedClone } from "../engine/src/conductor/isolation.ts";
import { runWorld } from "./worker-fake.ts";

const ME = ["-c", "user.name=test", "-c", "user.email=test@example.com"];

/** git in `cwd`, as someone; answers its output, trimmed. */
export const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...ME, ...args], { encoding: "utf8" }).trim();

/** The same, with `input` on its stdin. */
export const gitGiven = (cwd: string, input: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { input, encoding: "utf8" }).trim();

/** Commits `files` in `cwd`, one commit each (null deletes one); answers the last commit. */
export async function commitFiles(cwd: string, files: [string, string | null][]): Promise<string> {
  for (const [name, text] of files) {
    await mkdir(dirname(join(cwd, name)), { recursive: true });
    if (text === null) await rm(join(cwd, name));
    else await writeFile(join(cwd, name), text);
    gitIn(cwd, "add", "-A", "--", name);
    gitIn(cwd, "commit", "-qm", `Change ${name}`);
  }
  return gitIn(cwd, "rev-parse", "HEAD");
}

/** Merged on GitHub since the run began, and in the engine's mirror: `files`; answers the newest commit. */
export async function mergedSince(run: RunClone, files: [string, string][]): Promise<string> {
  const newest = await commitFiles(run.machine, files);
  gitIn(run.machine, "push", "-q", "origin", "HEAD:main");
  gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/main:refs/heads/main");
  return newest;
}

export interface RunClone {
  dir: string;
  /** A checkout of the repo that isn't the engine's: the machine a cloud run works on. */
  machine: string;
  /** The bare repo that stands in for GitHub. */
  origin: string;
  attempt: Attempt;
  clone: Clone;
  /** GitHub's branches and other refs. */
  refs(): string[];
  close(): Promise<void>;
}

export async function runClone(repo: string, branch: string): Promise<RunClone> {
  const world = await runWorld();
  const { dir } = world;
  const [worktree, log] = [join(dir, "work", "run"), join(dir, "runs", "issue-7-1.log")];
  const ours = { repo, number: 7, attempt: 1, branch, session: randomUUID() };
  const attempt = { ...ours, worktree, log } as Attempt;
  const places = { mirrorsDir: join(dir, "mirrors"), workDir: join(dir, "work") };
  const clone = await isolatedClone(
    { ...places, remote: () => world.origin },
    attempt,
    process.env,
  );
  return {
    ...{ dir, machine: world.checkout, origin: world.origin, attempt, clone },
    refs: () => gitIn(world.origin, "for-each-ref", "--format=%(refname)").split("\n"),
    close: async () => {
      for (const path of [dir, claudeTemp(attempt.session)]) {
        await rm(path, { recursive: true, force: true });
      }
    },
  };
}
