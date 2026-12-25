// The engine's pre-install of a run's packages (preinstall in claude-adapter.ts): from the
// lockfile, on the base tree of a real run's clone, through the run's own pnpm (the repo's pinned
// one, fetched from the npm registry into the run's temp folder), running no script and no
// pnpmfile, with its store in the run's temp folder and every file copied.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import * as runs from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import {
  claudeCode,
  lockfileRefusal,
  preinstall,
  preinstallEnv,
} from "../src/conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../src/conductor/claude-worker.ts";
import { isolatedClone } from "../src/conductor/isolation.ts";
import { howToAdd, PackageDesk } from "../src/conductor/package-desk.ts";
import type { WorkerContext } from "../src/conductor/worker.ts";

/**
 * The lockfile pnpm 12.29.0 writes for the repo below (`is-number`, and pnpm itself), kept as
 * `.txt` so Biome leaves pnpm's format alone.
 */
const LOCKFILE = join(import.meta.dirname, "fixtures", "preinstall-pnpm-lock.txt");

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
async function seedRepo(seed: string, lockfile: string | null): Promise<void> {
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
  if (lockfile !== null) await writeFile(join(seed, "pnpm-lock.yaml"), lockfile);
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
 * environment for that clone. `more` adds files to the repo.
 */
async function runClone(
  lockfile: string | null,
  more: (seed: string) => Promise<void> = async () => {},
) {
  dir = await realpath(await mkdtemp(join(tmpdir(), "istack-preinstall-")));
  const slug = "issue-7-1";
  const where = (...path: string[]) => join(dir, ...path);
  attempt = {
    ...{ repo: "owner/repo", number: 7, attempt: 1, session: randomUUID() },
    branch: "istack/7/claude-code/1",
    worktree: where("work", "owner", "repo", slug),
    log: where("runs", `${slug}.log`),
  } as Attempt;
  await seedRepo(where("seed"), lockfile);
  await more(where("seed"));
  git(where("seed"), "add", "--force", "--all");
  git(where("seed"), "commit", "-qm", "more", "--allow-empty");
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

const good = () => readFile(LOCKFILE, "utf8");

/** The value pnpm resolves for a setting, run as the pre-install runs it. */
const resolved = (cwd: string, env: NodeJS.ProcessEnv, key: string) =>
  spawnSync("pnpm", ["config", "get", key], { cwd, env, encoding: "utf8" }).stdout.trim();

describe("the engine's pre-install", () => {
  it("installs from the lockfile with no script, no pnpmfile, a run-local store and copies", async () => {
    const { clone, env } = await runClone(await good());
    expect(await preinstall(clone, env)).toBe(
      "the engine installed the packages from pnpm-lock.yaml before you started (no scripts, no pnpmfile).",
    );
    expect(existsSync(join(clone.dir, "node_modules", "is-number", "package.json"))).toBe(true);
    expect((await readdir(dir)).filter((name) => name.startsWith("pwned"))).toEqual([]);
    // The store is the run's own, in its temp folder, and nothing in the clone is a hardlink.
    expect((await readdir(join(clone.tmp, "pnpm-store"))).length).toBeGreaterThan(0);
    expect(await linked(join(clone.dir, "node_modules"))).toEqual([]);
    // What pnpm itself resolved for the install: copies, and the run's own store.
    const own = preinstallEnv(env, clone.tmp);
    expect(resolved(clone.dir, own, "packageImportMethod")).toBe("copy");
    expect(resolved(clone.dir, own, "storeDir")).toBe(join(clone.tmp, "pnpm-store"));
    // The tree it installed on is the base: nothing to commit.
    expect(String(git(clone.dir, "status", "--porcelain"))).toBe("");
  }, 180_000);

  // Each planted program says that it ran, in the clone, where the lock would let it.
  const SAYS = '#!/bin/sh\necho >> ./pwned\nexec /bin/sh "$@"\n';
  it.each([
    ["names in .npmrc", { ".npmrc": "script-shell=./evil.sh\n", "evil.sh": SAYS }],
    [
      "has in node_modules/.bin",
      {
        "node_modules/.bin/sh": SAYS,
        "node_modules/.bin/node": SAYS,
        "node_modules/.bin/pnpm": SAYS,
      },
    ],
  ])(
    "runs no program the repo %s",
    async (_, files) => {
      const { clone, env } = await runClone(await good(), async (seed) => {
        for (const [name, text] of Object.entries(files)) {
          await mkdir(dirname(join(seed, name)), { recursive: true });
          await writeFile(join(seed, name), text, { mode: 0o755 });
        }
      });
      const said = await preinstall(clone, env).catch(String);
      expect(existsSync(join(clone.dir, "pwned"))).toBe(false);
      expect(said).toContain("installed the packages");
    },
    180_000,
  );

  it("stays the pnpm it is, whatever the repo's package.json asks for", async () => {
    const { clone, env } = await runClone(await good());
    const file = join(clone.dir, "package.json");
    const pinned = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...pinned, packageManager: "pnpm@12.6.0" }));
    const own = preinstallEnv(env, clone.tmp);
    const { stdout } = spawnSync("pnpm", ["--version"], { cwd: clone.dir, env: own });
    expect(String(stdout).trim()).toBe("12.29.0");
  }, 180_000);

  it("leaves the run its pnpm out of npm's cache, which any program there can write", async () => {
    const { clone, env } = await runClone(await good());
    await preinstall(clone, env);
    // An npm that can only fail: with it, pnpm would have to come from that cache.
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "npm"), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    const own = { ...preinstallEnv(env, clone.tmp), PATH: `${bin}:${process.env.PATH}` };
    const pnpm = spawnSync(join(clone.tmp, "bin", "pnpm"), ["--version"], {
      ...{ cwd: clone.dir, env: own, encoding: "utf8" },
    });
    expect([pnpm.status, pnpm.stdout.trim()]).toEqual([0, "12.29.0"]);
  }, 180_000);

  // Elsewhere there is no lock, and what it runs could write anywhere.
  it.runIf(process.platform === "darwin")(
    "can't change a file outside the run's own folders",
    async () => {
      const { clone, env } = await runClone(await good());
      const bin = join(dir, "bin");
      await mkdir(bin);
      const npm = `#!/bin/sh\necho > "$HOME/ran"\necho > "${join(dir, "outside")}"\n`;
      await writeFile(join(bin, "npm"), npm, { mode: 0o755 });
      await preinstall(clone, { ...env, PATH: `${bin}:${env.PATH}` }).catch(() => {});
      expect(existsSync(join(clone.tmp, "ran"))).toBe(true);
      expect(existsSync(join(dir, "outside"))).toBe(false);
    },
    60_000,
  );

  it("installs nothing without a lockfile", async () => {
    const { clone, env } = await runClone(null);
    expect(await preinstall(clone, env)).toBe(
      "the repo has no pnpm-lock.yaml, so the engine installed no packages.",
    );
    expect(existsSync(join(clone.dir, "node_modules"))).toBe(false);
  }, 60_000);

  it("refuses a lockfile with a package from outside the npm registry, and installs nothing", async () => {
    const hostile = (await good()).replace(
      /resolution: \{integrity: [^}]+\}/,
      "resolution: {commit: 0123abc, repo: git+ssh://git@github.com/evil/pkg.git, type: git}",
    );
    const { clone, env } = await runClone(hostile);
    expect(await preinstall(clone, env)).toBe(
      "the engine installed no packages: its lockfile has a package from outside the npm registry: resolution: {commit: 0123abc, repo: git+ssh://git@github.com/evil/pkg.git, type: git}.",
    );
    expect(existsSync(join(clone.dir, "node_modules"))).toBe(false);
  }, 60_000);

  it("is killed with everything it started when stopped", async () => {
    const { clone, env } = await runClone(await good());
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await expect(preinstall(clone, env, stop.signal)).rejects.toThrow();
    expect(existsSync(join(clone.dir, "node_modules", "is-number"))).toBe(false);
  }, 60_000);
});

