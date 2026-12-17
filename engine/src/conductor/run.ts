// The run supervisor: starts a claimed run (worktree, brief, headless claude), streams its output
// to the run's log, stops it past its hard budget, and when it ends pushes its branch and opens
// the PR it asked for, then records the attempt, a ledger row and where the ticket goes next.
// Takes over runs an engine that is gone left behind. A stop reaches the run's whole process
// tree: Claude Code starts its Bash commands in process groups of their own. See
// docs/architecture.md, "Runs".
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { constants, createWriteStream, type WriteStream } from "node:fs";
import { chmod, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { Attempt, RoutedTicket, RunOutcome } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { claudeCodeReader, type Entry, findTranscript, Totals } from "../ledger/claude-code.ts";
import { type AttemptRow, appendLine, SCHEMA_VERSION } from "../ledger/ledger.ts";
import { costUsd, type PriceTable } from "../ledger/prices.ts";
import { type RunLimits, readRunLimits } from "../registry.ts";
import { buildBrief } from "./brief.ts";
import {
  claudeArgs,
  denial,
  deniedActions,
  logLines,
  outbox,
  parseEvent,
  prFiles,
  type StreamEvent,
  sandboxWrites,
  workerEnv,
  workerScripts,
} from "./claude-worker.ts";
import type { Owner } from "./dispatch.ts";
import { decideRoute, routingInput } from "./route.ts";
import { keyOf, openStore, type TicketStore } from "./store.ts";

export const NEEDS_USER_LABEL = "status:needs-user";

export interface RunnerDeps {
  /** The ticket store's file; opened per use. */
  storeFile: string;
  registryFile: string;
  settingsFile: string;
  ledgerFile: string;
  /** Claude Code's `projects` folder, where run transcripts land. */
  claudeProjects: string;
  prices: () => Promise<PriceTable>;
  /** gh for any repo; every call about a repo names it with `-R`. */
  gh: Gh;
  /** The environment the worker starts from (see workerEnv). */
  env: NodeJS.ProcessEnv;
  /**
   * Whether Claude Code's Bash sandbox can run here (see workerSettings). Workers run only in it:
   * without it, every dispatch is refused.
   */
  sandbox?: boolean;
  now?: () => Date;
  /** Shorter in tests: a budget minute, the budget check, and SIGTERM's grace before SIGKILL. */
  timing?: { minuteMs: number; tickMs: number; graceMs: number };
}

const TIMING = { minuteMs: 60_000, tickMs: 5_000, graceMs: 10_000 };

/** What the supervisor learns about a run while it goes. */
interface Live {
  attempt: Attempt;
  /** The issue's title, for a PR with none of its own. */
  title: string;
  child?: ChildProcess;
  log?: WriteStream;
  totals: Totals;
  usd: number;
  /** `hard_multiplier` when the run started. */
  hard: number;
  denials: string[];
  result?: StreamEvent;
  /** Why the supervisor stopped it, if it did. */
  stopped?: { outcome: Extract<RunOutcome, "killed" | "orphaned">; why: string };
  /** Why the engine couldn't open the PR the run asked for. */
  prError?: string;
  /** Whether an engine made the run's worktree, so it is the engine's to remove. */
  worktreeMade?: boolean;
  priceError?: boolean;
  started: number;
}

/** How claude ended, or why it never started. */
interface Exit {
  code?: number | null;
  signal?: string | null;
  unstarted?: string;
}

const id = (attempt: Attempt) => `${attempt.repo}#${attempt.number}/${attempt.attempt}`;
const message = (error: unknown) => (error as Error).message;

/** Signals each pid, and each as a process group; one that is gone, or not ours, is skipped. */
function signal(pids: number[], name: NodeJS.Signals, groups: number[] = []): void {
  for (const target of [...pids, ...groups.map((pid) => -pid)]) {
    try {
      process.kill(target, name);
    } catch {
      // ESRCH (gone) or EPERM (no longer ours): nothing to stop.
    }
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const run = async (command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) =>
  (await promisify(execFile)(command, args, { env, cwd, timeout: 120_000 })).stdout;

/** Every process below `pid`, by parent pid: Claude Code's Bash commands sit in other groups. */
async function descendants(pid: number): Promise<number[]> {
  const table = await run("ps", ["-A", "-o", "pid=", "-o", "ppid="], process.env).catch(() => "");
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child && parent) children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found: number[] = [];
  for (let next = [pid]; next.length; ) {
    next = next.flatMap((one) => children.get(one) ?? []);
    found.push(...next);
  }
  return found;
}

/**
 * When the process `pid` started, as `ps -o lstart` prints it in UTC (so engines with different
 * time zones agree); null when there is no such process, or ps can't say.
 */
export async function processStart(pid: number): Promise<string | null> {
  const env = { ...process.env, TZ: "UTC" };
  const started = await run("ps", ["-o", "lstart=", "-p", String(pid)], env).catch(() => "");
  return started.trim() || null;
}

/**
 * Whether the engine that owns an attempt still runs: its pid runs a process that started when
 * the owner did. An owner whose start time was never known ("") counts as running while its pid
 * runs, so an unknown start never makes a live engine's runs look orphaned.
 */
async function ownerRuns({ owner_pid, owner_started }: Attempt): Promise<boolean> {
  const started = await processStart(owner_pid);
  return started !== null && (owner_started === "" || started === owner_started);
}

/** The most the engine reads of the PR the worker asks for. */
export const PR_LIMITS = { title: 1024, body: 64 * 1024 };

/**
 * A file the worker could have written (its outbox, git's folder for its worktree), read without
 * trusting it: never through a symlink, only
 * a regular file, at most `limit` bytes. Null when there is none.
 */
export async function readOutboxFile(path: string, limit: number): Promise<string | null> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    const why = error.code === "ELOOP" ? "is a symlink" : `can't be opened (${error.code})`;
    throw new Error(`${basename(path)} ${why}`);
  });
  if (!file) return null;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`${basename(path)} is not a regular file`);
    if (info.size > limit) throw new Error(`${basename(path)} is over ${limit} bytes`);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(limit + 1), 0, limit + 1, 0);
    if (bytesRead > limit) throw new Error(`${basename(path)} is over ${limit} bytes`);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** The repo's `pnpm` script names in the worktree. */
