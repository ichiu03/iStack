// One benchmark attempt, up to the moment claude ends: a history-free clone at the case's base
// commit, the run's temp folder, a clean Claude config, then `claude -p` sandboxed with the
// conductor's worker flags, watched against the attempt's minute and dollar caps.
// Nothing here grades: the hidden tests stay outside until the attempt has ended (grading.ts).
import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Attempt, Effort } from "../api.ts";
import {
  descendants,
  lockfileRefusal,
  preinstall,
  signal,
  sweep,
} from "../conductor/claude-adapter.ts";
import {
  claudeArgs,
  claudeTemp,
  denial,
  deniedActions,
  logLines,
  outbox,
  parseEvent,
  runEnv,
  runTemp,
  type StreamEvent,
  sandboxFor,
  workerScripts,
} from "../conductor/claude-worker.ts";
import {
  type Clone,
  git,
  hardened,
  linkedFile,
  makeTemp,
  readOutboxFile,
  SAFE,
} from "../conductor/isolation.ts";
import { type Entry, Totals } from "../ledger/claude-code.ts";
import { costUsd, type PriceTable } from "../ledger/prices.ts";
import { askedFor, type PromptInput, promptFor } from "./arms.ts";
import { dropPlaceholders, linuxSandbox } from "./container.ts";
import type { GoldenCase } from "./golden.ts";
import type { AttemptKey } from "./results.ts";

/** The branch every attempt works on, in both arms. */
export const BRANCH = "work";

/** Neutral: no one's name goes on a benchmark commit. */
const IDENTITY = '[user]\n\tname = "bench"\n\temail = "bench@localhost"\n';

/** Answers every `gh` call in the run: the bench allows no GitHub at all. */
const NO_GH = '#!/bin/sh\necho "gh is not available in a benchmark run" >&2\nexit 1\n';

const LINUX = process.platform === "linux";

/** Why an attempt ended, when the run was stopped under it. */
export const STOPPED = "the run was stopped";

export interface Timing {
  minuteMs: number;
  tickMs: number;
  graceMs: number;
}

export const TIMING: Timing = { minuteMs: 60_000, tickMs: 5_000, graceMs: 10_000 };

/** Where one attempt's files go, all under the run's folder. */
export interface AttemptPaths {
  name: string;
  clone: string;
  log: string;
  /** Its own CLAUDE_CONFIG_DIR: auth comes from CLAUDE_CODE_OAUTH_TOKEN, nothing else of the user's. */
  config: string;
  bundle: string;
  diff: string;
  /** Grading's output. In `grade/`, which attempts' sandboxes hide: it quotes the hidden tests. */
  grading: string;
  /** Where its git objects are graded from: a bare repo the clone's branch is fetched into. */
  mirrors: string;
}

export const attemptName = (key: AttemptKey) =>
  `${key.case}.${key.arm}.r${key.repeat}.a${key.attempt}`;

export function attemptPaths(runDir: string, key: AttemptKey): AttemptPaths {
  const name = attemptName(key);
  const file = (ext: string) => join(runDir, "attempts", `${name}${ext}`);
  return {
    name,
    clone: join(runDir, "work", name),
    log: file(".log"),
    config: file(".claude"),
    bundle: file(".bundle"),
    diff: file(".diff"),
    grading: join(runDir, "grade", `${name}.log`),
    mirrors: join(runDir, "grade", name),
  };
}

export interface LaunchInput {
  key: AttemptKey;
  golden: GoldenCase;
  /** The checkout the base commit is fetched from, read only. */
  repo: string;
  runDir: string;
  model: string;
  effort: Effort | null;
  /** This attempt's caps: the ticket's, less what earlier attempts used. */
  caps: { minutes: number; usd: number };
  hardMultiplier: number;
  previous: string | null;
  env: NodeJS.ProcessEnv;
  claude: string;
  /** Files the sandbox must neither read nor write: the run's own records, the live engine's. */
  engineFiles: string[];
  prices: PriceTable;
  timing: Timing;
  /** Its Claude Code session id, chosen by the harness so other attempts' sandboxes can deny its temp folder. */
  session: string;
  /** Stops the attempt's claude when the run is stopped. */
  signal?: AbortSignal;
}

