// The run supervisor: starts a claimed run (worktree, brief, headless claude), streams its output
// to the run's log, stops it past its hard budget, and when it ends records the attempt, a ledger
// row and where the ticket goes next. Recovers runs a stopped engine left behind. Each run is
// its own process group, so a kill takes its child processes too. See docs/architecture.md.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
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
  type StreamEvent,
  workerEnv,
} from "./claude-worker.ts";
import { decideRoute, routingInput } from "./route.ts";
import { type AttemptKey, openStore, type TicketStore } from "./store.ts";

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
  /** gh for any repo; every call names the attempt's repo with `-R`. */
  gh: Gh;
  /** The environment the worker starts from (see workerEnv). */
  env: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Shorter in tests: a budget minute, the budget check, and SIGTERM's grace before SIGKILL. */
  timing?: { minuteMs: number; tickMs: number; graceMs: number };
}

const TIMING = { minuteMs: 60_000, tickMs: 5_000, graceMs: 10_000 };

/** What the supervisor learns about a run while it goes. */
interface Live {
  attempt: Attempt;
  child?: ChildProcess;
  log: WriteStream;
  totals: Totals;
  usd: number;
  /** `hard_multiplier` when the run started. */
  hard: number;
  denials: string[];
  result?: StreamEvent;
  /** Why the supervisor stopped it, if it did. */
  stopped?: { outcome: Extract<RunOutcome, "killed" | "orphaned">; why: string };
  started: number;
}

const keyOf = ({ repo, number, attempt }: Attempt): AttemptKey => ({ repo, number, attempt });
const id = (attempt: Attempt) => `${attempt.repo}#${attempt.number}/${attempt.attempt}`;

/** Signals a run's whole process group; a group that is already gone is fine. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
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

/** The repo's `pnpm` script names in the worktree, which the worker may run. */
async function scriptsIn(worktree: string): Promise<string[]> {
  const text = await readFile(`${worktree}/package.json`, "utf8").catch(() => "{}");
  const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
  return Object.keys(scripts).filter((name) => /^[\w:.-]+$/.test(name));
}

export class Runner {
  readonly deps: RunnerDeps;
  readonly live = new Map<string, Live>();
  readonly #ended = new Set<Promise<void>>();
  #priceTable?: Promise<PriceTable>;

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

  /** Resolves once every run this Runner started has ended and been recorded. */
  async idle(): Promise<void> {
    while (this.#ended.size > 0) await Promise.all([...this.#ended]);
  }

  /**
   * Starts a claimed attempt: its worktree, its brief, then claude. Resolves once claude is
   * running, or once a run that couldn't start has been recorded as failed.
   */
  async start(attempt: Attempt, ticket: RoutedTicket, body: string): Promise<void> {
    await mkdir(dirname(attempt.log), { recursive: true });
    const live: Live = {
      attempt,
      log: createWriteStream(attempt.log, { flags: "a" }),
      totals: new Totals(),
      usd: 0,
      hard: (await readRunLimits(this.deps.registryFile)).hard_multiplier,
      denials: [],
      started: Date.now(),
    };
    this.live.set(id(attempt), live);
    let child: ChildProcess;
    try {
      child = await this.#launch(live, ticket, body);
    } catch (error) {
      await this.#track(this.#end(live, { why: `couldn't start: ${(error as Error).message}` }));
      return;
    }
    this.#track(new Promise((resolve) => this.#watch(live, child, resolve)));
  }

  #track(ending: Promise<void>): Promise<void> {
    this.#ended.add(ending);
    return ending.finally(() => this.#ended.delete(ending));
  }

  async #launch(live: Live, ticket: RoutedTicket, body: string): Promise<ChildProcess> {
    const { attempt } = live;
    const env = workerEnv(this.deps.env);
    await this.#worktree(attempt, env);
    const scripts = await scriptsIn(attempt.worktree);
    const agents = await readFile(`${attempt.worktree}/AGENTS.md`, "utf8").catch(() => null);
    const { hard } = live;
    const { title } = ticket;
    const brief = buildBrief({ attempt, title, body, agents, hardMultiplier: hard, scripts });
    await writeFile(attempt.log.replace(/\.log$/, ".brief.md"), brief);
    await mkdir(outbox(attempt.log), { recursive: true });
    const args = claudeArgs(attempt, attempt.usd_budget * hard, scripts);
    this.#write(live, `run ${id(attempt)}: claude in ${attempt.worktree} on ${attempt.branch}`);
    const child = spawn("claude", args, { cwd: attempt.worktree, env, detached: true });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.stdin?.end(brief);
    live.child = child;
    this.#withStore((store) => store.setAttemptPid(keyOf(attempt), child.pid as number));
    return child;
  }