async function scriptsIn(worktree: string): Promise<string[]> {
  const text = await readFile(`${worktree}/package.json`, "utf8").catch(() => "{}");
  const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
  return Object.keys(scripts).filter((name) => /^[\w:.-]+$/.test(name));
}

/** Logs and briefs hold the issue and the run's output: readable by the user only. */
async function privateDirs(log: string): Promise<void> {
  const repoDir = dirname(log);
  await mkdir(repoDir, { recursive: true, mode: 0o700 });
  for (const dir of [repoDir, dirname(repoDir), dirname(dirname(repoDir))]) await chmod(dir, 0o700);
}

/** The checkout an attempt's worktree was made in: `<checkout>/.worktrees/<name>`. */
const checkoutOf = (attempt: Attempt) => dirname(dirname(attempt.worktree));

/** Where git keeps a worktree's own files: `<git folder>/worktrees/<name>`. */
const adminDirOf = (gitDir: string, attempt: Attempt) =>
  join(gitDir, "worktrees", basename(attempt.worktree));

/** Whether the PR body closes the issue; GitHub's closing keywords. */
const closes = (body: string, number: number) =>
  new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #${number}\\b`, "i").test(body);

export class Runner {
  readonly deps: RunnerDeps;
  readonly live = new Map<string, Live>();
  readonly #ended = new Set<Promise<void>>();
  #priceTable?: Promise<PriceTable>;
  #owner?: Promise<Owner>;
  #login?: Promise<string | null>;

  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  get #timing() {
    return this.deps.timing ?? TIMING;
  }

  #prices(): Promise<PriceTable> {
    this.#priceTable ??= this.deps.prices();
    return this.#priceTable;
  }

  #now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  #withStore<T>(work: (store: TicketStore) => T): T {
    const store = openStore(this.deps.storeFile);
    try {
      return work(store);
    } finally {
      store.close();
    }
  }

  /** This engine process, as attempts record their owner: its pid and start time. */
  owner(): Promise<Owner> {
    this.#owner ??= processStart(process.pid).then((started) => ({
      pid: process.pid,
      started: started ?? "",
    }));
    return this.#owner;
  }

  /** The GitHub login gh is signed in as; null when gh can't say, asked again next time. */
  login(): Promise<string | null> {
    this.#login ??= this.deps
      .gh(["api", "user", "--jq", ".login"])
      .then((login) => login.trim() || null)
      .catch(() => null)
      .then((login) => {
        if (login === null) this.#login = undefined;
        return login;
      });
    return this.#login;
  }

  /** Resolves once every run this Runner started has ended and been recorded. */
  async idle(): Promise<void> {
    while (this.#ended.size > 0) await Promise.all([...this.#ended]);
  }

  #newLive(attempt: Attempt, title: string): Live {
    return {
      attempt,
      title,
      totals: new Totals(),
      usd: 0,
      hard: 1,
      denials: [],
      started: Date.now(),
    };
  }

  /** Opens the run's log, private to the user. */
  async #openLog(live: Live): Promise<void> {
    await privateDirs(live.attempt.log);
    live.log = createWriteStream(live.attempt.log, { flags: "a", mode: 0o600 });
    live.log.on("error", (error) => console.error(`Run log ${live.attempt.log}: ${error.message}`));
  }

  /**
   * Starts a claimed attempt: its log, worktree and brief, then claude. Resolves once claude is
   * running, or once a run that couldn't start has been recorded (`unstarted`).
   */
  async start(attempt: Attempt, ticket: RoutedTicket, body: string): Promise<void> {
    const live = this.#newLive(attempt, ticket.title);
    this.live.set(id(attempt), live);
    let child: ChildProcess;
    try {
      await this.#openLog(live);
      live.hard = (await readRunLimits(this.deps.registryFile)).hard_multiplier;
      child = await this.#launch(live, ticket, body);
    } catch (error) {
      await this.#track(this.#end(live, { unstarted: `couldn't start: ${message(error)}` }));
      return;
    }
    this.#track(new Promise((resolve) => this.#watch(live, child, resolve)));
  }

  #track(ending: Promise<void>): Promise<void> {
    this.#ended.add(ending);
    return ending.finally(() => this.#ended.delete(ending));
  }

  async #launch(live: Live, ticket: RoutedTicket, body: string): Promise<ChildProcess> {
    const { attempt, hard } = live;
    const env = workerEnv(this.deps.env);
    const { gitDir, adminDir, branches } = await this.#worktree(live, env);
    const scripts = workerScripts(await scriptsIn(attempt.worktree));
    const agents = await readFile(`${attempt.worktree}/AGENTS.md`, "utf8").catch(() => null);
    const { title } = ticket;
    const brief = buildBrief({ attempt, title, body, agents, hardMultiplier: hard, scripts });
    await writeFile(attempt.log.replace(/\.log$/, ".brief.md"), brief, { mode: 0o600 });
    await mkdir(outbox(attempt.log), { recursive: true, mode: 0o700 });
    const sandbox = sandboxWrites(gitDir, adminDir, attempt.branch, branches);
    const args = claudeArgs(attempt, attempt.usd_budget * hard, scripts, sandbox);
    this.#write(live, `run ${id(attempt)}: claude in ${attempt.worktree} on ${attempt.branch}`);
    const child = spawn("claude", args, { cwd: attempt.worktree, env, detached: true });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.stdin?.on("error", (error) => this.#write(live, `stdin: ${error.message}`));
    child.stdin?.end(brief);
    live.child = child;
    this.#withStore((store) => store.setAttemptPid(keyOf(attempt), child.pid as number));
    return child;
  }

  /**
   * A fresh worktree on the attempt's own branch, from the default branch (`origin/HEAD`, after
   * a fetch). Answers the checkout's git folder and the worktree's own folder in it (`adminDir`),
   * which must be where adminDirOf says, and the checkout's branches. A checkout without `origin/HEAD` is refused: a run never
   * starts from whatever the checkout happens to have checked out.
   */
  async #worktree(live: Live, env: NodeJS.ProcessEnv) {
    const { attempt } = live;
    const checkout = checkoutOf(attempt);
    const git = (...args: string[]) => run("git", ["-C", checkout, ...args], env);
    if (!(await git("remote")).split("\n").includes("origin")) {
      throw new Error(`${checkout} has no origin remote to start from`);
    }
    await git("fetch", "--quiet", "origin");
    const base = await git("rev-parse", "--abbrev-ref", "origin/HEAD").catch(() => {
      throw new Error(`${checkout} has no origin/HEAD; set it: git remote set-head origin -a`);
    });
    await git("worktree", "add", "--no-track", "-b", attempt.branch, attempt.worktree, base.trim());
    live.worktreeMade = true;
    const gitDir = (await git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
    const inWorktree = ["-C", attempt.worktree, "rev-parse", "--path-format=absolute", "--git-dir"];
    const adminDir = (await run("git", inWorktree, env)).trim();
    if (adminDir !== adminDirOf(gitDir, attempt)) {
      throw new Error(`git put the worktree's folder at ${adminDir}; run git worktree prune`);
    }
    const refs = await git("for-each-ref", "--format=%(refname)", "refs/heads");
    return { gitDir, adminDir, branches: refs.split("\n").filter(Boolean) };
  }

  #write(live: Live, ...lines: string[]): void {
    for (const line of lines) live.log?.write(`${line}\n`);
  }

  #watch(live: Live, child: ChildProcess, resolve: () => void): void {
    const { tickMs } = this.#timing;
    let saved = 0;
    const ticker = setInterval(() => {
      this.#checkBudget(live);
      if (live.usd !== saved) {
        saved = live.usd;
        this.#withStore((store) => store.setAttemptUsd(keyOf(live.attempt), saved));
      }
    }, tickMs);
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) =>
      this.#onLine(live, line),
    );
    createInterface({ input: child.stderr as NodeJS.ReadableStream }).on("line", (line) =>
      this.#write(live, `stderr: ${line}`),
    );
    child.once("close", (code, signal) => {
      clearInterval(ticker);
      this.#end(live, { code, signal }).then(resolve);
    });
  }

  #onLine(live: Live, line: string): void {
    const event = parseEvent(line);
    if (!event) {
      this.#write(live, line);
      return;
    }
    this.#write(live, ...logLines(event));
    if (event.type === "system" && event.subtype === "permission_denied") {
      live.denials.push(denial(event));
    }
    if (event.type === "result") live.result = event;
    if (event.type === "assistant") this.#count(live, event);
  }

  /** Adds an assistant message's usage to the run's live dollars, then checks the budget. */
  #count(live: Live, event: StreamEvent): void {
    try {
      live.totals.add(event as Entry);
    } catch (error) {
      this.#write(live, `can't count this message: ${message(error)}`);
    }
    this.#prices()
      .then((prices) => {
        live.usd = costUsd(prices, live.totals.byModel);
        this.#checkBudget(live);
      })
      .catch((error) => {
        // The time budget and --max-budget-usd still hold; say so once.
        if (live.priceError) return;
        live.priceError = true;
        this.#write(live, `can't price this run: ${message(error)}`);
      });
  }

  #checkBudget(live: Live): void {
    const { attempt, hard } = live;
    const minutes = (Date.now() - live.started) / this.#timing.minuteMs;
    if (minutes > attempt.minutes * hard) {
      this.stop(live, "killed", `past its time budget, ${attempt.minutes} min × ${hard}`);
    } else if (live.usd > attempt.usd_budget * hard) {
      const spent = `$${live.usd.toFixed(2)}`;
      this.stop(
        live,
        "killed",
        `past its dollar budget, ${spent} > $${attempt.usd_budget} × ${hard}`,
      );
    }
  }

  /**
   * Stops a run: SIGTERM to claude's group at once, then to every process below it, and SIGKILL
   * to all of them after the grace period. Resolves once the SIGTERMs are sent.
   */
  async stop(live: Live, outcome: "killed" | "orphaned", why: string): Promise<void> {
    const pid = live.child?.pid;
    if (live.stopped || !pid) return;
    live.stopped = { outcome, why };
    this.#write(live, `stopping: ${why}`);
    // The tree first: a child whose parent has gone is the init process's, past finding.
    const tree = [pid, ...(await descendants(pid))];
    signal(tree, "SIGTERM", tree);
    setTimeout(() => signal(tree, "SIGKILL", tree), this.#timing.graceMs).unref();
  }

  /** Stops every run, as the engine shuts down: each is recorded `orphaned` as it ends. */
  async stopAll(): Promise<void> {
    const live = [...this.live.values()];
    await Promise.all(live.map((one) => this.stop(one, "orphaned", "the engine stopped")));
  }

  /**
   * Stops every run and waits up to `timeoutMs` for each to be recorded, so an engine that is
   * replaced leaves no ticket `running` behind it: the new engine leaves runs alone while their
   * owner still runs. Answers whether all were recorded in time.
   */
  async shutdown(timeoutMs: number): Promise<boolean> {
    await this.stopAll();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((done) => {
      timer = setTimeout(() => done(false), timeoutMs);
    });
    const recorded = await Promise.race([this.idle().then(() => true as const), late]);
    clearTimeout(timer);
    return recorded;
  }

  /**
   * Records how the run ended, then moves the ticket on. The attempt's end is claimed first, in
   * the store, so of two engines ending the same attempt only one writes its ledger row.
   */
  async #end(live: Live, exit: Exit) {
    const pid = live.child?.pid;
    if (pid) signal([], "SIGTERM", [pid]); // anything it left running in its group
    const { attempt } = live;
    const pr = await this.#pr(live, exit);
    await this.#removeWorktree(live);
    const verdict = judge(live, exit, pr);
    const ended_at = this.#now().toISOString();
    const end = { ...verdict, pr, usd: live.usd, ended_at };
    const claimed = this.#withStore((store) => store.endAttempt(keyOf(attempt), end));
    if (claimed) {
      const usd = await this.#ledger(live, pr);
      this.#withStore((store) => store.setAttemptUsd(keyOf(attempt), usd));
      await this.#settle(attempt, end);
    }
    const said = verdict.reason ? ` (${verdict.reason})` : "";
    this.#write(live, claimed ? `ended: ${verdict.outcome}${said}` : "ended elsewhere");
    await new Promise((resolve) => (live.log ? live.log.end(resolve) : resolve(null)));
    this.live.delete(id(attempt));
  }

  /** The run's PR: one its branch already has, else the one it asked for, if it ended cleanly. */
  async #pr(live: Live, exit: Exit): Promise<number | null> {
    const { attempt } = live;
    try {
      const found = exit.unstarted ? null : await this.#findPr(attempt);
      if (found !== null || !cleanExit(live, exit)) return found;
      return await this.#openPr(live);
    } catch (error) {
      live.prError = `couldn't open its PR: ${message(error)}`;
      this.#write(live, live.prError);
      return null;
    }
  }

  /**
   * The PR open on the run's branch, if there is one in this repo (not a fork's, whose branch
   * could have the same name) opened by gh's own login, the engine.
   */
  async #findPr(attempt: Attempt): Promise<number | null> {
    const gh = forRepo(this.deps.gh, attempt.repo);
    const fields = "number,isCrossRepository,author";
    const args = ["pr", "list", "--head", attempt.branch, "--state", "all", "--json", fields];
    const found = JSON.parse(await gh(args)) as {
      number: number;
      isCrossRepository: boolean;
      author?: { login?: string };
    }[];
    const login = await this.login();
    const ours = found.find((pr) => !pr.isCrossRepository && pr.author?.login === login);
    return login ? (ours?.number ?? null) : null;
  }

  /**
   * Opens the PR the run asked for in its outbox (see prFiles): pushes its branch, then `gh pr
   * create` with its title and body, "Closes #N" added if the body lacks it. No labels, ever.
   * Null when it asked for none. Git runs in the checkout, never in the worktree, whose `.git`
   * file the worker could have pointed at a repository and config of its own; the push names
   * full refs, never forces, and runs no hooks. The body sent is recorded beside the log, out of
   * the worker's reach.
   */
  async #openPr(live: Live): Promise<number | null> {
    const { attempt } = live;
    const files = prFiles(attempt.log);
    const body = await readOutboxFile(files.body, PR_LIMITS.body);
    if (body === null) return null;
    const wrote = (await readOutboxFile(files.title, PR_LIMITS.title)) ?? "";
    const title = (wrote.split("\n")[0]?.trim() || live.title).slice(0, 256);
    const env = workerEnv(this.deps.env);
    const git = (...args: string[]) => run("git", ["-C", checkoutOf(attempt), ...args], env);
    const ref = `refs/heads/${attempt.branch}`;
    if (Number(await git("rev-list", "--count", `origin/HEAD..${ref}`)) === 0) {
      throw new Error("it asked for a PR but committed nothing");
    }
    const push = ["push", "--quiet", "--no-verify", "origin", `${ref}:${ref}`];
    await git("-c", "core.hooksPath=/dev/null", ...push);
    const sent = attempt.log.replace(/\.log$/, ".pr-body.md");
    const tail = closes(body, attempt.number) ? "" : `\n\nCloses #${attempt.number}\n`;
    await writeFile(sent, `${body.trimEnd()}${tail}`, { mode: 0o600 });
    const gh = forRepo(this.deps.gh, attempt.repo);
    await gh(["pr", "create", "--head", attempt.branch, "--title", title, "--body-file", sent]);
    this.#write(live, `opened its PR: ${title}`);
    return this.#findPr(attempt);
  }

  /**
   * Removes the run's worktree and git's folder for it, so nothing the worker left there is used
   * again; its branch stays. Only a worktree an engine made: never a folder that was there
   * before. By path, not with `git worktree remove`, which would trust the worktree's `gitdir`
   * file. git's folder is removed only if its `gitdir` still names this worktree. A failure is
   * logged.
   */
  async #removeWorktree(live: Live): Promise<void> {
    const { attempt } = live;
    if (!live.worktreeMade) return;
    try {
      const env = workerEnv(this.deps.env);
      const commonDir = ["-C", checkoutOf(attempt), "rev-parse", "--path-format=absolute"];
      const gitDir = (await run("git", [...commonDir, "--git-common-dir"], env)).trim();
      const adminDir = adminDirOf(gitDir, attempt);
      const gitdirFile = join(adminDir, "gitdir");
      const names = (await readOutboxFile(gitdirFile, 4096).catch(() => null)) ?? "";
      await rm(attempt.worktree, { recursive: true, force: true });
      if (names.trim() === join(attempt.worktree, ".git")) {
        await rm(adminDir, { recursive: true, force: true });
      }
    } catch (error) {
      this.#write(live, `couldn't remove its worktree: ${message(error)}`);
    }
  }

  /**
   * Appends the run's ledger row, priced from its transcript, and answers its dollars. A run with
   * no transcript or no usage (claude never got going) gets no row, as `pnpm ledger record` does.
   */
  async #ledger(live: Live, pr: number | null): Promise<number> {
    const { attempt } = live;
    try {
      const transcript = await findTranscript(this.deps.claudeProjects, attempt.session);
      if (!transcript) throw new Error(`no transcript for session ${attempt.session}`);
      const used = await claudeCodeReader(this.deps.claudeProjects).read({ transcript });
      const ticket = this.#withStore((store) => store.ticket(attempt.repo, attempt.number));
      const ended = this.#now();
      const row: AttemptRow = {
        v: SCHEMA_VERSION,
        kind: "attempt",
        recorded_at: ended.toISOString(),
        ticket: attempt.number,
        pr,
        type: ticket?.type ?? null,
        risk: ticket?.risk ?? null,
        size: ticket?.size ?? null,
        agent: attempt.agent,
        models: used.models,
        effort: used.effort.length ? used.effort : [attempt.effort],
        tokens: used.tokens,
        usd: costUsd(await this.#prices(), used.byModel),
        started_at: attempt.started_at,
        ended_at: ended.toISOString(),
        wall_clock_s: (ended.getTime() - Date.parse(attempt.started_at)) / 1000,
        outcome: pr ? "open" : "failed",
        review_minutes: null,
        sessions: used.sessions,
      };
      await appendLine(this.deps.ledgerFile, row);
      this.#write(live, `ledger: $${row.usd.toFixed(2)}, ${row.models.join(", ")}`);
      return row.usd;
    } catch (error) {
      this.#write(live, `no ledger row: ${message(error)}`);
      return live.usd;
    }
  }

  /**
   * Moves the ticket of an attempt that just ended, if it is still `running`: to `in_review`
   * with a PR; otherwise to a route waiting for approval again (high effort after a counted
   * failure), or to the user once failures reach `max_failed_attempts`, labelling the issue
   * `status:needs-user`.
   */
  async #settle(attempt: Attempt, end: Verdict & { pr: number | null }) {
    const [limits, input] = await Promise.all([
      readRunLimits(this.deps.registryFile),
      routingInput(this.deps.registryFile, this.deps.settingsFile),
    ]);
    const now = this.#now();
    const label = this.#withStore((store) =>
      store.transaction(() => {
        const ticket = store.routedTicket(attempt.repo, attempt.number);
        if (ticket?.state !== "running") return false;
        return nextState(store, ticket, attempt, end, { limits, input, now });
      }),
    );
    if (!label) return;
    const gh = forRepo(this.deps.gh, attempt.repo);
    await gh(["issue", "edit", String(attempt.number), "--add-label", NEEDS_USER_LABEL]).catch(
      (error: Error) => console.error(`Couldn't label #${attempt.number}: ${error.message}`),
    );
  }

  /**
   * After an engine start: takes over the open attempts whose owner engine is gone (its pid no
   * longer runs, or runs a process that started at another time). Attempts of an engine still
   * running, this one included, are left alone. A run taken over is stopped, with its process
   * tree, if its worker still runs (its command line carries the session id, so a reused pid is
   * never killed), then recorded as orphaned. Answers how many it took over.
   */
  async recover(open = this.openAttempts()): Promise<number> {
    let taken = 0;
    for (const attempt of open) {
      if (await ownerRuns(attempt)) continue;
      taken += 1;
      if (attempt.pid && (await isWorker(attempt.pid, attempt.session))) {
        await this.#reap(attempt.pid);
      }
      const live: Live = {
        ...this.#newLive(attempt, ""),
        usd: attempt.usd,
        started: Date.parse(attempt.started_at),
        stopped: { outcome: "orphaned", why: "the engine stopped or restarted mid-run" },
        // A worker started, so its engine had made the worktree.
        worktreeMade: attempt.pid !== null,
      };
      await this.#openLog(live);
      await this.#end(live, {});
    }
    return taken;
  }

  /** Every attempt the store has as not yet ended. */
  openAttempts(): Attempt[] {
    return this.#withStore((store) => store.openAttempts());
  }

  /** SIGTERM to the worker's tree, SIGKILL to what outlives the grace period. */
  async #reap(pid: number): Promise<void> {
    const tree = [pid, ...(await descendants(pid))];
    signal(tree, "SIGTERM", tree);
    const deadline = Date.now() + this.#timing.graceMs;
    while (tree.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    signal(tree, "SIGKILL", tree);
  }
}

