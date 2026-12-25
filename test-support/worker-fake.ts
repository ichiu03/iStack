// What a conductor run needs in tests, faked: a local bare repo as the repo's origin on GitHub
// (seeded from a checkout, which a run must never touch), a fake `claude` on PATH (fake-claude.ts) with its plan, and a
// GitHub that also knows the PRs the engine opens for runs and records label edits. Nothing here touches ~/.istack or ~/.claude, or starts a real claude.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserDir } from "../engine/src/conductor/browser.ts";
import type { Gh } from "../engine/src/gh.ts";
import type { Behaviour } from "./fake-claude.ts";
import {
  commandFor,
  FAKE_REPO,
  type FakeIssue,
  type FakeWorld,
  fakeGh,
  world,
} from "./github-fake.ts";

/** The repo's own registry, which the conductor tests route by. */
export const REGISTRY = join(import.meta.dirname, "..", ".istack", "agents.yaml");
/** A small docs ticket's labels: claude-code at low effort, budget 45 min and $10. */
export const DOCS_TICKET = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];

export interface RunWorld {
  dir: string;
  /** A git repo with AGENTS.md and a package.json: the user's checkout, which runs never touch. */
  checkout: string;
  /** The repo on "GitHub": a bare repo the engine mirrors and pushes run branches to. */
  origin: string;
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
  /** Where the fake's attacks put their files and their `pwned-*` markers. */
  evil: string;
}

export interface ClaudeCall {
  args: string[];
  cwd: string;
  branch: string;
  brief: string;
  behaviour: Behaviour;
  claudeEnv: string[];
  /** Every variable it got, sorted. */
  envNames: string[];
  /** Files in its folder with more than one link. */
  linked: string[];
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd,
  });

export async function runWorld(): Promise<RunWorld> {
  // The real path: the fake claude sees its folder that way, behind /var → /private/var on macOS.
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-run-")));
  const checkout = join(dir, "checkout");
  const origin = join(dir, "origin.git");
  const bin = join(dir, "bin");
  for (const one of [checkout, bin, join(dir, "temp"), join(dir, "claude-temp")]) await mkdir(one);
  await writeFile(join(checkout, "AGENTS.md"), "# AGENTS.md\nRun the tests before you push.\n");
  // `engine` and `start` are scripts a worker never gets (workerScripts).
  const scripts = { test: "vitest run", lint: "biome check", engine: "node main", start: "app" };
  await writeFile(join(checkout, "package.json"), JSON.stringify({ scripts }));
  git(checkout, "init", "-q", "-b", "main");
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", "init");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(checkout, "remote", "add", "origin", origin);
  git(checkout, "push", "-q", "origin", "main");
  git(checkout, "remote", "set-head", "origin", "main");
  const file = (name: string) => join(dir, name);
  // An engine whose store is in here (engineEnv) fetches no browser either (run-temp.ts).
  await mkdir(browserDir({ ISTACK_DB: file("conductor.db") }), { recursive: true });
  for (const name of ["calls.jsonl", "pids.txt"]) await writeFile(file(name), "");
  await mkdir(file("evil"));
  await writeFile(file("prs.json"), "{}");
  await writeFile(file("plan.json"), "{}");
  const fake = {
    FAKE_CLAUDE_PLAN: file("plan.json"),
    FAKE_CLAUDE_CALLS: file("calls.jsonl"),
    FAKE_CLAUDE_PIDS: file("pids.txt"),
    FAKE_PRS: file("prs.json"),
    FAKE_CLAUDE_EVIL: file("evil"),
  };
  // The engine passes a worker only the variables it allows, so the fake's own come from its shim.
  const exports = Object.entries(fake).map(([name, value]) => `export ${name}='${value}'\n`);
  const run = [process.execPath, join(import.meta.dirname, "fake-claude.ts")];
  const shim = `#!/bin/sh\n${exports.join("")}exec ${run.map((arg) => JSON.stringify(arg)).join(" ")} "$@"\n`;
  await writeFile(join(bin, "claude"), shim, { mode: 0o755 });
  const lines = async (name: string) =>
    (await readFile(file(name), "utf8")).split("\n").filter(Boolean);
  return {
    dir,
    checkout,
    origin,
    bin,
    claudeProjects: join(dir, "claude", "projects"),
    prsFile: file("prs.json"),
    evil: file("evil"),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
      ...fake,
    },
    plan: (plan) => writeFile(file("plan.json"), JSON.stringify(plan)),
    calls: async () => (await lines("calls.jsonl")).map((line) => JSON.parse(line)),
    pids: async () => (await lines("pids.txt")).flatMap((line) => line.split(" ").map(Number)),
  };
}

