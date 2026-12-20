// The benchmark harness (docs/plans/benchmark-v1.md, "Procedure"): each (case, repeat) is a block,
// run in an order shuffled from a recorded seed. A block runs both arms at once, which one starts
// first shuffled too. Each arm gets up to `max_failed_attempts` attempts on the ticket (a retry
// only after a run that failed by what the pipeline itself sees: no clean end, no commit, or no
// PR asked for), within the ticket's caps. Every attempt appends a ledger row to the run's own
// ledger and an `attempt` line to its results.jsonl.
//
// The run cap is never overspent by what's scheduled: a block starts only when the cap less what
// is spent and what running attempts may still spend covers both arms' first attempts at their
// full caps, and a retry only when it covers the retry's. So it stops scheduling once the cap is
// reached, and finishes what is running.
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeTemp, runTemp } from "../conductor/claude-worker.ts";
import { discard } from "../conductor/isolation.ts";
import type { RoutingInput } from "../conductor/route.ts";
import { claudeCodeReader, findTranscript } from "../ledger/claude-code.ts";
import { type AttemptRow, appendLine, SCHEMA_VERSION } from "../ledger/ledger.ts";
import type { PriceTable } from "../ledger/prices.ts";
import { effortFor, RUN_ARMS, type TicketCaps, ticketCaps } from "./arms.ts";
import { attemptPaths, type Ran, runAttempt, STOPPED, TIMING, type Timing } from "./attempt.ts";
import { Exporter } from "./export.ts";
import type { GoldenCase } from "./golden.ts";
import { grade } from "./grade.ts";
import type { GradeSandbox } from "./grade-sandbox.ts";
import { type Graded, gradeAttempt } from "./grading.ts";
import {
  type Arm,
  type AttemptKey,
  type AttemptResult,
  type ErrorResult,
  measureAttempt,
  RESULTS_VERSION,
  type SkipCause,
  type SkipResult,
  type Verdict,
} from "./results.ts";
import { seededRandom, shuffle } from "./stats.ts";

export const DEFAULTS = { repeats: 3, capUsd: 600, concurrency: 2 };

/** The model both arms run, pinned (the plan's "held equal"). */
export const PINNED_MODEL = "claude-opus-5-5";

export interface HarnessOptions {
  /** The checkout the cases' base commits are fetched from, read only. */
  repo: string;
  /** The repo on GitHub the cases came from (`owner/name`), for the leak scan. */
  slug: string;
  cases: GoldenCase[];
  /** The run's own folder: results, ledger, clones and logs. */
  runDir: string;
  runId: string;
  repeats: number;
  capUsd: number;
  /** How many blocks run at once (each runs two attempts at a time). */
  concurrency: number;
  seed: number;
  model: string;
  routing: RoutingInput;
  hardMultiplier: number;
  /** Attempts per arm on a ticket: the first, then retries. */
  maxAttempts: number;
  prices: PriceTable;
  /** The environment workers start from; it must carry CLAUDE_CODE_OAUTH_TOKEN. */
  env: NodeJS.ProcessEnv;
  claude: string;
  claudeVersion: string;
  /** The live engine's files (~/.istack): the sandbox denies them. */
  liveFiles: string[];
  /** Lower caps per attempt than the ticket's, e.g. for a smoke run. */
  attemptCaps?: { minutes?: number; usd?: number };
  pnpm?: (checkout: string) => Promise<string[]>;
  /** Where grading runs the attempt's code (grade-sandbox.ts). */
  gradeSandbox: GradeSandbox;
  /** Stops the run: running attempts are stopped, recorded and graded; nothing new starts. */
  signal?: AbortSignal;
  /** The isolated reviewer's verdict; until it exists every attempt is "unknown". */
  judge?: (ran: Ran, graded: Graded) => Promise<Verdict>;
  timing?: Timing;
  say?: (line: string) => void;
  /** Where the run's records are copied as they are written; attempts' sandboxes hide it. */
  exportDir?: string;
}

