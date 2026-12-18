// A world for the benchmark harness's tests: a small repo with a bug, its fix and a commit after
// it; one golden case frozen from it; a home folder holding a decoy ~/.istack; and fakes first on
// PATH: `claude` (fake-bench-claude.ts) and `npx` standing in for pnpm (install does nothing, test
// runs the repo's suite). Nothing here touches the real ~/.istack or ~/.claude, or starts a real
// claude.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

export const CASE_ID = "adder";

export interface BenchWorld {
  dir: string;
  home: string;
  /** The checkout the case's commits come from: main is past the fix. */
  repo: string;
  base: string;
  fix: string;
  golden: string;
  /** What each arm's attempts do (see fake-bench-claude.ts). */
  plan(plan: Record<string, string[]>): Promise<void>;
  calls(): Promise<BenchCall[]>;
  /** `node engine/src/bench/cli.ts run …` as the user would, in this world. */
  run(...args: string[]): Promise<{ code: number | null; out: string }>;
  /** A checksum of every file under ~/.istack outside bench/. */
  decoySum(): Promise<string>;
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
exit 0
`;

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

export async function benchWorld(): Promise<BenchWorld> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-bench-")));
  const file = (...parts: string[]) => join(dir, ...parts);
  const home = file("home");
  const repo = file("repo");
  const bin = file("bin");
  for (const one of [
    repo,
    bin,
    file("home", ".istack", "mirrors", "x.git"),
    file("golden", CASE_ID),
  ]) {
    await mkdir(one, { recursive: true });
  }
  // The decoy: what a live engine keeps in ~/.istack.
  for (const name of ["ledger.jsonl", "conductor.db", "settings", "mirrors/x.git/HEAD"]) {
    await writeFile(join(home, ".istack", name), randomBytes(64));
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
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
  const golden = file("golden");
  const meta = [
    `id: ${CASE_ID}`,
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
  await writeFile(join(golden, CASE_ID, "meta.yaml"), `${meta.join("\n")}\n`);
  await writeFile(join(golden, CASE_ID, "ticket.md"), "### Goal\nadd(2, 2) must be 4.\n");
  await writeFile(join(golden, CASE_ID, "hidden-tests.patch"), HIDDEN_PATCH);
  await writeFile(file("fixed.js"), FIXED);
  await writeFile(file("plan.json"), "{}");
  await writeFile(file("calls.jsonl"), "");
  const fake = {
    FAKE_BENCH_PLAN: file("plan.json"),
    FAKE_BENCH_CALLS: file("calls.jsonl"),
    FAKE_BENCH_REPO: repo,
    FAKE_BENCH_FIX: fix,
    FAKE_BENCH_FIX_FILE: file("fixed.js"),
  };
  // The harness passes a worker only the variables it allows, so the fake's come from its shim.
  const exports = Object.entries(fake).map(([name, value]) => `export ${name}='${value}'\n`);
  const fakeClaude = join(import.meta.dirname, "fake-bench-claude.ts");
  const shim = `#!/bin/sh\n${exports.join("")}exec "${process.execPath}" "${fakeClaude}" "$@"\n`;
  await writeFile(join(bin, "claude"), shim, { mode: 0o755 });
  await writeFile(join(bin, "npx"), NPX, { mode: 0o755 });
  const cli = join(import.meta.dirname, "..", "engine", "src", "bench", "cli.ts");
  return {
    dir,
    home,
    repo,
    base,
    fix,
    golden,
    plan: (plan) => writeFile(file("plan.json"), JSON.stringify(plan)),
    calls: async () =>
      (await readFile(file("calls.jsonl"), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    run: (...args) =>
      new Promise((done) => {
        const child = spawn(
          process.execPath,
          [cli, "run", "--golden", golden, "--repo", repo, ...args],
          {
            env: {
              ...process.env,
              HOME: home,
              PATH: `${bin}:${process.env.PATH}`,
              // The user's own Claude config and tokens: none may reach an attempt.
              CLAUDE_CONFIG_DIR: file("users-claude"),
              CLAUDE_CODE_OAUTH_TOKEN: "test-token",
              ANTHROPIC_API_KEY: "test-key",
              GH_TOKEN: "test-gh-token",
            },
          },
        );
        let out = "";
        child.stdout.on("data", (chunk) => {
          out += chunk;
        });
        child.stderr.on("data", (chunk) => {
          out += chunk;
        });
        child.on("close", (code) => done({ code, out }));
      }),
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
  };
}
