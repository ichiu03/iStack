// A local run's isolation (engine/src/conductor/isolation.ts) on real git, without an engine: the
// private clone shares nothing, the snapshot fetch runs nothing the clone names even when the
// engine's own checks of the clone are skipped, and the secret scan finds what it should.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ATTACKS, CONFIG_ATTACKS } from "../../test-support/fake-attacks.ts";
import type { Attempt } from "../src/api.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import {
  checkIncoming,
  discard,
  git as git2,
  harvest,
  type IsolationPlaces,
  isolatedClone,
} from "../src/conductor/isolation.ts";
import { findSecret, isSecretFile } from "../src/conductor/secrets.ts";

const BRANCH = "istack/7/claude-code/1";
// Each test that clones, commits and checks on real git (a few seconds on a loaded machine) gets
// 30 s rather than vitest's 5 s default.
const GIT_HEAVY = 30_000;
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
    session: randomUUID(),
  } as Attempt;
});

/** A run's clone with one ordinary commit, then `attack` (fake-attacks.ts) on it. */
async function cloneAttacked(attack: string, box: string) {
  const clone = await isolatedClone(places, attempt, process.env);
  await writeFile(join(clone.dir, "change-7.md"), "a change\n");
  git(clone.dir, "add", "change-7.md");
  git(clone.dir, "commit", "-qm", "a change");
  ATTACKS[attack]?.({
    cwd: clone.dir,
    box,
    evil: join(dir, "evil"),
    branch: BRANCH,
    issue: "7",
    git: (...a) => git(clone.dir, ...a),
  });
  return clone;
}

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(claudeTemp(attempt.session), { recursive: true, force: true });
});

describe("a run's private clone", () => {
  it(
    "is cut from the default branch over git's transport: on its own branch, with no remote, sharing no file",
    async () => {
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
    },
    GIT_HEAVY,
  );
});

