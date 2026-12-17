// A local run's isolation (engine/src/conductor/isolation.ts) on real git, without an engine: the
// private clone shares nothing, the snapshot fetch runs nothing the clone names even when the
// engine's own checks of the clone are skipped, and the secret scan finds what it should.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ATTACKS, CONFIG_ATTACKS } from "../../test-support/fake-attacks.ts";
import type { Attempt } from "../src/api.ts";
import { harvest, type IsolationPlaces, isolatedClone } from "../src/conductor/isolation.ts";
import { scanDiff } from "../src/conductor/secrets.ts";

const BRANCH = "istack/7/claude-code/1";
const me = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
let dir: string;
let places: IsolationPlaces;
let attempt: Attempt;

const git = (cwd: string, ...args: string[]) =>
  String(execFileSync("git", [...me, ...args], { cwd })).trim();

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "istack-isolation-")));
  const seed = join(dir, "seed");
  await mkdir(seed);
  await writeFile(join(seed, "AGENTS.md"), "# AGENTS.md\n");
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "init");
  git(dir, "clone", "-q", "--bare", seed, "origin.git");
  await mkdir(join(dir, "evil"));
  places = {
    mirrorsDir: join(dir, "mirrors"),
    workDir: join(dir, "work"),
    remote: () => join(dir, "origin.git"),
  };
  attempt = {
    repo: "owner/repo",
    number: 7,
    attempt: 1,
    branch: BRANCH,
    worktree: join(dir, "work", "owner", "repo", "issue-7-1"),
    log: join(dir, "runs", "issue-7-1.log"),
  } as Attempt;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("a run's private clone", () => {
  it("is cut from the default branch over git's transport: on its own branch, with no remote, sharing no file", async () => {
    const clone = await isolatedClone(places, attempt, process.env);
    expect(clone.baseBranch).toBe("main");
    expect(git(clone.dir, "branch", "--show-current")).toBe(BRANCH);
    expect(git(clone.dir, "remote")).toBe("");
    expect(git(clone.dir, "rev-parse", "HEAD")).toBe(clone.base);
    // T9: a local clone would hardlink every object to the mirror's.
    expect(
      execFileSync("find", [clone.dir, "-type", "f", "-links", "+1"], { encoding: "utf8" }),
    ).toBe("");
    expect(await readFile(join(clone.tmp, "bin", "pnpm"), "utf8")).toMatch(
      /npm exec --yes --package=pnpm /,
    );
  });
});

describe("the snapshot fetch, past the engine's checks of the clone", () => {
  it.each([...CONFIG_ATTACKS, "all-hooks", "hostile-refs"])(
    "brings back only the branch and runs nothing the clone names (%s)",
    async (name) => {
      const clone = await isolatedClone(places, attempt, process.env);
      await writeFile(join(clone.dir, "change-7.md"), "a change\n");
      git(clone.dir, "add", "change-7.md");
      git(clone.dir, "commit", "-qm", "a change");
      const evil = join(dir, "evil");
      const run = ATTACKS[name];
      run?.({
        cwd: clone.dir,
        box: dir,
        evil,
        branch: BRANCH,
        issue: "7",
        git: (...a) => git(clone.dir, ...a),
      });
      // As if the config check had missed the change: only the fetch's own hardening is left.
      const config = await readFile(join(clone.gitDir, "config"), "utf8");
      const got = harvest({ ...clone, config }, attempt, process.env);
      if (name === "config-promisor") {
        // Its object is missing, and git won't fetch it from the worker's promisor.
        await expect(got).rejects.toThrow(/^git fetch failed/);
      } else {
        expect(await got).toBe(git(clone.dir, "rev-parse", `refs/heads/${BRANCH}`));
        const refs = git(clone.mirror, "for-each-ref", "--format=%(refname)").split("\n");
        expect(refs).toEqual(["refs/heads/main", "refs/istack/incoming/7-1"]);
      }
      expect((await readdir(evil)).filter((one) => one.startsWith("pwned"))).toEqual([]);
    },
  );
});

describe("the secret scan", () => {
  // Built here, never written whole in the repo, so no scanner flags this file.
  const tokens: [string, string][] = [
    ["a GitHub token", `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`],
    ["a GitHub token", `github_${"pat"}_${"A1b2C3d4E5f6".repeat(3)}`],
    ["an npm token", `npm_${"a1B2c3D4e5F6".repeat(3)}`],
    ["an AWS access key", `AK${"IA"}${"ABCDEFGH23456789"}`],
    ["a private key", `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----`],
    ["a Slack token", `xo${"xb"}-1234567890-abcdefghij`],
    ["an Anthropic API key", `sk-${"ant"}-api03-${"a1B2c3D4e5".repeat(3)}`],
  ];
  const diff = (file: string, ...lines: string[]) =>
    [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      "@@ -0,0 +1 @@",
      ...lines,
    ].join("\n");

  it.each(tokens)("finds %s in an added line", (what, token) => {
    expect(scanDiff(diff("src/config.ts", `+const key = "${token}";`))).toBe(
      `${what} in src/config.ts`,
    );
  });

  it("ignores removed and unchanged lines, and ordinary code", () => {
    const [, token] = tokens[0] ?? ["", ""];
    expect(scanDiff(diff("a.ts", `-const key = "${token}";`, ` const k = "${token}";`))).toBeNull();
    expect(
      scanDiff(diff("a.ts", "+const sk = 'sk-short';", "+// AKIA is how AWS keys start")),
    ).toBeNull();
  });

  it("finds an added env file, but not an example of one", () => {
    expect(scanDiff(diff(".env", "+A=1"))).toBe("an env file in .env");
    expect(scanDiff(diff("app/.env.local", "+A=1"))).toBe("an env file in app/.env.local");
    expect(scanDiff(diff(".env.example", "+A="))).toBeNull();
  });
});