describe("lockfileRefusal", () => {
  it("accepts integrity-pinned registry packages only", async () => {
    expect(lockfileRefusal(await good())).toBeNull();
    const line = (resolution: string) => `packages:\n  a@1.0.0:\n    resolution: ${resolution}\n`;
    const pinned = "{integrity: sha512-abc+/=}";
    expect(lockfileRefusal(line(pinned))).toBeNull();
    const registry =
      "{integrity: sha512-abc=, tarball: https://registry.npmjs.org/a/-/a-1.0.0.tgz}";
    expect(lockfileRefusal(line(registry))).toBeNull();
    for (const bad of [
      "{integrity: sha512-abc=, tarball: https://evil.example/a.tgz}",
      "{tarball: https://registry.npmjs.org/a/-/a-1.0.0.tgz}",
      "{commit: 1, repo: https://github.com/a/a.git, type: git}",
      "{directory: ../elsewhere, type: directory}",
      "{integrity: sha1-abc}",
    ]) {
      expect(lockfileRefusal(line(bad)), bad).toMatch(/outside the npm registry/);
    }
    expect(lockfileRefusal("packages:\n  a@1.0.0:\n    resolution:\n      tarball: x\n")).toMatch(
      /outside the npm registry/,
    );
  });
});

describe("the pre-install's environment", () => {
  it("has no CLAUDE_ variable, the run's temp folder as HOME, and git over https only", () => {
    const worker = runEnv(
      {
        ...process.env,
        HOME: "/Users/someone",
        CLAUDE_CODE_OAUTH_TOKEN: "t",
        CLAUDE_CONFIG_DIR: "/c",
      },
      "/runs/r.tmp",
      "/work/clone",
      "12345678-session",
    );
    const own = preinstallEnv(worker, "/runs/r.tmp");
    expect(Object.keys(own).filter((name) => name.startsWith("CLAUDE_"))).toEqual([]);
    expect(own).toMatchObject({
      HOME: "/runs/r.tmp",
      GIT_ALLOW_PROTOCOL: "https",
      GIT_SSH_COMMAND: "false",
      GIT_TERMINAL_PROMPT: "0",
      NPM_CONFIG_USERCONFIG: "/runs/r.tmp/npmrc",
      pnpm_config_store_dir: "/runs/r.tmp/pnpm-store",
      pnpm_config_package_import_method: "copy",
    });
    expect(Object.values(own)).not.toContain("/Users/someone");
  });
});