  /** A fresh worktree on the attempt's own branch, from the default branch when there is one. */
  async #worktree(attempt: Attempt, env: NodeJS.ProcessEnv): Promise<void> {
    const checkout = dirname(dirname(attempt.worktree));
    const git = (...args: string[]) => run("git", ["-C", checkout, ...args], env);
    let base = "HEAD";
    if ((await git("remote")).split("\n").includes("origin")) {
      await git("fetch", "--quiet", "origin");
      base = (await git("rev-parse", "--abbrev-ref", "origin/HEAD").catch(() => "HEAD")).trim();
    }
    await git("worktree", "add", "--no-track", "-b", attempt.branch, attempt.worktree, base);
  }

  #write(live: Live, ...lines: string[]): void {
    for (const line of lines) live.log.write(`${line}\n`);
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
      this.#write(live, `can't count this message: ${(error as Error).message}`);
    }
    this.#prices().then((prices) => {
      try {
        live.usd = costUsd(prices, live.totals.byModel);
      } catch (error) {
        this.#write(live, `can't price this run yet: ${(error as Error).message}`);
      }
      this.#checkBudget(live);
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

  /** Stops a run: SIGTERM to its process group, then SIGKILL after the grace period. */
  stop(live: Live, outcome: "killed" | "orphaned", why: string): void {
    const pid = live.child?.pid;
    if (live.stopped || !pid) return;
    live.stopped = { outcome, why };
    this.#write(live, `stopping: ${why}`);
    signalGroup(pid, "SIGTERM");
    setTimeout(() => signalGroup(pid, "SIGKILL"), this.#timing.graceMs).unref();
  }

  /** Stops every run, as the engine shuts down; the next start records them as orphaned. */
  stopAll(): void {
    for (const live of this.live.values()) this.stop(live, "orphaned", "the engine stopped");
  }

  /** Records how the run ended, then moves the ticket on. */
  async #end(live: Live, exit: { code?: number | null; signal?: string | null; why?: string }) {
    const pid = live.child?.pid;
    if (pid) signalGroup(pid, "SIGTERM"); // anything it left running in its group
    const { attempt } = live;
    const pr = await this.#findPr(attempt).catch((error: Error) => {
      this.#write(live, `couldn't look for a PR: ${error.message}`);
      return null;
    });
    const verdict = judge(live, exit, pr);
    const usd = await this.#ledger(live, pr, verdict.outcome);
    await this.#settle(attempt, { ...verdict, pr, usd });
    this.#write(live, `ended: ${verdict.outcome}${verdict.reason ? ` (${verdict.reason})` : ""}`);
    await new Promise((resolve) => live.log.end(resolve));
    this.live.delete(id(attempt));
  }

  async #findPr(attempt: Attempt): Promise<number | null> {
    const gh = forRepo(this.deps.gh, attempt.repo);
    const args = ["pr", "list", "--head", attempt.branch, "--state", "all", "--json", "number"];
    const found = JSON.parse(await gh([...args, "--limit", "1"])) as { number: number }[];
    return found[0]?.number ?? null;
  }

  /**
   * Appends the run's ledger row, priced from its transcript, and answers its dollars. A run with
   * no transcript or no usage (claude never got going) gets no row, as `pnpm ledger record` does.
   */
  async #ledger(live: Live, pr: number | null, outcome: RunOutcome): Promise<number> {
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
        outcome: outcome === "pr" || pr ? "open" : "failed",
        review_minutes: null,
        sessions: used.sessions,
      };
      await appendLine(this.deps.ledgerFile, row);
      this.#write(live, `ledger: $${row.usd.toFixed(2)}, ${row.models.join(", ")}`);
      return row.usd;
    } catch (error) {
      this.#write(live, `no ledger row: ${(error as Error).message}`);
      return live.usd;
    }
  }

  /**
   * Ends the attempt and moves its ticket: to `in_review` with a PR; after a failure, to a retry
   * route (high effort) waiting for approval, or to the user once failures reach
   * `max_failed_attempts`, labelling the issue `status:needs-user`.
   */
  async #settle(attempt: Attempt, end: Verdict & { pr: number | null; usd: number }) {
    const [limits, input] = await Promise.all([
      readRunLimits(this.deps.registryFile),
      routingInput(this.deps.registryFile, this.deps.settingsFile),
    ]);
    const now = this.#now();
    const label = this.#withStore((store) =>
      store.transaction(() => {
        const ended = { ...end, ended_at: now.toISOString() };
        if (!store.endAttempt(keyOf(attempt), ended)) return false;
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
   * After an engine restart: every attempt still open is orphaned. Its worker, if it is still
   * running (its command line carries the attempt's session id, so a reused pid is never
   * killed), is stopped with its process group; then the attempt counts as failed.
   */
  async recover(open = this.openAttempts()): Promise<void> {
    for (const attempt of open) {
      if (attempt.pid && (await isWorker(attempt.pid, attempt.session))) {
        await this.#reap(attempt.pid);
      }
      const live: Live = {
        attempt,
        log: createWriteStream(attempt.log, { flags: "a" }),
        totals: new Totals(),
        usd: attempt.usd,
        hard: 1,
        denials: [],
        started: Date.parse(attempt.started_at),
        stopped: { outcome: "orphaned", why: "the engine stopped or restarted mid-run" },
      };
      await mkdir(dirname(attempt.log), { recursive: true });
      await this.#end(live, {});
    }
  }

  /** Every attempt the store has as not yet ended. */
  openAttempts(): Attempt[] {
    return this.#withStore((store) => store.openAttempts());
  }

  /** SIGTERM to the group, SIGKILL if it outlives the grace period. */
  async #reap(pid: number): Promise<void> {
    signalGroup(pid, "SIGTERM");
    const deadline = Date.now() + this.#timing.graceMs;
    while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    signalGroup(pid, "SIGKILL");
  }
}