/** How the attempt's claude ended. */
export interface Ran {
  paths: AttemptPaths;
  attempt: Attempt;
  clone: Clone;
  /** Whether claude ended on its own with success, and wasn't stopped. */
  clean: boolean;
  /** Why it failed, in words; null when it ended cleanly. */
  reason: string | null;
  /** Why the API cut it off, in words, when that is what ended it; null otherwise. */
  apiFailure: string | null;
  /** Whether it left the file that asks for a PR. */
  askedPr: boolean;
  liveUsd: number;
  started: Date;
  ended: Date;
}

/**
 * A clone holding only `base` and its ancestors: a new repo, one fetch of that commit from the
 * checkout (git's own transport: nothing is hardlinked), on BRANCH, with no remote, no reflog of
 * the fetch and no FETCH_HEAD. Refused if the fix commit is there or a file has other links.
 */
export async function benchClone(
  repo: string,
  golden: GoldenCase,
  dir: string,
  env: NodeJS.ProcessEnv,
) {
  const safe = hardened(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const g = (...args: string[]) => git(["-C", dir, ...SAFE, ...args], safe, 600_000);
  await g("init", "--quiet", "--initial-branch", BRANCH);
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--update-head-ok"];
  await g(
    "-c",
    "core.logAllRefUpdates=false",
    ...fetch,
    repo,
    `${golden.baseCommit}:refs/heads/${BRANCH}`,
  );
  await g("reset", "--quiet", "--hard", BRANCH);
  await g("config", "core.hooksPath", "/dev/null");
  const fix = await g("cat-file", "-e", `${golden.fixCommit}^{commit}`).then(
    () => true,
    () => false,
  );
  if (fix) throw new Error(`the fix commit ${golden.fixCommit} is reachable from its clone`);
  const shared = await linkedFile(dir);
  if (shared) throw new Error(`its clone shares a file with another (${shared})`);
}

function attemptOf(input: LaunchInput, paths: AttemptPaths): Attempt {
  const { key, caps, hardMultiplier: hard } = input;
  return {
    repo: `golden/${key.case}`,
    number: 1,
    attempt: key.attempt,
    agent: "claude-code",
    model: input.model,
    effort: input.effort ?? "medium",
    minutes: caps.minutes / hard,
    usd_budget: caps.usd / hard,
    branch: BRANCH,
    worktree: paths.clone,
    log: paths.log,
    session: input.session,
    owner_pid: process.pid,
    owner_started: "",
    pid: null,
    started_at: new Date().toISOString(),
    ended_at: null,
    outcome: "running",
    reason: null,
    pr: null,
    usd: 0,
  };
}

/** The clone as harvest checks it later: its git folder's identity and config now. */
async function cloneRecord(paths: AttemptPaths, attempt: Attempt, tmp: string, golden: GoldenCase) {
  const gitDir = join(paths.clone, ".git");
  const { dev, ino } = await lstat(gitDir);
  const config = await readFile(join(gitDir, "config"), "utf8");
  const mirror = join(paths.mirrors, `${attempt.repo}.git`);
  const base = golden.baseCommit;
  return {
    mirror,
    dir: paths.clone,
    gitDir,
    defaultBranch: BRANCH,
    baseBranch: BRANCH,
    base,
    identity: { dev, ino },
    config,
    tmp,
  };
}

async function scriptsIn(clone: string): Promise<string[]> {
  const text = await readFile(join(clone, "package.json"), "utf8").catch(() => "{}");
  return Object.keys((JSON.parse(text) as { scripts?: object }).scripts ?? {});
}

/**
 * The claude process's environment: the conductor's (runEnv: the worker allowlist, temp folders
 * in the run's own), its own clean Claude config, and git that can reach no repository at all. On
 * Linux Claude Code's sandbox keeps Unix sockets in TMPDIR, whose paths must stay under 108 bytes,
 * so TMPDIR is the attempt's short temp folder there.
 */
export function attemptEnv(input: LaunchInput, paths: AttemptPaths, attempt: Attempt, tmp: string) {
  const env = runEnv(input.env, tmp, paths.clone, attempt.session);
  return {
    ...env,
    ...(LINUX ? { TMPDIR: claudeTemp(attempt.session) } : {}),
    CLAUDE_CONFIG_DIR: paths.config,
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_2: "protocol.allow",
    GIT_CONFIG_VALUE_2: "never",
  };
}

/**
 * The conductor's pre-install in the attempt's clone, the same for both arms; answers what it did,
 * in words. The clone holds only the base commit, so a failure is the harness's: it throws, also
 * where the conductor would let the worker go on without packages (a lockfile it refuses).
 */
async function packagesFor(
  dir: string,
  tmp: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string> {
  const lockfile = await readFile(join(dir, "pnpm-lock.yaml"), "utf8").catch(() => "");
  const refused = lockfileRefusal(lockfile);
  if (refused) throw new Error(`its packages weren't installed: ${refused}`);
  return preinstall({ dir, tmp }, env, signal).catch((error: Error) => {
    throw new Error(`its packages weren't installed: ${error.message.split("\n")[0]}`);
  });
}

/** Sets up the attempt and runs claude until it ends or its caps stop it. */
export async function runAttempt(input: LaunchInput, arm: PromptInput["arm"]): Promise<Ran> {
  const paths = attemptPaths(input.runDir, input.key);
  await mkdir(join(input.runDir, "attempts"), { recursive: true, mode: 0o700 });
  const attempt = attemptOf(input, paths);
  await benchClone(input.repo, input.golden, paths.clone, input.env);
  const tmp = await makeTemp(attempt, paths.clone, IDENTITY);
  await writeFile(join(tmp, "bin", "gh"), NO_GH, { mode: 0o755 });
  await mkdir(outbox(paths.log), { recursive: true, mode: 0o700 });
  await mkdir(paths.config, { recursive: true, mode: 0o700 });
  const clone = await cloneRecord(paths, attempt, tmp, input.golden);
  const scripts = workerScripts(await scriptsIn(paths.clone));
  const ticket = await readFile(join(input.golden.dir, "ticket.md"), "utf8");
  const agents = await readFile(join(paths.clone, "AGENTS.md"), "utf8").catch(() => null);
  const env = attemptEnv(input, paths, attempt, tmp);
  const packages = await packagesFor(paths.clone, tmp, env, input.signal);
  const prompt = promptFor({
    arm,
    packages,
    attempt,
    ticket,
    agents,
    scripts,
    hardMultiplier: input.hardMultiplier,
    previous: input.previous,
  });
  await writeFile(paths.log.replace(/\.log$/, ".prompt.md"), prompt, { mode: 0o600 });
  const denied = sandboxFor(paths.clone, tmp, input.engineFiles);
  const sandbox = LINUX ? linuxSandbox(denied, paths.clone) : denied;
  const options = { web: false, effort: input.effort !== null };
  const args = claudeArgs(attempt, input.caps.usd, scripts, sandbox, options);
  if (input.signal?.aborted) throw new Error("the run was stopped before it started");
  const watch = new Watch(input, attempt);
  await watch.run(spawn(input.claude, args, { cwd: paths.clone, env, detached: true }), prompt);
  if (LINUX) await dropPlaceholders(paths.clone);
  const asked = await readOutboxFile(askedFor(arm, paths.log), 64 * 1024).catch(() => null);
  return { paths, attempt, clone, ...watch.final(), askedPr: asked !== null };
}

/** What ended a run, as its result event has it (Claude Code 2.1.347, seen against a fake API). */
export type ResultEvent = StreamEvent & {
  terminal_reason?: string;
  api_error_status?: number | null;
  api_error?: string;
};

const API_FAILURES: [(status: number, error?: string) => boolean, string][] = [
  [(status) => status === 429, "a usage limit"],
  [(status) => status === 401 || status === 403, "a refused login"],
  [(status, error) => status >= 500 || error === "connection_failed", "an API outage"],
];

/**
 * Why the API, not the work, ended the run: the plan's usage limit, a refused login, or an outage
 * after Claude Code's own retries. Only what the result event says outright: a request the API
 * called invalid (a prompt grown too long, say) stays the attempt's failure.
 */
export function apiFailure(result: ResultEvent | undefined): string | null {
  if (!result?.is_error || result.terminal_reason !== "api_error") return null;
  const why = API_FAILURES.find(([is]) => is(result.api_error_status ?? 0, result.api_error))?.[1];
  return why ? `${why}: ${result.result?.split("\n")[0] ?? "no message"}` : null;
}

/** Streams claude's output to the log and stops it past its caps, as the conductor's runner does. */
class Watch {
  readonly input: LaunchInput;
  readonly attempt: Attempt;
  readonly totals = new Totals();
  readonly started = new Date();
  ended = new Date();
  usd = 0;
  log?: WriteStream;
  child?: ChildProcess;
  result?: StreamEvent;
  denials: string[] = [];
  stopped?: string;
  exit?: string;
  tree: number[] = [];
  ending?: ReturnType<Watch["outcome"]>;

  constructor(input: LaunchInput, attempt: Attempt) {
    this.input = input;
    this.attempt = attempt;
  }

  write(...lines: string[]) {
    for (const line of lines) this.log?.write(`${line}\n`);
  }

  async run(child: ChildProcess, prompt: string): Promise<void> {
    this.log = createWriteStream(this.attempt.log, { flags: "a", mode: 0o600 });
    this.child = child;
    const { timing } = this.input;
    const capMs = this.input.caps.minutes * timing.minuteMs;
    const ticker = setInterval(() => this.check(), Math.min(timing.tickMs, capMs / 4));
    const abort = () => this.stop(STOPPED);
    this.input.signal?.addEventListener("abort", abort, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("spawn", () => {
          child.stdin?.on("error", () => {});
          child.stdin?.end(prompt);
          createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) =>
            this.onLine(line),
          );
          createInterface({ input: child.stderr as NodeJS.ReadableStream }).on("line", (line) =>
            this.write(`stderr: ${line}`),
          );
          child.once("close", (code, signal) => {
            this.exit = code === 0 ? undefined : `claude exited with ${code ?? signal}`;
            resolve();
          });
        });
      });
    } catch (error) {
      this.exit = `couldn't start claude: ${(error as Error).message}`;
    } finally {
      clearInterval(ticker);
      this.input.signal?.removeEventListener("abort", abort);
      await this.sweep();
      this.ended = new Date();
      this.ending = this.outcome();
      await new Promise((done) => this.log?.end(done));
    }
  }

  /**
   * Kills whatever it left running, before anything of it is read or graded: its process group,
   * its tree, and (the conductor's sweep) any process with a file or folder open in its clone,
   * outbox or temp folders, which finds a daemon that left the tree.
   */
  async sweep() {
    const pid = this.child?.pid;
    if (pid) signal([], "SIGKILL", [pid]);
    const { log, worktree, session } = this.attempt;
    const dirs = [worktree, outbox(log), runTemp(log), claudeTemp(session)];
    const found = await sweep(dirs, this.tree);
    if (found) this.write(`killed ${found} process(es) it left running`);
  }

  onLine(line: string) {
    const event = parseEvent(line);
    if (!event) return this.write(line);
    this.write(...logLines(event));
    if (event.type === "system" && event.subtype === "permission_denied") {
      this.denials.push(denial(event));
    }
    if (event.type === "result") this.result = event;
    if (event.type !== "assistant") return;
    try {
      this.totals.add(event as Entry);
      this.usd = costUsd(this.input.prices, this.totals.byModel);
    } catch (error) {
      this.write(`can't count this message: ${(error as Error).message}`);
    }
    this.check();
  }

  check() {
    const { caps, timing } = this.input;
    const minutes = (Date.now() - this.started.getTime()) / timing.minuteMs;
    if (minutes > caps.minutes) this.stop(`past its time cap, ${caps.minutes.toFixed(1)} min`);
    else if (this.usd > caps.usd) {
      this.stop(`past its dollar cap, $${this.usd.toFixed(2)} > $${caps.usd.toFixed(2)}`);
    }
  }

  /** SIGTERM to claude's group and every process below it; SIGKILL after the grace period. */
  async stop(why: string) {
    const pid = this.child?.pid;
    if (this.stopped || !pid) return;
    this.stopped = why;
    this.write(`stopping: ${why}`);
    this.tree = [pid, ...(await descendants(pid))];
    signal(this.tree, "SIGTERM", this.tree);
    setTimeout(() => signal(this.tree, "SIGKILL", this.tree), this.input.timing.graceMs).unref();
  }

  final() {
    return this.ending ?? this.outcome();
  }

  outcome() {
    const actions = deniedActions(this.result, this.denials);
    const denied = actions.length ? `denied: ${actions.join("; ")}` : "";
    const errored = this.result?.is_error
      ? `the run ended in an error (${this.result.subtype})`
      : "";
    const main = this.stopped ?? this.exit ?? errored;
    const clean = !main && this.result !== undefined;
    const reason = clean
      ? null
      : [main || "claude reported no result", denied].filter(Boolean).join("; ");
    this.write(`ended: ${clean ? "clean" : reason}`);
    const cutOff = this.stopped ? null : apiFailure(this.result);
    return {
      clean,
      reason,
      apiFailure: cutOff,
      liveUsd: this.usd,
      started: this.started,
      ended: this.ended,
    };
  }
}