/**
 * The environment for an engine of its own (engine/src/main.ts, or the app's) on this world: the
 * fakes on its PATH, its store, ledger and settings in the world's folder (its mirrors, clones
 * and logs beside them), and the world's origin as the repo's.
 */
export const engineEnv = (w: RunWorld, port: number): Record<string, string> =>
  ({
    ...w.env,
    ISTACK_OWN_REPO: "", // a real engine's own repo is the one its registry names
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: join(w.dir, "settings"),
    ISTACK_LEDGER: join(w.dir, "ledger.jsonl"),
    ISTACK_DB: join(w.dir, "conductor.db"),
    ISTACK_REMOTE_URL: w.origin,
    // It cleans up after dead runs there: never in this machine's own.
    TMPDIR: join(w.dir, "temp"),
    ISTACK_CLAUDE_TEMP: join(w.dir, "claude-temp"),
  }) as Record<string, string>;

/** The login the fake gh is signed in as (`gh api user`): not the repo's owner. */
export const FAKE_LOGIN = "istack-bot";

/** An issue with a body and an author (the repo's owner when not given). */
export type RunIssue = FakeIssue & { body?: string; author?: string };

/** The issue as gh shows it with its body and author, the same in `issue list` and `issue view`. */
const shown = (one: RunIssue, repo: string) => ({
  ...one,
  body: one.body ?? `The body of issue ${one.number}.`,
  author: { login: one.author ?? repo.split("/")[0] },
});

/** A PR in the prs file: its number, or what `gh pr list` says of it (a fork's, someone else's). */
export type FakePr = number | { number: number; isCrossRepository: boolean; author: string };

const readPrs = async (prsFile: string) =>
  JSON.parse(await readFile(prsFile, "utf8")) as Record<string, FakePr>;

/** A PR as `gh pr list --json number,isCrossRepository,author` shows it. */
const listed = (pr: FakePr) =>
  typeof pr === "number"
    ? { number: pr, isCrossRepository: false, author: { login: FAKE_LOGIN } }
    : { ...pr, author: { login: pr.author } };

/**
 * The fake GitHub (`fakeGh`) plus what runs need: `pr create` (PR 100 + the issue number, kept in
 * `prsFile` by branch), `pr list --head <branch>` from that file (FakePr), `pr diff` and `pr view`
 * (answered empty: nothing to find), `issue edit` (recorded in `calls`, answered empty), issue
 * bodies and authors, and `api user` (FAKE_LOGIN).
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
    "pr create": async (args) => {
      const branch = args[args.indexOf("--head") + 1] ?? "";
      const number = 100 + Number(branch.split("/")[1]);
      const prs = { ...(await readPrs(prsFile)), [branch]: number };
      await writeFile(prsFile, JSON.stringify(prs));
      return `https://github.com/${repo}/pull/${number}\n`;
    },
    // GitHub's view of a run's PR, for the Runner's secret scan: a clean, empty diff and body.
    "pr diff": async () => "",
    "pr view": async () => "",
    "pr list": async (args) => {
      const pr = (await readPrs(prsFile))[args[args.indexOf("--head") + 1] ?? ""];
      return JSON.stringify(pr ? [listed(pr)] : []);
    },
  };
  /** Who is signed in; and of commits, that GitHub has none but those it was sent as a branch. */
  const api: Gh = async (args) => {
    calls.push(args);
    if (args[1] === "user") return `${FAKE_LOGIN}\n`;
    if (args[1]?.startsWith(`repos/${repo}/commits/`))
      throw new Error("gh: No commit found (HTTP 422)");
    throw new Error(`no answer to gh ${args.join(" ")}`);
  };
  return async (args) => {
    if (args[0] === "api") return api(args);
    const command = commandFor(repo, args);
    const run = runs[command];
    if (run) {
      calls.push(args);
      return run(args);
    }
    const answer = JSON.parse(await issues(args)) as RunIssue | RunIssue[];
    const all = Array.isArray(answer) ? answer.map((one) => shown(one, repo)) : null;
    return JSON.stringify(all ?? shown(answer as RunIssue, repo));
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