/** Whether `pid` is still the worker of this session: its command line names the session id. */
async function isWorker(pid: number, session: string): Promise<boolean> {
  const command = await run("ps", ["-o", "command=", "-p", String(pid)], process.env).catch(
    () => "",
  );
  return command.includes(session);
}

interface Verdict {
  outcome: RunOutcome;
  reason: string | null;
}

/** Whether claude finished on its own and well: the only end after which a PR is opened. */
const cleanExit = (live: Live, exit: Exit) =>
  !live.stopped && !exit.unstarted && exit.code === 0 && !live.result?.is_error;

/** How a run ended, and why, from how it exited, what it reported and whether it has a PR. */
function judge(live: Live, exit: Exit, pr: number | null): Verdict {
  const actions = deniedActions(live.result, live.denials);
  const denied = actions.length ? `denied: ${actions.join("; ")}` : "";
  const why = (main: string) => [main, denied].filter(Boolean).join("; ") || null;
  if (exit.unstarted) return { outcome: "unstarted", reason: why(exit.unstarted) };
  if (live.stopped) return { outcome: live.stopped.outcome, reason: why(live.stopped.why) };
  if (live.result?.is_error) {
    return { outcome: "failed", reason: why(`the run ended in an error (${live.result.subtype})`) };
  }
  if (exit.code !== 0) {
    return { outcome: "failed", reason: why(`claude exited with ${exit.code ?? exit.signal}`) };
  }
  if (pr === null) {
    return { outcome: "failed", reason: why(live.prError ?? "it ended without asking for a PR") };
  }
  return { outcome: "pr", reason: why("") };
}

