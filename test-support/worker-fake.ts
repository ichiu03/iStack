// What a conductor run needs in tests, faked: a git checkout to make worktrees in, a fake `claude`
// on PATH (fake-claude.ts) with its plan, and a GitHub that also knows the PRs runs open and
// records label edits. Nothing here touches ~/.istack or ~/.claude, or starts a real claude.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Gh } from "../engine/src/gh.ts";
import type { Behaviour } from "./fake-claude.ts";
import { FAKE_REPO, type FakeIssue, type FakeWorld, fakeGh, world } from "./github-fake.ts";

/** The repo's own registry, which the conductor tests route by. */
export const REGISTRY = join(import.meta.dirname, "..", ".istack", "agents.yaml");
/** A small docs ticket's labels: claude-code at low effort, budget 45 min and $10. */
export const DOCS_TICKET = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];

export interface RunWorld {
  dir: string;
  /** A git repo with AGENTS.md and a package.json, as the conductor's checkout. */
  checkout: string;
  /** Holds the fake `claude` (and, for e2e, `gh`); put it first on PATH. */
  bin: string;
  /** For the engine's worker: PATH with `bin` first, and the fake's files. */
  env: NodeJS.ProcessEnv;
  claudeProjects: string;
  /** Which behaviour each issue's attempts get (see fake-claude.ts). */
  plan(plan: Record<number, Behaviour[]>): Promise<void>;
  /** Every call of the fake claude: its arguments, folder, branch, brief and leaked variables. */
  calls(): Promise<ClaudeCall[]>;
  /** Pids of the fake's process and its child, for runs that hang. */
  pids(): Promise<number[]>;
  prsFile: string;
}

export interface ClaudeCall {
  args: string[];
  cwd: string;
  branch: string;
  brief: string;
  behaviour: Behaviour;
  claudeEnv: string[];
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd,
  });

export async function runWorld(): Promise<RunWorld> {
  // The real path: the fake claude sees its folder that way, behind /var → /private/var on macOS.
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-run-")));
  const checkout = join(dir, "checkout");
  const bin = join(dir, "bin");
  await mkdir(checkout);
  await mkdir(bin);
  await writeFile(join(checkout, "AGENTS.md"), "# AGENTS.md\nRun the tests before you push.\n");
  const scripts = { test: "vitest run", lint: "biome check" };
  await writeFile(join(checkout, "package.json"), JSON.stringify({ scripts }));
  git(checkout, "init", "-q", "-b", "main");
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", "init");
  const file = (name: string) => join(dir, name);
  for (const name of ["calls.jsonl", "pids.txt"]) await writeFile(file(name), "");
  await writeFile(file("prs.json"), "{}");
  await writeFile(file("plan.json"), "{}");
  const run = [process.execPath, join(import.meta.dirname, "fake-claude.ts")];
  const shim = `#!/bin/sh\nexec ${run.map((arg) => JSON.stringify(arg)).join(" ")} "$@"\n`;
  await writeFile(join(bin, "claude"), shim, { mode: 0o755 });
  const lines = async (name: string) =>
    (await readFile(file(name), "utf8")).split("\n").filter(Boolean);
  return {
    dir,
    checkout,
    bin,
    claudeProjects: join(dir, "claude", "projects"),
    prsFile: file("prs.json"),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
      FAKE_CLAUDE_PLAN: file("plan.json"),
      FAKE_CLAUDE_CALLS: file("calls.jsonl"),
      FAKE_CLAUDE_PIDS: file("pids.txt"),
      FAKE_PRS: file("prs.json"),
    },
    plan: (plan) => writeFile(file("plan.json"), JSON.stringify(plan)),
    calls: async () => (await lines("calls.jsonl")).map((line) => JSON.parse(line)),
    pids: async () => (await lines("pids.txt")).flatMap((line) => line.split(" ").map(Number)),
  };
}

/**
 * The environment for an engine of its own (engine/src/main.ts, or the app's) on this world: the
 * fakes on its PATH, its store, ledger and settings in the world's folder, `checkout` to run in.
 */
export const engineEnv = (w: RunWorld, port: number): Record<string, string> =>
  ({
    ...w.env,
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: join(w.dir, "settings"),
    ISTACK_LEDGER: join(w.dir, "ledger.jsonl"),
    ISTACK_DB: join(w.dir, "conductor.db"),
    ISTACK_CHECKOUT: w.checkout,
  }) as Record<string, string>;

/**
 * The fake GitHub (`fakeGh`) plus what runs need: `pr list --head <branch>` from the PRs the fake
 * claude opened (`prsFile`), `issue edit` (recorded in `calls`, answered empty), and issue bodies.
 */
export function fakeRunGh(
  github: () => FakeWorld,
  prsFile: string,
  calls: string[][] = [],
  repo = FAKE_REPO,
): Gh {
  const issues = fakeGh(github, calls, repo);
  const runs: Record<string, Gh> = {
    "issue edit": async () => "",
    "pr list": async (args) => {
      const prs = JSON.parse(await readFile(prsFile, "utf8")) as Record<string, number>;
      const pr = prs[args[args.indexOf("--head") + 1] ?? ""];
      return JSON.stringify(pr ? [{ number: pr }] : []);
    },
  };
  return async (args) => {
    if (args.slice(-2).join(" ") !== `-R ${repo}`) {
      throw new Error(`gh call without -R ${repo} last: gh ${args.join(" ")}`);
    }
    const command = args.slice(0, 2).join(" ");
    const run = runs[command];
    if (run) {
      calls.push(args);
      return run(args);
    }
    const answer = await issues(args);
    if (command !== "issue view") return answer;
    return JSON.stringify({ ...JSON.parse(answer), body: `The body of issue ${args[2]}.` });
  };
}

/**
 * Puts that fake GitHub in `bin` as a `gh` command, for an engine in another process: issues
 * from `worldFile` (see writeWorld), PRs from `prsFile`, both read on every call.
 */
export async function fakeRunGhBin(bin: string, worldFile: string, prsFile: string, repo: string) {
  const cli = join(import.meta.dirname, "run-gh-fake-cli.ts");
  const run = [process.execPath, cli, worldFile, prsFile, repo].map((arg) => JSON.stringify(arg));
  await writeFile(join(bin, "gh"), `#!/bin/sh\nexec ${run.join(" ")} "$@"\n`, { mode: 0o755 });
}

/** The gh command's answer to `args`, for run-gh-fake-cli.ts. */
export async function answerGh(worldFile: string, prsFile: string, repo: string, args: string[]) {
  const issues = JSON.parse(await readFile(worldFile, "utf8")) as FakeIssue[];
  return fakeRunGh(() => world(...issues), prsFile, [], repo)(args);
}