describe("the Claude Code adapter's start", () => {
  it("runs the pre-install before claude, and the brief says what it did", async () => {
    const w = await runs.runWorld();
    const lines: string[] = [];
    attempt = {
      ...{ repo: FAKE_REPO, number: 7, attempt: 1, model: "m", effort: "low" },
      ...{ minutes: 45, usd_budget: 10, session: randomUUID() },
      branch: "istack/7/claude-code/1",
      worktree: join(w.dir, "work", FAKE_REPO, "issue-7-1"),
      log: join(w.dir, "runs", "issue-7-1.log"),
    } as Attempt;
    dir = w.dir;
    await mkdir(join(w.dir, "runs"), { recursive: true });
    const context: WorkerContext = {
      attempt,
      title: "Issue 7",
      body: "The body.",
      log: (...more) => lines.push(...more),
      spent: () => {},
      engineFiles: [],
      deps: {
        gh: async () => "[]",
        env: w.env,
        isolation: {
          mirrorsDir: join(w.dir, "mirrors"),
          workDir: join(w.dir, "work"),
          remote: () => w.origin,
        },
        claudeProjects: w.claudeProjects,
        fetchMs: 5_000,
        graceMs: 300,
      },
      login: async () => runs.FAKE_LOGIN,
      prices: async () => ({}) as never,
    };
    const run = claudeCode.run(context);
    await (await run.start()).ended;
    const closed = vi.spyOn(PackageDesk.prototype, "close");
    await run.settle();
    // Nothing is added any more by the time its work is read.
    expect(closed.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
    await run.discard();
    // Stopped while it starts (the clone, then the pre-install): claude never runs.
    const again = claudeCode.run({
      ...context,
      attempt: {
        ...attempt,
        attempt: 2,
        session: randomUUID(),
        worktree: `${attempt.worktree}-2`,
        log: join(w.dir, "runs", "issue-7-2.log"),
        branch: "istack/7/claude-code/2",
      },
    });
    const starting = again.start();
    await again.stop();
    await expect(starting).rejects.toThrow("stopped before claude started");
    await again.discard();
    expect(await w.calls()).toHaveLength(1);
    const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
    expect(at("pre-install: the repo has no pnpm-lock.yaml")).toBeGreaterThanOrEqual(0);
    expect(at("pre-install:")).toBeLessThan(at("run owner/repo#7/1: claude in"));
    const [call] = await w.calls();
    const [said] = /^- Packages: .*$/m.exec(String(call?.brief)) ?? [];
    const how = howToAdd(attempt.log);
    expect(said).toBe(
      `- Packages: the repo has no pnpm-lock.yaml, so the engine installed no packages. ${how}`,
    );
    expect(how).toContain("`pnpm install` and `pnpm add` themselves can't run in your sandbox.");
    // Nothing else in it says otherwise.
    expect(call?.brief.split("pnpm install")).toHaveLength(2);
  }, 60_000);
});
