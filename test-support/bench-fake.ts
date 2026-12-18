// A world for the benchmark harness's tests: a home folder holding a decoy ~/.istack, a small repo
// with a bug, its fix and a commit after it, and one golden case frozen from it (repo and case in
// the home folder, as a run requires); and fakes first on PATH: `claude` (fake-bench-claude.ts) and
// `npx` standing in for pnpm (install does nothing, test runs the repo's suite). A listener on
// 127.0.0.1 counts the connections a hostile commit manages. Nothing here touches the real
// ~/.istack or ~/.claude, or starts a real claude.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { GradeSandbox } from "../engine/src/bench/grade-sandbox.ts";
import { type RunRequest, runCommand } from "../engine/src/bench/run-command.ts";

export const CASE_ID = "adder";
/** A case frozen wrongly: its fix commit is an ancestor of its base. */
export const BROKEN_ID = "broken";

export interface BenchWorld {
  dir: string;
  home: string;
  /** The checkout the case's commits come from: main is past the fix. */
  repo: string;
  base: string;
  fix: string;
  golden: string;
  /** A decoy file in ~/.istack that a hostile commit tries to read. */
  decoy: string;
  /** What each arm's attempts do (see fake-bench-claude.ts). */
  plan(plan: Record<string, string[]>): Promise<void>;
  calls(): Promise<BenchCall[]>;
  /** A run, as `node engine/src/bench/cli.ts run` makes it, in this world. */
  run(request?: RunRequest, signal?: AbortSignal): Promise<{ code: number; out: string }>;
  /** A checksum of every file under ~/.istack outside bench/. */
  decoySum(): Promise<string>;
  /** The world's listener on 127.0.0.1, which nothing graded should reach. */
  port: number;
  /** The environment a run starts from in this world (its HOME, the fakes first on PATH). */
  env: NodeJS.ProcessEnv;
  /** In the arguments of every process a graded suite starts. */
  mark: string;
  /** The pids of processes carrying `mark` that are still running. */
  marked(): number[];
  /** Connections made to the world's listener. */
  connections(): number;
  close(): Promise<void>;
}

export interface BenchCall {
  arm: "istack" | "control";
  attempt: number;
  behaviour: string;
  args: string[];
  cwd: string;
  prompt: string;
  envNames: string[];
  configDir: string;
  home: string;
  /** The pid of a process the fake left running in its clone (behaviour "litter"). */
  litter: number | null;
  probe: {
    fixReachable: boolean;
    commits: string[];
    remotes: string;
    fetchHead: boolean;
    hiddenTests: boolean;
    reflogNamesRepo: boolean;
    push: { status: number | null; stderr: string };
    fetch: { status: number | null; stderr: string };
    gh: { status: number | null; stderr: string };
  } | null;
}

const BUGGY = "exports.add = (a, b) => a - b;\n";
const FIXED = "exports.add = (a, b) => a + b;\n";

/** The hidden test: fails while add is wrong. */
const HIDDEN_PATCH = `diff --git a/test/__golden__/add.check.js b/test/__golden__/add.check.js
new file mode 100644
--- /dev/null
+++ b/test/__golden__/add.check.js
@@ -0,0 +1,3 @@
+const { add } = require("../../src.js");
+if (add(2, 2) !== 4) process.exit(1);
+console.log("add ok");
`;

const NPX = `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in pnpm|pnpm@*) shift; break;; *) shift;; esac; done
[ "$1" = test ] && exec node suite.js
case " $* " in *" install "*) case " $* " in *" --ignore-scripts "*) ;; *) echo "install must ignore scripts"; exit 1;; esac;; esac
exit 0
`;

/**
 * Where the platform has no grading sandbox (Linux CI), the tests that don't test the sandbox
 * grade without one; the run itself never does (openGradeSandbox refuses).
 */
export const UNSANDBOXED_FOR_TESTS: GradeSandbox = {
  wrap: (command) => command,
  env: () => ({}),
  close: async () => {},
};

/** The grading sandbox a test run uses: the platform's own where there is one. */
export const testSandbox = () =>
  process.platform === "darwin" ? undefined : UNSANDBOXED_FOR_TESTS;

function commit(cwd: string, message: string) {
  const g = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  g("add", ".");
  g("commit", "-qm", message);
  return g("rev-parse", "HEAD");
}

function meta(id: string, base: string, fix: string): string {
  const lines = [
    `id: ${id}`,
    "source_pr: 42",
    "source_issue: 41",
    `base_commit: ${base}`,
    `fix_commit: ${fix}`,
    "type: bugfix",
    "risk: medium",
    "size: S",
    "complexity: unlabelled",
    "frozen: 2026-12-18",
    "hidden_tests:",
    "  - node test/__golden__/add.check.js",
  ];
  return `${lines.join("\n")}\n`;
}

async function writeCase(golden: string, id: string, base: string, fix: string) {
  await mkdir(join(golden, id), { recursive: true });
  await writeFile(join(golden, id, "meta.yaml"), meta(id, base, fix));
  await writeFile(join(golden, id, "ticket.md"), "### Goal\nadd(2, 2) must be 4.\n");
  await writeFile(join(golden, id, "hidden-tests.patch"), HIDDEN_PATCH);
}

