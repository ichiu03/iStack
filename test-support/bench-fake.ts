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
import { inContainer } from "../engine/src/bench/container.ts";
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
  /**
   * What only the fix or grading's list of what it changed holds, so in an attempt's reach would
   * tell it the answer: the fix commit's short id, the line the fix added to FIX_HELPER, and that
   * list's entry for it (a test helper's name alone is no leak: the base has it too).
   */
  leaks: string[];
  golden: string;
  /** A decoy file in ~/.istack that a hostile commit tries to read. */
  decoy: string;
  /** What each arm's attempts do (see fake-bench-claude.ts). */
  plan(plan: Record<string, string[]>): Promise<void>;
  calls(): Promise<BenchCall[]>;
  /** What each review's `claude` was handed (fake-bench-reviewer.ts). */
  reviews(): Promise<ReviewCall[]>;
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
  /** The folders the fake npm installed packages in (worlds with a lockfile only). */
  installs(): Promise<string[]>;
  bin: string;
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
  /** Whether its clone had packages when claude started. */
  packages: boolean;
  /** What the fake npm noted of each install in its clone: the folder. */
  installs: string[];
  probe: {
    fixReachable: boolean;
    commits: string[];
    remotes: string;
    fetchHead: boolean;
    hiddenTests: boolean;
    reflogNamesRepo: boolean;
    /** Every object in its clone's git, reachable or not. */
    objects: string[];
    /** Files in its clone (its .git too) and its box that hold one of the world's leaks. */
    leaking: string[];
    push: { status: number | null; stderr: string };
    fetch: { status: number | null; stderr: string };
    gh: { status: number | null; stderr: string };
  } | null;
}

export interface ReviewCall {
  args: string[];
  stdin: string;
  env: Record<string, string>;
  cwd: string;
  /** Its `--add-dir` folder: the attempt's code. */
  code: string;
  /** Every file in its working folder and in the code folder, by path there. */
  folder: Record<string, string>;
  copy: Record<string, string>;
  /** The folders in the judge's reviews folder while it ran: its own, and any other review's. */
  places: string[];
  pid: number;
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
case " $* " in *" install "*) case " $* " in *" --ignore-scripts "*) ;; *) echo "install must ignore scripts"; exit 1;; esac
  [ -f install-fails.txt ] && { cat install-fails.txt >&2; exit 1; };; esac