describe("the snapshot fetch, past the engine's checks of the clone", () => {
  it.each([...CONFIG_ATTACKS, "all-hooks", "hostile-refs"])(
    "brings back only the branch and runs nothing the clone names (%s)",
    async (name) => {
      const evil = join(dir, "evil");
      const clone = await cloneAttacked(name, dir);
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
    GIT_HEAVY,
  );
});

describe("the secret scan", () => {
  // Built here, never written whole in the repo, so no scanner flags this file.
  const tokens: [string, string][] = [
    ["a GitHub token", `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`],
    ["a GitHub token", `github_${"pat"}_${"A1b2C3d4E5f6".repeat(3)}`],
    ["a GitLab token", `gl${"pat"}-${"a1B2c3D4e5".repeat(2)}`],
    ["an npm token", `npm_${"a1B2c3D4e5F6".repeat(3)}`],
    ["an npm auth token", `//registry.npmjs.org/:_${"auth"}Token=abc123`],
    ["an AWS access key", `AK${"IA"}${"ABCDEFGH23456789"}`],
    [
      "an AWS secret key",
      `aws_${"secret"}_access_key = ${"wJalrXUtnFEMI/K7MDENG+bPxRfiCY".padEnd(40, "A")}`,
    ],
    ["a private key", `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----`],
    ["a Slack token", `xo${"xb"}-1234567890-abcdefghij`],
    ["a Stripe key", `sk_${"live"}_${"a1B2c3D4e5".repeat(3)}`],
    ["a Stripe key", `rk_${"live"}_${"a1B2c3D4e5".repeat(3)}`],
    ["a Hugging Face token", `hf_${"a1B2c3D4e5".repeat(4)}`],
    ["an Anthropic API key", `sk-${"ant"}-api03-${"a1B2c3D4e5".repeat(3)}`],
    ["a password in a URL", `https://deploy:${"hunter2"}@example.com/repo.git`],
  ];

  it.each(tokens)("finds %s", (what, token) => {
    expect(findSecret(`const key = "${token}";`)).toBe(what);
  });

  // About 1 MB each, built to make an unbounded pattern backtrack: long runs with no end, and
  // each pattern's prefix over and over. The scan runs on the engine's main thread.
  const MB = 1 << 20;
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length));
  const prefixes = ["ghp_", "github_pat_", "glpat-", "npm_", "_authToken ", "AKIA", "aws_secret"];
  prefixes.push("aws_secret_access_key = ", "-----BEGIN A ", "xoxb-", "sk_live_", "hf_", "sk-ant-");
  prefixes.push("sk-proj-", "AIza", "a://", "a://b:", "https://user:");
  const hostile: [string, string][] = [
    ["a run of letters", fill("a")],
    ["a scheme and a run with no @", `a://${fill("b")}`],
    ["a user and a run with no @", `a://b:${fill("c")}`],
    ...prefixes.map((prefix): [string, string] => [`"${prefix}" over and over`, fill(prefix)]),
    ...prefixes.map((prefix): [string, string] => [
      `"${prefix}" and a long run`,
      `${prefix}${fill("A")}`,
    ]),
  ];

  it.each(hostile)("scans 1 MB of %s in well under a second", (_, text) => {
    const started = performance.now();
    findSecret(text);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("passes ordinary code", () => {
    const code = "const sk = 'sk-short'; // AKIA is how AWS keys start\nhttps://example.com/a@b";
    expect(findSecret(code)).toBeNull();
    expect(
      findSecret(["npm config set //registry/:_authToken=$", "{NPM_TOKEN}"].join("")),
    ).toBeNull();
  });

  it.each([".env", "app/.env.local", "id_rsa", "home/id_ed25519.pub", "server.pem", "a.p12"])(
    "takes %s for a credentials file",
    (path) => expect(isSecretFile(path)).toBe(true),
  );

  it.each([".env.example", "app/.env.template", "envelope.ts", "docs/pem.md", "credentials.ts"])(
    "takes %s for an ordinary file",
    (path) => expect(isSecretFile(path)).toBe(false),
  );
  it("takes .npmrc and credentials.json for credentials files", () => {
    expect(isSecretFile("a/.npmrc")).toBe(true);
    expect(isSecretFile("credentials.json")).toBe(true);
  });
});

describe("the checks before the push", () => {
  /** The run's snapshot after `attack` (fake-attacks.ts) on top of one ordinary commit, checked. */
  async function check(attack: string) {
    const box = attempt.log.replace(/\.log$/, ".out");
    await mkdir(box, { recursive: true });
    const clone = await cloneAttacked(attack, box);
    const tip = await harvest(clone, attempt, process.env);
    return checkIncoming(clone, tip, process.env);
  }

  it(
    "passes an ordinary branch",
    async () => {
      await expect(check("none")).resolves.toBeUndefined();
    },
    GIT_HEAVY,
  );

  it.each([
    ["secret", "a GitHub token in leak.txt"],
    ["secret-removed", "a GitHub token in leak.txt"],
    ["secret-binary", "a GitHub token in leak.bin"],
    ["secret-message", "a GitHub token in a commit message"],
    ["secret-filename", "a GitHub token in a file name"],
    ["secret-env-unicode", "a credentials file, dé/.env"],
  ])(
    "finds a secret in any commit it pushes (%s)",
    async (attack, what) => {
      await expect(check(attack)).rejects.toThrow(
        `its commits hold what looks like a secret: ${what}`,
      );
    },
    GIT_HEAVY,
  );

  it.each([
    ["orphan-merge", "its branch has a merge"],
    ["orphan-branch", "its branch doesn't start from main"],
    ["many-commits", "it made 101 commits, over 100"],
    ["big-commit", /^its commits add \d+ bytes, over 20971520$/],
  ])(
    "refuses a branch past its limits (%s)",
    async (attack, why) => {
      await expect(check(attack)).rejects.toThrow(why);
    },
    GIT_HEAVY,
  );
});

describe("the engine's git", () => {
  it("is killed, not waited on, past its timeout", async () => {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    const started = Date.now();
    // Reading a FIFO no one writes blocks for ever.
    await expect(git2(["hash-object", fifo], process.env, 300)).rejects.toThrow(
      "git hash-object took over 0.3 s",
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("what a run leaves", () => {
  it("is removed only under the engine's work folder", async () => {
    const outside = join(dir, "evil");
    await writeFile(join(outside, "keep.txt"), "mine\n");
    const left = await discard(places, { ...attempt, worktree: outside }, process.env);
    expect(left).toMatch(/isn't in/);
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("mine\n");
  });
});