export interface RunSummary {
  runDir: string;
  results: AttemptResult[];
  spentUsd: number;
  /** Blocks never started because the run cap couldn't cover them. */
  unscheduled: number;
  skipped: string[];
}

type Block = { golden: GoldenCase; repeat: number; caps: TicketCaps };

const nameOf = (key: AttemptKey) => `${key.case} ${key.arm} r${key.repeat} a${key.attempt}`;

/** Why an attempt's checks say nothing about its arm, in words, or null when they do. */
function harnessError(ran: Ran, graded: Graded, usd: number): string | null {
  if (graded.harness) return `grading: ${graded.error?.split("\n")[0]}`;
  if (ran.reason?.startsWith(STOPPED)) return STOPPED;
  if (ran.apiFailure) return `claude was cut off by ${ran.apiFailure}`;
  // Claude Code failed before any answer was billed: a refused login or no network, say.
  return !ran.clean && usd === 0 ? `claude never got going: ${ran.reason}` : null;
}

/** The checks and dollars of a graded attempt, for the run's output. */
function checksLine(graded: Graded, result: AttemptResult): string {
  const grading = graded.error ? `; grading: ${graded.error.split("\n")[0]}` : "";
  const leak = graded.leak ? `; VOID, it named ${graded.leak}` : "";
  const checks = `hidden ${graded.hidden_tests}, suite ${graded.suite}, guard ${graded.guard}`;
  return `${checks}, $${result.usd.toFixed(2)}${leak}${grading}`;
}

/** Runs the benchmark and answers what it did. */
export async function runBenchmark(options: HarnessOptions): Promise<RunSummary> {
  if (!options.env.CLAUDE_CODE_OAUTH_TOKEN) {
    throw new Error(
      "CLAUDE_CODE_OAUTH_TOKEN isn't set. Each attempt gets a clean Claude config, so it can't use your login: run `claude setup-token` and export the token it prints.",
    );
  }
  return new Harness(options).run();
}

class Harness {
  readonly o: HarnessOptions;
  readonly results: AttemptResult[] = [];
  readonly random: () => number;
  spent = 0;
  /** The session ids of attempts that are running or about to. */
  readonly sessions = new Set<string>();
  /** What running attempts may still spend: their caps. */
  reserved = 0;
  unscheduled = 0;
  readonly exporter?: Exporter;

  constructor(options: HarnessOptions) {
    this.o = options;
    if (options.exportDir) this.exporter = new Exporter(options.runDir, options.exportDir);
    this.random = seededRandom(options.seed);
  }

  get file() {
    return {
      results: join(this.o.runDir, "results.jsonl"),
      ledger: join(this.o.runDir, "ledger.jsonl"),
      run: join(this.o.runDir, "run.json"),
    };
  }

  say(line: string) {
    this.o.say?.(line);
  }

  /** An attempt's caps: what the ticket has left, lowered to `attemptCaps` when given. */
  attemptCaps(caps: { minutes: number; usd: number }) {
    const over = this.o.attemptCaps ?? {};
    return {
      minutes: Math.min(caps.minutes, over.minutes ?? Number.POSITIVE_INFINITY),
      usd: Math.min(caps.usd, over.usd ?? Number.POSITIVE_INFINITY),
    };
  }

  /** Takes `usd` from what the cap has left, if it covers it. */
  reserve(usd: number): boolean {
    if (this.spent + this.reserved + usd > this.o.capUsd) return false;
    this.reserved += usd;
    return true;
  }