interface Context {
  limits: RunLimits;
  input: Awaited<ReturnType<typeof routingInput>>;
  now: Date;
}

/** Moves a ticket whose run just ended; answers whether the issue needs the needs-user label. */
function nextState(
  store: TicketStore,
  ticket: RoutedTicket,
  attempt: Attempt,
  end: Verdict & { pr: number | null },
  { limits, input, now }: Context,
): boolean {
  const { repo, number } = ticket;
  if (end.outcome === "pr" || end.pr !== null) {
    // A PR is there to review, however the run ended.
    store.setState(repo, number, "in_review", now);
    return false;
  }
  const failures = store.failedAttempts(repo, number);
  const what = `attempt ${attempt.attempt} ${end.outcome}: ${end.reason ?? "no reason given"}`;
  const routed_at = now.toISOString();
  if (failures >= limits.max_failed_attempts) {
    const reason = `${failures} failed attempts, the most before it comes back to you; ${what}`;
    const none = { agent: null, model: null, effort: null, minutes: null, usd: null };
    store.setRoute(repo, number, { ...none, reason, routed_at });
    store.setState(repo, number, "needs_user", now);
    return true;
  }
  // High effort after a failure that counts; an orphaned or unstarted run wasn't the worker's.
  const decision = decideRoute(ticket, input, failures > 0);
  const reason = `retry after ${what}; ${decision.route.reason}`;
  store.setRoute(repo, number, { ...decision.route, reason, routed_at });
  store.setState(repo, number, decision.state, now);
  return false;
}