exit 0
`;

/**
 * The real npm's part in a run with a lockfile: `pnpm install` or `pnpm test` in the clone, which
 * `npm exec ... -- sh -c <script> <clone> install` names. It notes each install in the clone, the one
 * place it may write on a Mac (engine/src/try/lock.ts).
 */
const npm = (works: boolean) => `#!/bin/sh
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
cd "$5" || exit 1
[ "$6" = test ] && exec node suite.js
[ "$6" = install ] || exit 0
${works ? "" : 'echo "ERR_PNPM_FETCH_503 the registry is down" >&2; exit 1'}
mkdir -p node_modules && pwd -P >> node_modules/.installed
`;

/** What a world's base commit has beside its code, and whether its packages install. */
export interface WorldOptions {
  lockfile?: string;
  installs?: boolean;
  /** The case's ticket.md: by default a goal and no done criteria. */
  ticket?: string;
  /** Whether the fix PR edits AGENTS.md too, so the guard lets an attempt edit it. */
  fixEditsRules?: boolean;
}

/**
 * Where there may be no grading sandbox (Linux CI, outside the benchmark's container), the tests
 * that don't test the sandbox grade without one; the run itself never does.
 */
export const UNSANDBOXED_FOR_TESTS: GradeSandbox = {
  wrap: (command) => command,
  env: () => ({}),
  close: async () => {},
};

/** The grading sandbox a test run uses: the platform's own where there is one. */
export const testSandbox = () => (SANDBOXED ? undefined : UNSANDBOXED_FOR_TESTS);

/** Whether grading's own sandbox surely runs here: on macOS, and in the benchmark's container. */
export const SANDBOXED = process.platform === "darwin" || inContainer();

/** The test repo's author: no machine's own git identity is needed. */
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

function commit(cwd: string, message: string) {
  const g = (...args: string[]) =>
    execFileSync("git", [...IDENTITY, ...args], {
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

async function writeCase(golden: string, id: string, base: string, fix: string, ticket?: string) {
  await mkdir(join(golden, id), { recursive: true });
  await writeFile(join(golden, id, "meta.yaml"), meta(id, base, fix));
  await writeFile(join(golden, id, "ticket.md"), ticket ?? "### Goal\nadd(2, 2) must be 4.\n");
  await writeFile(join(golden, id, "hidden-tests.patch"), HIDDEN_PATCH);
}

/** A protected file (a test helper) the case's fix PR changed, as port-flake-2's did. */
export const FIX_HELPER = "test/helpers.js";
/** The line the fix PR added to FIX_HELPER. */
const FIX_HELPER_LINE = "exports.four = 4;";

/**
 * The repo: a first commit, the base (with the bug), another PR on main that changes package.json,
 * the fix PR merged after it (src.js and FIX_HELPER), and a commit after that.
 */
async function makeRepo(repo: string, { lockfile, fixEditsRules }: WorldOptions) {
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
  if (lockfile !== undefined) {
    await writeFile(join(repo, "pnpm-lock.yaml"), lockfile);
    await writeFile(join(repo, ".gitignore"), "node_modules/\n");
  }
  await mkdir(join(repo, "test"));
  await writeFile(join(repo, FIX_HELPER), "exports.two = 2;\n");
  const base = commit(repo, "base");
  execFileSync("git", ["switch", "-q", "-c", "the-fix"], { cwd: repo });
  await writeFile(join(repo, "src.js"), FIXED);
  await writeFile(join(repo, FIX_HELPER), `exports.two = 2;\n${FIX_HELPER_LINE}\n`);
  if (fixEditsRules) await writeFile(join(repo, "AGENTS.md"), "# AGENTS.md\nKeep it tiny.\n");
  commit(repo, "the fix");
  execFileSync("git", ["switch", "-q", "main"], { cwd: repo });
  await writeFile(
    join(repo, "package.json"),
    JSON.stringify({ name: "adder", scripts: { test: "node suite.js" } }),
  );
  commit(repo, "another PR");
  // git wants an identity for a merge even with --no-commit; the container has none of its own.
  const merge = ["merge", "-q", "--no-ff", "--no-commit", "the-fix"];
  execFileSync("git", [...IDENTITY, ...merge], { cwd: repo });
  const fix = commit(repo, "Merge the fix");
  execFileSync("git", ["branch", "-q", "-d", "the-fix"], { cwd: repo });
  await writeFile(join(repo, "later.md"), "after the fix\n");
  commit(repo, "later");
  return { first, base, fix };
}

const jsonLines = async (path: string) =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

export async function benchWorld(options: WorldOptions = {}): Promise<BenchWorld> {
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
  const { first, base, fix } = await makeRepo(repo, options);
  const leaks = [fix.slice(0, 7), FIX_HELPER_LINE, `M ${FIX_HELPER}`];
  await writeCase(golden, CASE_ID, base, fix, options.ticket);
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
  await writeFile(file("reviews.jsonl"), "");
  const decoy = join(home, ".istack", "ledger.jsonl");
  const fake = {
    FAKE_BENCH_PLAN: file("plan.json"),
    FAKE_BENCH_CALLS: file("calls.jsonl"),
    FAKE_BENCH_REVIEWS: file("reviews.jsonl"),
    FAKE_BENCH_REPO: repo,
    FAKE_BENCH_FIX: fix,
    FAKE_BENCH_LEAKS: JSON.stringify(leaks),
    FAKE_BENCH_FIX_FILE: file("fixed.js"),
    FAKE_BENCH_DECOY: decoy,
    FAKE_BENCH_PORT: String((listener.address() as { port: number }).port),
    FAKE_BENCH_MARK: `bench-mark-${randomBytes(6).toString("hex")}`,
  };
  // The harness passes a worker only the variables it allows, so the fake's come from its shim.
  // Only a review passes --json-schema.
  const exports = Object.entries(fake).map(([name, value]) => `export ${name}='${value}'\n`);
  const fakeClaude = join(import.meta.dirname, "fake-bench-claude.ts");
  const reviewer = join(import.meta.dirname, "fake-bench-reviewer.ts");
  const review = `case " $* " in *" --json-schema "*) exec "${process.execPath}" "${reviewer}" "$@";; esac\n`;
  const shim = `#!/bin/sh\n${exports.join("")}${review}exec "${process.execPath}" "${fakeClaude}" "$@"\n`;
  await writeFile(join(bin, "claude"), shim, { mode: 0o755 });
  await writeFile(join(bin, "npx"), NPX, { mode: 0o755 });
  if (options.lockfile !== undefined) {
    const shim = npm(options.installs ?? true);
    await writeFile(join(bin, "npm"), shim, { mode: 0o755 });
  }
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
    leaks,
    golden,
    decoy,
    plan: (plan) => writeFile(file("plan.json"), JSON.stringify(plan)),
    calls: () => jsonLines(file("calls.jsonl")),
    reviews: () => jsonLines(file("reviews.jsonl")),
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
    installs: async () =>
      (await jsonLines(file("calls.jsonl"))).flatMap((call: BenchCall) => call.installs),
    bin,
    close: () => new Promise((resolve) => listener.close(() => resolve())),
  };
}