/** Whether `pid` is still the worker of this session: its command line names the session id. */
async function isWorker(pid: number, session: string): Promise<boolean> {
  try {
    const command = await run("ps", ["-o", "command=", "-p", String(pid)], process.env);
    return command.includes(session);
  } catch {
    return false; // no such process
  }
}

interface Verdict {
  outcome: RunOutcome;
  reason: string | null;
}

/** How a run ended, and why, from how it exited, what it reported and whether it opened a PR. */
function judge(
  live: Live,
  exit: { code?: number | null; signal?: string | null; why?: string },
  pr: number | null,
): Verdict {
  const actions = deniedActions(live.result, live.denials);
  const denied = actions.length ? `denied: ${actions.join("; ")}` : "";
  const why = (main: string) => [main, denied].filter(Boolean).join("; ") || null;
  if (live.stopped) return { outcome: live.stopped.outcome, reason: why(live.stopped.why) };
  if (exit.why) return { outcome: "failed", reason: why(exit.why) };
  if (live.result?.is_error) {
    return { outcome: "failed", reason: why(`the run ended in an error (${live.result.subtype})`) };
  }
  if (exit.code !== 0) {
    return { outcome: "failed", reason: why(`claude exited with ${exit.code ?? exit.signal}`) };
  }
  if (pr === null) return { outcome: "failed", reason: why("it ended without opening a PR") };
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
  end: Verdict,
  { limits, input, now }: Context,
): boolean {
  const { repo, number } = ticket;
  if (end.outcome === "pr") {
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
  const decision = decideRoute(ticket, input, true);
  const reason = `retry after ${what}; ${decision.route.reason}`;
  store.setRoute(repo, number, { ...decision.route, reason, routed_at });
  store.setState(repo, number, decision.state, now);
  return false;
}