  async run(): Promise<RunSummary> {
    const { o } = this;
    await mkdir(o.runDir, { recursive: true, mode: 0o700 });
    const skipped: string[] = [];
    const blocks: Block[] = [];
    for (const golden of o.cases) {
      const caps = ticketCaps(golden, o.routing, o.hardMultiplier);
      if (!caps) skipped.push(`${golden.id}: its size ${golden.size} has no budget`);
      else
        for (let repeat = 1; repeat <= o.repeats; repeat++) blocks.push({ golden, repeat, caps });
    }
    const order = shuffle(blocks, this.random);
    await writeFile(this.file.run, `${JSON.stringify(this.record(order, skipped), null, 2)}\n`);
    // Made now: on Linux an attempt's sandbox would put a placeholder of its own where a file it
    // denies doesn't exist, and take it away again while the harness writes there.
    for (const file of [this.file.results, this.file.ledger]) await writeFile(file, "");
    await this.exporter?.records();
    let next = 0;
    const lane = async () => {
      while (next < order.length && !o.signal?.aborted) {
        const block = order[next++] as Block;
        const first = this.attemptCaps(block.caps).usd;
        if (!this.reserve(first * RUN_ARMS.length)) {
          this.unscheduled += 1;
          continue;
        }
        await this.block(block, first);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, o.concurrency) }, lane));
    return {
      runDir: o.runDir,
      results: this.results,
      spentUsd: this.spent,
      unscheduled: this.unscheduled,
      skipped,
    };
  }

  /** What the run was, for its report: seed, order, caps, model and Claude Code's version. */
  record(order: Block[], skipped: string[]) {
    const { o } = this;
    return {
      run: o.runId,
      seed: o.seed,
      model: o.model,
      claude_version: o.claudeVersion,
      repeats: o.repeats,
      cap_usd: o.capUsd,
      attempt_caps: o.attemptCaps ?? null,
      concurrency: o.concurrency,
      max_attempts: o.maxAttempts,
      order: order.map(({ golden, repeat }) => `${golden.id} r${repeat}`),
      skipped,
    };
  }

  /** A new session id, live from now until its attempt ends: other attempts' sandboxes deny its temp. */
  newSession(): string {
    const session = randomUUID();
    this.sessions.add(session);
    return session;
  }

  /**
   * Both arms of a block at once, in a shuffled start order; `first` is already reserved per arm.
   * Both sessions exist before either starts, so each sandbox denies the other's temp folder.
   */
  async block(block: Block, first: number) {
    const arms = shuffle(RUN_ARMS, this.random);
    this.say(`${block.golden.id} r${block.repeat}: ${arms.join(" and ")}`);
    const sessions = arms.map(() => this.newSession());
    await Promise.all(arms.map((arm, i) => this.arm(block, arm, first, sessions[i] as string)));
  }

  /** One arm's attempts on the ticket, the retry within what the first left of its caps. */
  async arm(block: Block, arm: Arm, firstUsd: number, firstSession: string) {
    let left = { minutes: block.caps.minutes, usd: block.caps.usd };
    let previous: string | null = null;
    for (let attempt = 1; attempt <= this.o.maxAttempts; attempt++) {
      const caps = this.attemptCaps(left);
      const key = { case: block.golden.id, arm, repeat: block.repeat, attempt };
      if (attempt > 1 && !(await this.mayRetry(key, caps))) return;
      const reservedUsd = attempt === 1 ? firstUsd : caps.usd;
      const session = attempt === 1 ? firstSession : this.newSession();
      const done = await this.attempt(block, key, caps, previous, session).finally(() => {
        this.reserved -= reservedUsd;
        this.sessions.delete(session);
      });
      this.spent += done.usd;
      if (done.ok) return;
      previous = done.reason;
      left = { usd: left.usd - done.usd, minutes: left.minutes - done.minutes };
    }
  }

  /** Why a retry may not start, or null when it may; its caps are then reserved. */
  refuseRetry(caps: { minutes: number; usd: number }): { cause: SkipCause; reason: string } | null {
    if (this.o.signal?.aborted) return { cause: "stopped", reason: STOPPED };
    if (caps.usd <= 0 || caps.minutes <= 0) {
      const spent = caps.usd <= 0 ? "dollars" : "minutes";
      return { cause: "ticket-caps", reason: `its attempts spent the ticket's ${spent}` };
    }
    const left = this.o.capUsd - this.spent - this.reserved;
    if (this.reserve(caps.usd)) return null;
    const reason = `the run's $${this.o.capUsd.toFixed(2)} cap has $${left.toFixed(2)} free, and the retry may spend $${caps.usd.toFixed(2)}`;
    return { cause: "run-cap", reason };
  }

  /** Copies records out; once attempts have run, a failed copy is said, never a reason to stop. */
  async export(copy: (exporter: Exporter) => Promise<void>) {
    if (!this.exporter) return;
    await copy(this.exporter).catch((error: Error) =>
      this.say(`couldn't copy the run's records out: ${error.message}`),
    );
  }

  /** Whether a retry may start, its caps then reserved; one that may not is recorded with why. */
  async mayRetry(key: AttemptKey, caps: { minutes: number; usd: number }): Promise<boolean> {
    const why = this.refuseRetry(caps);
    if (!why) return true;
    this.say(`${nameOf(key)}: no retry, ${why.reason}`);
    const line: SkipResult = { ...this.lineHead(key), kind: "skip", ...why };
    await appendLine(this.file.results, line);
    await this.export((exporter) => exporter.records());
    return false;
  }

  lineHead(key: AttemptKey) {
    const v: typeof RESULTS_VERSION = RESULTS_VERSION;
    return { v, recorded_at: new Date().toISOString(), run: this.o.runId, ...key };
  }

  /** Runs, grades, records and cleans up one attempt; answers what the next one needs. */
  async attempt(
    block: Block,
    key: AttemptKey,
    caps: { minutes: number; usd: number },
    previous: string | null,
    session: string,
  ) {
    const { o } = this;
    const { golden } = block;
    const ran = await this.launch(golden, key, caps, previous, session);
    // Nothing ran, so nothing was spent: the harness's own failure, not the arm's.
    if (!ran) return { ok: true, usd: 0, minutes: 0, reason: null };
    const graded = await gradeAttempt({
      ran,
      golden,
      repo: o.repo,
      slug: o.slug,
      runDir: o.runDir,
      env: o.env,
      sandbox: o.gradeSandbox,
      signal: o.signal,
      pnpm: o.pnpm,
    });
    const verdict = (await o.judge?.(ran, graded)) ?? "unknown";
    const usage = await this.usage(ran);
    const result = this.resultLine(key, ran, graded, verdict, usage);
    await appendLine(this.file.ledger, this.ledgerRow(golden, ran, graded, usage));
    await appendLine(this.file.results, result);
    this.results.push(result);
    await this.cleanUp(ran);
    await this.export((exporter) => exporter.attempt(ran.paths));
    const ok = ran.clean && ran.askedPr && graded.commits > 0;
    const reason =
      ran.reason ?? (graded.commits === 0 ? "it committed nothing" : "it asked for no PR");
    this.say(`${nameOf(key)}: ${ok ? "asked for a PR" : reason}; ${checksLine(graded, result)}`);
    const minutes = (ran.ended.getTime() - ran.started.getTime()) / (o.timing ?? TIMING).minuteMs;
    return { ok, usd: result.usd, minutes, reason };
  }

  /** The attempt's claude, run to its end; null (and nothing left behind) if it couldn't start. */
  async launch(
    golden: GoldenCase,
    key: AttemptKey,
    caps: { minutes: number; usd: number },
    previous: string | null,
    session: string,
  ): Promise<Ran | null> {
    const { o } = this;
    const others = [...this.sessions].filter((one) => one !== session).map(claudeTemp);
    const { effort } = effortFor(key.arm, golden, o.routing, key.attempt > 1);
    const input = {
      key,
      golden,
      repo: o.repo,
      runDir: o.runDir,
      model: o.model,
      effort,
      caps,
      hardMultiplier: o.hardMultiplier,
      previous,
      env: o.env,
      claude: o.claude,
      engineFiles: [
        ...Object.values(this.file),
        join(o.runDir, "grade"),
        ...(o.exportDir ? [o.exportDir] : []),
        ...o.liveFiles,
        ...others,
      ],
      prices: o.prices,
      timing: o.timing ?? TIMING,
      session,
      signal: o.signal,
    };
    try {
      return await runAttempt(input, key.arm);
    } catch (error) {
      const reason = `couldn't start: ${(error as Error).message}`;
      this.say(`${nameOf(key)}: ${reason}`);
      const line: ErrorResult = { ...this.lineHead(key), kind: "error", reason };
      await appendLine(this.file.results, line);
      await this.export((exporter) => exporter.records());
      const paths = attemptPaths(o.runDir, key);
      const left = [paths.clone, paths.mirrors, runTemp(paths.log), claudeTemp(session)];
      for (const dir of left) await rm(dir, { recursive: true, force: true });
      return null;
    }
  }

  /** Tokens and dollars from the attempt's transcript, the ledger's way; the stream's if it has none. */
  async usage(ran: Ran) {
    const projects = join(ran.paths.config, "projects");
    const transcript = await findTranscript(projects, ran.attempt.session);
    if (transcript) {
      try {
        return await measureAttempt(claudeCodeReader(projects), this.o.prices, { transcript });
      } catch {
        // priced from the stream below
      }
    }
    const tokens = { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
    return { usd: ran.liveUsd, tokens, models: [], effort: [], sessions: [ran.attempt.session] };
  }

  resultLine(
    key: AttemptKey,
    ran: Ran,
    graded: Graded,
    verdict: Verdict,
    usage: Awaited<ReturnType<Harness["usage"]>>,
  ): AttemptResult {
    const checks = {
      hidden_tests: graded.hidden_tests,
      suite: graded.suite,
      guard: graded.guard,
      leak: graded.leak !== null,
      verdict,
    };
    const failure = harnessError(ran, graded, usage.usd);
    return {
      ...this.lineHead(key),
      kind: "attempt",
      ...checks,
      resolved: grade(checks),
      usd: usage.usd,
      tokens: usage.tokens,
      wall_clock_s: (ran.ended.getTime() - ran.started.getTime()) / 1000,
      sessions: usage.sessions.length ? usage.sessions : [ran.attempt.session],
      diff: graded.commits > 0 ? `attempts/${ran.paths.name}.diff` : null,
      review_minutes: null,
      user_verdict: null,
      grading: `grade/${ran.paths.name}.log`,
      ...(failure ? { harness_error: failure } : {}),
    };
  }

  ledgerRow(
    golden: GoldenCase,
    ran: Ran,
    graded: Graded,
    usage: Awaited<ReturnType<Harness["usage"]>>,
  ): AttemptRow {
    const known = (value: string) => (value === "unlabelled" ? null : value);
    return {
      v: SCHEMA_VERSION,
      kind: "attempt",
      recorded_at: new Date().toISOString(),
      ticket: null,
      pr: null,
      type: known(golden.type),
      risk: known(golden.risk),
      size: known(golden.size),
      agent: ran.attempt.agent,
      models: usage.models.length ? usage.models : [this.o.model],
      effort: usage.effort,
      tokens: usage.tokens,
      usd: usage.usd,
      started_at: ran.started.toISOString(),
      ended_at: ran.ended.toISOString(),
      wall_clock_s: (ran.ended.getTime() - ran.started.getTime()) / 1000,
      outcome: ran.askedPr && graded.commits > 0 ? "open" : "failed",
      review_minutes: null,
      sessions: usage.sessions.length ? usage.sessions : [ran.attempt.session],
    };
  }

  /** The clone and both temp folders (by path, under the run's `work/` only), and the grading repo. */
  async cleanUp(ran: Ran) {
    const places = { mirrorsDir: ran.paths.mirrors, workDir: join(this.o.runDir, "work") };
    const left = await discard(places, ran.attempt, this.o.env);
    if (left) this.say(`couldn't remove ${ran.paths.name}'s clone: ${left}`);
    await rm(ran.paths.mirrors, { recursive: true, force: true });
  }
}
