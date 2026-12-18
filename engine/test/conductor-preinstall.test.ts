// The engine's pre-install of a run's packages (preinstall in claude-adapter.ts): from the
// lockfile, on the base tree of a real run's clone, through the run's own pnpm (the repo's pinned
// one, fetched from the npm registry into the run's temp folder), running no script and no
// pnpmfile, with its store in the run's temp folder and every file copied.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Attempt } from "../src/api.ts";
import { preinstall } from "../src/conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../src/conductor/claude-worker.ts";
import { isolatedClone } from "../src/conductor/isolation.ts";

/** The lockfile pnpm 12.29.0 writes for the repo below: `is-number`, and pnpm itself. */
const LOCKFILE = join(import.meta.dirname, "fixtures", "preinstall-lock.yaml");

let dir: string;
let attempt: Attempt;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd,
  });

/** Writes a marker file named `name` in `dir`, as a one-line node program. */
const marker = (name: string) =>
  `node -e "require('fs').writeFileSync('${join(dir, "pwned")}-${name}', '')"`;

/** A repo whose every script and pnpmfile would leave a `pwned-*` marker if run. */
async function seedRepo(seed: string, withLockfile: boolean): Promise<void> {
  await mkdir(seed);
  const scripts = Object.fromEntries(
    ["preinstall", "install", "postinstall", "prepare"].map((name) => [name, marker(name)]),
  );
  const manifest = {
    name: "probe",
    private: true,
    packageManager: "pnpm@12.29.0",
    scripts,
    dependencies: { "is-number": "7.0.0" },
  };
  await writeFile(join(seed, "package.json"), JSON.stringify(manifest, null, 2));
  const pnpmfile = `require("fs").writeFileSync(${JSON.stringify(`${join(dir, "pwned")}-pnpmfile`)}, "");\nmodule.exports = { hooks: {} };\n`;
  await writeFile(join(seed, ".pnpmfile.cjs"), pnpmfile);
  await writeFile(join(seed, ".gitignore"), "node_modules\n");
  if (withLockfile) await copyFile(LOCKFILE, join(seed, "pnpm-lock.yaml"));
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "."],
    ["commit", "-qm", "seed"],
  ]) {
    git(seed, ...args);
  }
}

/**
 * The seeded repo (seedRepo) as a bare origin, then a real run's clone of it, and the worker's
 * environment for that clone.
 */
async function runClone(withLockfile: boolean) {
  dir = await realpath(await mkdtemp(join(tmpdir(), "istack-preinstall-")));
  const slug = "issue-7-1";
  const where = (...path: string[]) => join(dir, ...path);
  attempt = {
    ...{ repo: "owner/repo", number: 7, attempt: 1, session: randomUUID() },
    branch: "istack/7/claude-code/1",
    worktree: where("work", "owner", "repo", slug),
    log: where("runs", `${slug}.log`),
  } as Attempt;
  await seedRepo(where("seed"), withLockfile);
  execFileSync("git", ["clone", "-q", "--bare", where("seed"), where("origin.git")]);
  const places = { remote: () => where("origin.git"), workDir: where("work") };
  const clone = await isolatedClone(
    { ...places, mirrorsDir: where("mirrors") },
    attempt,
    process.env,
  );
  return { clone, env: runEnv(process.env, clone.tmp, clone.dir, attempt.session) };
}

afterEach(async () => {
  for (const path of [dir, claudeTemp(attempt.session)]) {
    await rm(path, { recursive: true, force: true });
  }
});

/** Every regular file under `root` with more than one link. */
async function linked(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of await readdir(root, { recursive: true })) {
    const info = await stat(join(root, name)).catch(() => null);
    if (info?.isFile() && info.nlink > 1) found.push(name);
  }
  return found;
}

describe("the engine's pre-install", () => {
  it("installs from the lockfile with no script, no pnpmfile, a run-local store and copies", async () => {
    const { clone, env } = await runClone(true);
    expect(await preinstall(clone.dir, env)).toBe(
      "the engine installed the packages from pnpm-lock.yaml before you started (no scripts, no pnpmfile).",
    );
    expect(existsSync(join(clone.dir, "node_modules", "is-number", "package.json"))).toBe(true);
    expect((await readdir(dir)).filter((name) => name.startsWith("pwned"))).toEqual([]);
    // The store is the run's own, in its temp folder, and nothing in the clone is a hardlink.
    expect((await readdir(join(clone.tmp, "pnpm-store"))).length).toBeGreaterThan(0);
    expect(await linked(join(clone.dir, "node_modules"))).toEqual([]);
    // The tree it installed on is the base: nothing to commit.
    expect(String(git(clone.dir, "status", "--porcelain"))).toBe("");
  }, 180_000);

  it("installs nothing without a lockfile", async () => {
    const { clone, env } = await runClone(false);
    expect(await preinstall(clone.dir, env)).toBe(
      "the repo has no pnpm-lock.yaml, so the engine installed no packages.",
    );
    expect(existsSync(join(clone.dir, "node_modules"))).toBe(false);
  }, 60_000);
});