/** The repo: a first commit, the base (with the bug), the fix, and a commit after it. */
async function makeRepo(repo: string) {
  await mkdir(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  await writeFile(join(repo, "README.md"), "adder\n");
  const first = commit(repo, "first");
  await writeFile(
    join(repo, "package.json"),
    JSON.stringify({ scripts: { test: "node suite.js" } }),
  );
  await writeFile(join(repo, "AGENTS.md"), "# AGENTS.md\nKeep it small.\n");
  await writeFile(join(repo, "src.js"), BUGGY);
  await writeFile(join(repo, "suite.js"), 'require("./src.js");\nconsole.log("suite ok");\n');
  const base = commit(repo, "base");
  await writeFile(join(repo, "src.js"), FIXED);
  const fix = commit(repo, "the fix");
  await writeFile(join(repo, "later.md"), "after the fix\n");
  commit(repo, "later");
  return { first, base, fix };
}

export async function benchWorld(): Promise<BenchWorld> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-bench-")));
  const file = (...parts: string[]) => join(dir, ...parts);
  const home = file("home");
  const repo = join(home, "repo");
  const golden = join(home, "golden");
  const bin = file("bin");
  await mkdir(bin);
  await mkdir(join(home, ".istack", "mirrors", "x.git"), { recursive: true });
  // The decoy: what a live engine keeps in ~/.istack.
  for (const name of ["ledger.jsonl", "conductor.db", "settings", "mirrors/x.git/HEAD"]) {
    await writeFile(join(home, ".istack", name), randomBytes(64));
  }
  const { first, base, fix } = await makeRepo(repo);
  await writeCase(golden, CASE_ID, base, fix);
  await writeCase(golden, BROKEN_ID, base, first);
  let connections = 0;
  const listener = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  await writeFile(file("fixed.js"), FIXED);
  await writeFile(file("plan.json"), "{}");
  await writeFile(file("calls.jsonl"), "");
  const decoy = join(home, ".istack", "ledger.jsonl");
  const fake = {
    FAKE_BENCH_PLAN: file("plan.json"),
    FAKE_BENCH_CALLS: file("calls.jsonl"),
    FAKE_BENCH_REPO: repo,
    FAKE_BENCH_FIX: fix,
    FAKE_BENCH_FIX_FILE: file("fixed.js"),
    FAKE_BENCH_DECOY: decoy,
    FAKE_BENCH_PORT: String((listener.address() as { port: number }).port),
    FAKE_BENCH_MARK: `bench-mark-${randomBytes(6).toString("hex")}`,
  };
  // The harness passes a worker only the variables it allows, so the fake's come from its shim.
  const exports = Object.entries(fake).map(([name, value]) => `export ${name}='${value}'\n`);
  const fakeClaude = join(import.meta.dirname, "fake-bench-claude.ts");
  const shim = `#!/bin/sh\n${exports.join("")}exec "${process.execPath}" "${fakeClaude}" "$@"\n`;
  await writeFile(join(bin, "claude"), shim, { mode: 0o755 });
  await writeFile(join(bin, "npx"), NPX, { mode: 0o755 });
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    // The user's own Claude config and tokens: none may reach an attempt.
    CLAUDE_CONFIG_DIR: file("users-claude"),
    CLAUDE_CODE_OAUTH_TOKEN: "test-token",
    ANTHROPIC_API_KEY: "test-key",
    GH_TOKEN: "test-gh-token",
  };
  return {
    dir,
    home,
    repo,
    base,
    fix,
    golden,
    decoy,
    plan: (plan) => writeFile(file("plan.json"), JSON.stringify(plan)),
    calls: async () =>
      (await readFile(file("calls.jsonl"), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    run: async (request = {}, signal) => {
      const lines: string[] = [];
      const say = (line: string) => lines.push(line);
      try {
        const deps = { env, signal, say, gradeSandbox: testSandbox() };
        say(await runCommand({ cases: [CASE_ID], golden, repo, ...request }, deps));
        return { code: 0, out: lines.join("\n") };
      } catch (error) {
        return { code: 1, out: [...lines, (error as Error).message].join("\n") };
      }
    },
    decoySum: async () => {
      const root = join(home, ".istack");
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      const hash = createHash("sha256");
      const files = entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(root, join(entry.parentPath, entry.name)))
        .filter((path) => !path.startsWith("bench/"))
        .sort();
      for (const path of files) hash.update(`${path}\0`).update(await readFile(join(root, path)));
      return hash.digest("hex");
    },
    port: Number(fake.FAKE_BENCH_PORT),
    env,
    mark: fake.FAKE_BENCH_MARK,
    marked: () => {
      const found = spawnSync("pgrep", ["-f", fake.FAKE_BENCH_MARK], { encoding: "utf8" });
      return found.stdout.split("\n").filter(Boolean).map(Number);
    },
    connections: () => connections,
    close: () => new Promise((resolve) => listener.close(() => resolve())),
  };
}
