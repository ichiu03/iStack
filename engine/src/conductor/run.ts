// The run supervisor: starts a claimed run through its agent's adapter (the worker port,
// worker.ts), writes the run's log, saves and stops it at the daily limit, and when it ends has the
// adapter clean up and report its PR, then records the attempt, a ledger row and where the ticket
// goes next. Takes over runs an engine that is gone left behind. See docs/architecture.md, "Runs".
import { randomUUID } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import { chmod, mkdir, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { rowOf } from "../alfred/correction-rows.ts";
import type { Attempt, PlanWords, RoutedTicket, RunOutcome, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { Hearing } from "../hearing.ts";
import { othersPlaces } from "../kept-places.ts";
import { type AttemptRow, appendRow, rowRepo, SCHEMA_VERSION } from "../ledger/ledger.ts";
import type { PriceTable } from "../ledger/prices.ts";
import { pstackHome, pstackInUse } from "../pstack/in-use.ts";
import { type RunLimits, readRepo } from "../registry.ts";
import { isOwnRepo, reposOf } from "../repos.ts";
import { roughHome } from "../rough/kept.ts";
import { forRun, namedIn } from "../rough/on-ticket.ts";
import { readCloud, readCloudKey } from "../settings.ts";
import { proofsFolder } from "../try/kept-pictures.ts";
import { isOutsideOn, isWrongNow } from "../wrong-with.ts";
import { afterLastLook, nextTry } from "./again.ts";
import { agentLine, readPlan } from "./agent-words.ts";
import { type BranchChange, NotTrivial } from "./branch-files.ts";
import { isOver } from "./clashes.ts";
import { CLONE_GONE, claudeCode, command, saving, startedAt } from "./claude-adapter.ts";
import { toolEnv } from "./claude-worker.ts";
import { cloudBeside, forgetOthers } from "./cloud-kept.ts";
import { endStray } from "./cloud-strays.ts";
import { type Conversations, conversationsBeside, conversationsIn } from "./conversations.ts";
import { takeDecisions } from "./decision-log.ts";
import type { KeptLog } from "./decision-rows.ts";
import { removeAll } from "./delete.ts";
import { type CloudRoom, goingLimit, limitsNow, moneyLimit, type Owner } from "./dispatch.ts";
import { disputeOf, noteDispute, usersToSettle } from "./dispute.ts";
import { NOT_SHOWN, showsFix, takenDir, takeShown } from "./evidence.ts";
import { type Evidence, evidenceOf } from "./evidence-kept.ts";
import { type Draft, handedText, MOST_DRAFTS, problemText, readDrafts } from "./handed-in.ts";
import { dropSavedRef, type IsolationPlaces, mirrorOf, savedRef } from "./isolation.ts";
import { CALLED_TRIVIAL, plainWhy, triesOf } from "./last-try.ts";
import { commitsLeft, filesLeft } from "./left-out.ts";
import {
  atLimit,
  type Halt,
  haltedRun,
  isHalt,
  QUIET_STOP,
  QUIET_TWICE,
  wentQuiet,
} from "./pause.ts";
import { takeBranch } from "./piece-github.ts";
import type { NotTaken } from "./piece-going.ts";
import { goingNews, shutFor } from "./piece-news.ts";
import { afterPieces, noteRetaken } from "./piece-next.ts";
import { savedOnLanded } from "./piece-take.ts";
import { handedParts, isNo, piecesNews, piecesOn } from "./piece-words.ts";
import { afterPlan, builtPlan, PLANNED } from "./plan.ts";
import { questionsNews } from "./question-brief.ts";
import type { Refused } from "./question-rows.ts";
import {
  endQuestions,
  endsAsking,
  hearAnswers,
  mayAsk,
  standing,
  takeQuestions,
} from "./questions.ts";
import { routingInput, toUser } from "./route.ts";
import { secretInPr } from "./secrets.ts";
import { keyOf, openStore, type TicketStore } from "./store.ts";
import { afterTaste, keepLeft, leftOf, picksOf, queuedTastes, readTastes } from "./taste.ts";
import type { Asked } from "./taste-rows.ts";
import { answered, trivialWhy, weighTrivial } from "./trivial.ts";
import { undoneFor } from "./undo-words.ts";
import { type Held, makeRoom, removeHeld, unsavedIn, unsavedInMirror } from "./unsaved.ts";
import {
  type BuiltPlan,
  type CloudPlaces,
  type Fix,
  type Handed,
  type Left,
  NoCloud,
  NothingRan,
  Outside,
  type PlanAgain,
  type Resume,
  type Said,
  type Saved,
  type SavedWork,
  Superseded,
  type WorkerAdapter,
  type WorkerContext,
  type WorkerOutcome,
  type WorkerRun,
  type WorkerUsage,
} from "./worker.ts";
import { WORKERS } from "./workers.ts";

export { prBody } from "./claude-adapter.ts";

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
  /** Where tickets' conversations are kept; beside the store by default. */
  conversations?: Conversations;
  /** Where what runs showed is kept; beside the store by default. */
  evidence?: Evidence;
  /** The environment the worker starts from (see workerEnv). */
  env: NodeJS.ProcessEnv;
  /** The engine's mirrors and its runs' clones (isolation.ts). */
  isolation: IsolationPlaces;
  /**
   * Whether Claude Code's Bash sandbox can run here (see workerSettings). Workers run only in it:
   * without it, every dispatch is refused.
   */
  sandbox?: boolean;
  now?: () => Date;
  /**
   * The agents this engine can run, one adapter each (worker.ts); WORKERS by default. An agent
   * with none can't start a run.
   */
  adapters?: readonly WorkerAdapter[];
  /**
   * Shorter in tests: a minute of quiet, the look at what a run does and has spent, SIGTERM's grace before SIGKILL, and the
   * most the snapshot fetch from a run's clone may take, and the wait before asking gh again for
   * a PR to scan.
   */
  timing?: {
    minuteMs: number;
    tickMs: number;
    graceMs: number;
    fetchMs?: number;
    scanRetryMs?: number;
    /** How often what a run has committed is saved while it works. */
    saveMs?: number;
    /** How often what it hands in while it works is taken in, and what became of that told to it. */
    partsMs?: number;
    cloud?: CloudPlaces["timing"];
  };
}

const TIMING = {
  ...{ minuteMs: 60_000, tickMs: 1_000, graceMs: 10_000, fetchMs: 120_000, scanRetryMs: 1_000 },
  saveMs: 5 * 60_000,
  partsMs: 5_000,
};
/** How often a word that only a run's transcripts have is put on its log's time. */
const TOLD_MS = 60_000;
/** How often gh is asked for a run's PR to scan before the run fails for want of it. */
const SCAN_TRIES = 3;

/** How a run ends that was stopped: with its engine, by the user, or to go on later (pause.ts). */
type StopOutcome = Extract<RunOutcome, "orphaned" | "stopped" | "paused" | "quiet">;

/** What the supervisor learns about a run while it goes. */
interface Live {
  attempt: Attempt;
  /** The issue's title, for a PR with none of its own. */
  title: string;
  /** The run, through its agent's adapter, once there is one. */
  work?: WorkerRun;
  log?: WriteStream;
  usd: number;
  /** When something was last heard of it, and when that was last put on its log. */
  hearing: Hearing;
  told: number;
  /** What is wrong with the registry, as its log last said. */
  wrong?: string | undefined;
  /** It is being looked at now (#look). */
  looking?: boolean;
  /** It is stopped only to go on later, so all of its work is kept, a change of taste's too. */
  halted?: boolean;
  /** Its agent was started, so it may have cost something. */
  worked: boolean;
  /** Why the supervisor stopped it, if it did. */
  stopped?: { outcome: StopOutcome; why: string };
  /** It goes on without this engine: nothing of it is recorded here. */
  left?: boolean;
  /** Its work is being handed in: too late for the user to stop it. */
  handingIn?: boolean;
  /** Its latest save while it works, whose outcome the next one waits for. */
  saving?: Promise<unknown>;
  /** It is being recorded: its last save is part of that. */
  ending?: boolean;
  /** Settles once its end is recorded. */
  over: PromiseWithResolvers<void>;
  /** What looks like a secret in its PR, on GitHub already: told however the run ended. */
  secret?: string;
  /** Why the engine couldn't open the PR the run asked for. */
  prError?: string;
  /** That was something outside the run, such as the network (Outside). */
  outside?: boolean;
  /** Why its ticket can't be done as written, in the worker's words. */
  problem?: string;
  /** That it fixed a bug it never showed (NOT_SHOWN). */
  unshown?: string;
  /** The commit its PR stays at, once it handed in proof alone (WorkerContext.provedOnly). */
  provedAt?: string;
  /** Other problems it spotted. */
  drafts: Draft[];
  /** Questions of taste it answered itself. */
  tastes: Asked[];
  /** What of its file of questions was last read, and what it was last told of them, while it works. */
  heard?: { file: string | null; told: string; going?: Promise<void> | undefined };
  /** What it was last told of the parts it handed in while it works, and the look at them that is going. */
  parts?: { told: string; refused?: readonly NotTaken[]; going?: Promise<void> | undefined };
  /** It ended waiting for its small pull requests, or for the user's answer. */
  waits?: boolean;
  /** Its ticket waits for the user, and whether the rest is under way (endsAsking). */
  asks?: ReturnType<typeof endsAsking>;
  /** The work an earlier try left, for this one. */
  saved?: SavedWork;
  /** Its ticket's own branch, once small pull requests go there (WorkerContext.own). */
  own?: WorkerContext["own"];
  /** It handed in work for that branch, which is noted (WorkerRun.pieces). */
  handed?: boolean;
  /** What it asked that wasn't for the user, as last read. */
  notAsked: Refused[];
  /** When it last wrote its pull request's text (WorkerRun.wrote). */
  wrote?: number | null;
  /** The questions of taste already left on what its ticket's PR holds. */
  leftBefore?: Left[];
  /** What it changes its PR for, for a fix run. */
  fix?: Fix;
  /** The conversation it goes on with. */
  resume?: Resume;
  /** It is its ticket's last look, and how each try before it went. */
  look?: { tries: string[] };
  /** It only plans, from the plan before it, if there is one. */
  plan?: { before?: PlanAgain };
  /** The plan it handed in, or why there is none to show the user, and that it committed changes too. */
  planned?: { words: PlanWords | null; why?: string; committed: boolean };
  /** The plan it builds. */
  okayed?: BuiltPlan;
  /** What that look found, in its agent's words. */
  found?: string;
  /** It disputes what the check that it answers found; `only` once it handed in nothing else. */
  disputes?: "too" | "only";
  /** Why it says the whole change is trivial. */
  trivial?: string;
  /** iStack took that, so it was made without pstack; false when it isn't heard. */
  withoutPstack?: boolean;
  /** Why it has to be done again with pstack (NotTrivial). */
  refused?: string;
  /** Why a fix run's PR moved on without it (Superseded). */
  superseded?: string;
  /** Other repos' folders, which it may not read. */
  shut: string[];
}

/** How long a kept clone's work waits after it was tried again in vain: twice as long each time, up to the most. */
const SAVE_AGAIN_MS = 30_000;
const MOST_WAIT_MS = 60 * 60_000;

/** How a run ends that its engine's stop cut short. */
const ENGINE_STOPPED = { outcome: "orphaned", why: "the engine stopped" } as const;

const YOU_STOPPED = { outcome: "stopped", why: "you stopped it" } as const;

/** Why a run never started, if it didn't. */
interface Exit {
  unstarted?: string;
}

const isOf =
  ({ repo, number }: TicketKey) =>
  (one: TicketKey) =>
    one.repo === repo && one.number === number;

const id = (attempt: Attempt) => `${attempt.repo}#${attempt.number}/${attempt.attempt}`;
const message = (error: unknown) => (error as Error).message;

/**
 * When the process `pid` started, as `ps -o lstart` prints it in UTC and in no language's own way (so
 * engines with different time zones and languages agree); null when there is no such process, or ps
 * can't say.
 */
export async function processStart(pid: number): Promise<string | null> {
  const env = { ...process.env, TZ: "UTC", LC_ALL: "C" };
  const started = await command("ps", ["-o", "lstart=", "-p", String(pid)], env).catch(() => "");
  return started.trim() || null;
}

/** How processStart writes it: "Thu Dec 24 09:38:12 2026". */
const STARTED = /^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} [\d:]{8} \d{4}$/;

/** Whether a process has this pid, someone else's too. */
function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Whether the engine that owns an attempt (or a review) still runs: its pid runs a process that
 * started when the owner did. What can't be told counts as running while its pid runs: a start time never
 * known (""), one that `ps` wrote in the user's language, or `ps` not answering. So no live engine's runs
 * look orphaned, and nothing that is still used is deleted.
 */
export async function ownerRuns({
  owner_pid,
  owner_started,
}: Pick<Attempt, "owner_pid" | "owner_started">): Promise<boolean> {
  if (!isAlive(owner_pid)) return false;
  if (!STARTED.test(owner_started)) return true;
  const started = await processStart(owner_pid);
  return started === null || started === owner_started;
}

/** Logs and briefs hold the issue and the run's output: readable by the user only. */
async function privateDirs(log: string): Promise<void> {
  const repoDir = dirname(log);
  await mkdir(repoDir, { recursive: true, mode: 0o700 });
  for (const dir of [repoDir, dirname(repoDir), dirname(dirname(repoDir))]) await chmod(dir, 0o700);
}

export class Runner {
  readonly deps: RunnerDeps;
  readonly live = new Map<string, Live>();
  readonly #ended = new Set<Promise<void>>();
  #owner?: Promise<Owner>;
  /** Set once the engine shuts down: a run that reaches `start` after that never starts. */
  #stopping = false;
  readonly #trouble = new Map<string, string>();
  #login?: Promise<string | null>;
  #recovering: Promise<number> = Promise.resolve(0);
  /** The sessions of the runs it took over from an engine that is gone: its own to finish, should that fail. */
  readonly #taken = new Set<string>();
  #savingKept: Promise<void> = Promise.resolve();
  /** How often a kept clone's work was tried again in vain, and when it is due again. */
  readonly #tried = new Map<string, { times: number; due: number }>();

  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  /** Where tickets' conversations are kept. */
  get conversations(): Conversations {
    return this.deps.conversations ?? conversationsIn(conversationsBeside(this.deps.storeFile));
  }

  /** Where what runs showed is kept. */
  get evidence(): Evidence {
    return evidenceOf(this.deps);
  }

  /** Where what is asked of GitHub's machines is kept (cloud-kept.ts). */
  get #cloudFolder(): string {
    return cloudBeside(this.deps.storeFile);
  }

  /**
   * The room there is in the cloud for a repo's runs; undefined while the user has it off, and for any repo but
   * iStack's own, which is the only one with a key and a workflow for it.
   */
  async cloudRoom(repo: string): Promise<CloudRoom | undefined> {
    if (!(await isOwnRepo(repo))) return undefined;
    const { cloud, at_once } = await readCloud(this.deps.settingsFile);
    if (cloud === "off") return undefined;
    const agents = (this.deps.adapters ?? WORKERS).filter((one) => one.cloud);
    return { agents: agents.map((one) => one.agent), at_once };
  }

  /** The agents this engine can run: those with an adapter. */
  get agents(): string[] {
    return (this.deps.adapters ?? WORKERS).map((adapter) => adapter.agent);
  }

  get #timing(): NonNullable<RunnerDeps["timing"]> {
    return this.deps.timing ?? TIMING;
  }

  /** The time, by the clock it was given. */
  now(): Date {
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
    const over = Promise.withResolvers<void>();
    const { usd } = attempt; // a cloud run's is all it may cost from the start
    return {
      attempt,
      title,
      usd,
      hearing: new Hearing(),
      told: Date.now(),
      worked: false,
      over,
      drafts: [],
      tastes: [],
      notAsked: [],
      shut: [],
    };
  }

  /** Opens the run's log, private to the user. */
  async #openLog(live: Live): Promise<void> {
    await privateDirs(live.attempt.log);
    live.log = createWriteStream(live.attempt.log, { flags: "a", mode: 0o600 });
    live.log.on("error", (error) => console.error(`Run log ${live.attempt.log}: ${error.message}`));
  }

  /**
   * The run of `live` through its agent's adapter; throws when the agent has none, unless
   * `orphan`: a run an engine left behind whose agent no longer has an adapter is cleaned up as
   * a local run (Claude Code's: its worker stopped if its command line names the session, its
   * clone and temp folders removed, both only ever the engine's own). On GitHub's machines when the
   * store has it there.
   */
  #work(live: Live, body: string, orphan = false): WorkerRun {
    const { attempt } = live;
    const found = (this.deps.adapters ?? WORKERS).find((one) => one.agent === attempt.agent);
    const adapter = found ?? (orphan ? claudeCode : undefined);
    if (!adapter) throw new Error(`${attempt.agent} has no adapter`);
    const { deps } = this;
    const store = deps.storeFile;
    const timing = this.#timing;
    const context: WorkerContext = {
      attempt,
      title: live.title,
      body,
      fix: live.fix,
      saved: live.saved,
      left: live.leftBefore,
      asks: this.#withStore((s) => mayAsk(s, attempt) && !s.isCovered(attempt)),
      asked: this.#withStore((s) =>
        questionsNews(standing(s, attempt), mayAsk(s, attempt) ? s.refusedBefore(attempt) : []),
      ),
      resume: live.resume,
      resumed: (yes) => this.#withStore((s) => s.setResumed(attempt, yes)),
      pushing: (commit) =>
        this.#withStore((s) => s.keepOwnCommit(attempt, commit, attempt.attempt)),
      onlyDisputes: () => {
        if (live.disputes) live.disputes = "only";
        return live.disputes === "only";
      },
      weigh: (read) => this.#weigh(live, read),
      trivial: this.#withStore((s) => answered(s, attempt)),
      provedOnly: (head) => {
        live.provedAt = head;
      },
      look: live.look,
      own: live.own,
      undone: this.#withStore((s) => undoneFor(s, attempt)),
      plan: live.plan,
      okayed: live.okayed,
      moved: (pid) => this.#withStore((s) => s.setAttemptPid(keyOf(attempt), pid)),
      log: (...lines) => {
        live.hearing.heard();
        this.#write(live, ...lines);
      },
      spent: (usd) => {
        live.usd = usd;
      },
      corrected: () => this.#withStore((s) => s.corrections(attempt.repo).map(rowOf)),
      rough: (dir) =>
        forRun(
          roughHome(deps.settingsFile),
          this.#withStore((s) => namedIn(s, attempt.repo, body)),
          dir,
        ),
      pstack: (began) => pstackInUse(deps.storeFile, began),
      engineFiles: [
        deps.isolation.mirrorsDir,
        pstackHome(deps.storeFile),
        ...[store, `${store}-wal`, `${store}-shm`],
        deps.ledgerFile,
        deps.settingsFile,
        join(dirname(store), "checks"), // the fresh agent's checks, which no builder may see
        proofsFolder({ ticketsFile: store }), // nor what they pictured
        this.conversations.folder,
        this.evidence.folder,
        this.#cloudFolder,
      ],
      shut: live.shut,
      deps: {
        gh: deps.gh,
        env: deps.env,
        isolation: deps.isolation,
        claudeProjects: deps.claudeProjects,
        fetchMs: timing.fetchMs ?? TIMING.fetchMs,
        graceMs: timing.graceMs,
      },
      login: () => this.login(),
      prices: () => this.deps.prices(),
    };
    live.work = this.#isInCloud(attempt) ? this.#cloudWork(adapter, context) : adapter.run(context);
    return live.work;
  }

  #isInCloud(attempt: Attempt): boolean {
    return this.#withStore((store) => store.cloudRun(attempt)) !== undefined;
  }

  #cloudWork(adapter: WorkerAdapter, context: WorkerContext): WorkerRun {
    const { attempt } = context;
    if (!adapter.cloud) throw new Error(`${attempt.agent} can't run in the cloud`);
    const cloud: CloudPlaces = {
      folder: this.#cloudFolder,
      state: (state) => this.#withStore((s) => s.setCloudState(attempt, state)),
      estimate: (usd) => this.#withStore((s) => s.setCloudEstimate(attempt, usd)),
      timing: this.#timing.cloud,
      jobKey: () => readCloudKey(this.deps.settingsFile),
    };
    return adapter.cloud({ ...context, cloud });
  }

  /**
   * Starts a claimed attempt: its log, then its agent's adapter, which sets up its isolation and
   * starts the agent. Resolves once the agent is running, or once a run that couldn't start has
   * been recorded (`unstarted`).
   */
  start(attempt: Attempt, ticket: RoutedTicket, body: string): Promise<void> {
    return this.#track(this.#start(attempt, ticket, body)); // so `idle` waits for a run being set up
  }

  async #start(attempt: Attempt, ticket: RoutedTicket, body: string): Promise<void> {
    const live = this.#newLive(attempt, ticket.title);
    if (this.#stopping) live.stopped = ENGINE_STOPPED;
    if (attempt.fix_pr) {
      live.fix = this.#withStore((s) => changeFor(s, attempt));
    }
    live.own = this.#withStore((store) => ownBranch(store, attempt));
    live.leftBefore = this.#withStore((store) => leftOf(store, attempt));
    Object.assign(
      live,
      this.#withStore((store) => asked(store, attempt)),
    );
    this.live.set(id(attempt), live);
    let ended: Promise<void> | undefined;
    try {
      await this.#ready(live);
      if (!live.stopped) {
        const work = this.#work(live, body);
        ({ ended } = await work.start());
        live.worked = true;
        const { pid } = work;
        if (pid) this.#withStore((store) => store.setAttemptPid(keyOf(attempt), pid));
      }
    } catch (error) {
      if (error instanceof NoCloud) return this.#toMac(live, error.message);
      return this.#end(live, { unstarted: `couldn't start: ${message(error)}` });
    }
    if (!ended) return this.#end(live, {}); // stopped before it had a worker: it never gets one
    this.#track(this.#watch(live, ended));
  }

  async #ready(live: Live): Promise<void> {
    await this.#openLog(live);
    // First: this run is to go on from what is saved now.
    if (this.#withStore((store) => store.keptClones()).some(isOf(live.attempt)))
      await this.#saveKept(live.attempt);
    live.saved = this.#withStore((store) => savedFor(store, live.attempt));
    await this.#retake(live);
    await this.#ontoLanded(live);
    live.shut = await this.#shut(live.attempt);
    await this.#resume(live);
    // Before there is any work, whose clone could be deleted: its path may hold someone's.
    const its = { ...live.attempt, small: live.own?.small };
    const older = await makeRoom(this.deps.isolation, its, toolEnv(this.deps.env));
    if (older) this.#write(live, older);
  }

  /** Takes its ticket's own branch as GitHub has it, for the first run since the user sent the ticket on. */
  async #retake(live: Live): Promise<void> {
    const { attempt, own } = live;
    if (!own?.retake) return;
    const pieces = this.#withStore((store) => piecesOn(store, own));
    const login = await this.login();
    if (!login) throw new Error("gh doesn't say whose login it has");
    const found = await takeBranch(this.deps, login, own, pieces);
    this.#withStore((store) =>
      store.transaction(() => noteRetaken(store, own, { ...found, pieces })),
    );
    live.own = this.#withStore((store) => ownBranch(store, attempt));
  }

  /** Brings the work it goes on from onto what has landed in its ticket's branch (savedOnLanded). */
  async #ontoLanded(live: Live): Promise<void> {
    const { attempt, saved, own } = live;
    if (!saved || !own?.on_github) return;
    const run = { repo: attempt.repo, number: attempt.number, attempt: saved.attempt };
    const before = this.#withStore((store) => store.savedBy(run));
    if (!before) return;
    const { isolation, env } = this.deps;
    const now = await savedOnLanded(isolation, run, own, before, env);
    if (!now) return;
    this.#withStore((store) => store.transaction(() => store.keepSaved(run, now)));
    live.saved = this.#withStore((store) => savedFor(store, attempt));
  }

  /** The folders that other repos' work is in, too. */
  async #shut(attempt: Attempt): Promise<string[]> {
    const { settingsFile, registryFile } = this.deps;
    return othersPlaces(attempt, settingsFile, await reposOf(settingsFile, registryFile));
  }

  /**
   * The conversation of the ticket's last run that has one, for this run to go on with, or why there is
   * none to use; undefined for a ticket's first run.
   */
  async #earlier({ repo, number, attempt, agent }: Attempt): Promise<Resume | string | undefined> {
    const all = this.#withStore((store) => store.attempts(repo, number));
    const before = all.filter((one) => one.attempt < attempt);
    if (!before.length) return undefined;
    // One that should be gone: what was said since it isn't in it.
    if (this.#isLeft({ repo, number })) return "its earlier conversation is out of date";
    try {
      const kept = await this.conversations.latest({ repo, number });
      const from = before.find((one) => one.attempt === kept?.attempt);
      if (!kept || !from) return "no earlier conversation on this ticket is kept";
      if (from.agent !== agent) return "another agent had the earlier conversation";
      const since = before.filter((one) => one.attempt >= from.attempt);
      const planned = this.#withStore((store) => store.isPlanRun(from));
      return { attempt: from.attempt, file: kept.file, log: from.log, since, planned };
    } catch (error) {
      return `its earlier conversation can't be used: ${message(error)}`;
    }
  }

  /** Gives a run about to start its ticket's earlier conversation, or says in its log why it has none. */
  async #resume(live: Live): Promise<void> {
    const earlier = await this.#earlier(live.attempt);
    if (typeof earlier !== "string") {
      live.resume = earlier;
      return;
    }
    this.#write(live, `starts over, with the whole brief: ${earlier}`);
    this.#withStore((store) => store.setResumed(live.attempt, false));
  }

  /**
   * Keeps the run's conversation for its ticket's next run, however it ended. One that can't be kept
   * takes the earlier one with it, which no longer says what was done. Never a last look's: what it was
   * last told is that it may change nothing, and it may have begun without the project's rules. The next
   * run goes on with the one before it, and is told what the look found.
   */
  async #keepConversation(live: Live): Promise<void> {
    if (live.look) return;
    const file = await live.work?.conversation?.().catch(() => null);
    if (!file) return;
    try {
      await this.conversations.save(keyOf(live.attempt), file);
      this.#withStore((store) => store.setLeft(live.attempt, false));
      this.#write(live, "kept its conversation for the ticket's next run");
    } catch {
      this.#write(live, "couldn't keep its conversation: the ticket's next run starts over");
      await this.#dropConversation(keyOf(live.attempt));
    }
  }

  readonly #isLeft = ({ repo, number }: TicketKey) =>
    this.#withStore((s) => s.left().some((one) => one.repo === repo && one.number === number));

  /** Deletes a ticket's conversation; one that can't be is noted, for the board to say. Never throws. */
  async #dropConversation(ticket: TicketKey): Promise<void> {
    const { repo, number } = ticket;
    const problem = await this.conversations.drop(ticket).then(
      () => null,
      (error: NodeJS.ErrnoException) => error.code ?? "unknown",
    );
    if (problem && !this.#isLeft(ticket)) {
      console.error(
        `istack engine: couldn't delete the conversation of ${repo}#${number} (${problem})`,
      );
    }
    this.#withStore((store) => store.setLeft(ticket, problem !== null));
  }

  /**
   * Deletes the conversations of tickets that are over: merged, or closed, unlabelled or gone on GitHub
   * with nothing going on; and any that should have gone before.
   */
  async dropConversations(): Promise<void> {
    const kept = await this.conversations.tickets();
    for (const ticket of kept) {
      const over = this.#withStore((store) => {
        const now = store.ticket(ticket.repo, ticket.number);
        return !now || isOver(store, now) || (now.state !== "running" && this.#isLeft(ticket));
      });
      if (over) await this.#dropConversation(ticket);
    }
    const there = new Set(kept.map(ticketId));
    this.#withStore((store) => {
      // Gone by hand since.
      for (const ticket of store.left())
        if (!there.has(ticketId(ticket))) store.setLeft(ticket, false);
    });
  }

  #track(ending: Promise<void>): Promise<void> {
    this.#ended.add(ending);
    return ending.finally(() => this.#ended.delete(ending));
  }

  #write(live: Live, ...lines: string[]): void {
    for (const line of lines) live.log?.write(`${line}\n`);
  }

  /** Looks at the run and saves its dollars every tick until it ends, then records it. */
  async #watch(live: Live, ended: Promise<void>): Promise<void> {
    let saved = 0;
    live.hearing.heard(); // it was being set up until now
    const count = () => {
      if (live.usd === saved) return;
      saved = live.usd;
      this.#withStore((store) => store.setAttemptUsd(keyOf(live.attempt), saved, this.now()));
    };
    const ticker = setInterval(() => {
      void this.#look(live);
      count();
    }, this.#timing.tickMs);
    const asker = setInterval(() => void this.#hear(live), this.#timing.tickMs);
    const parts = setInterval(
      () => void this.#goingParts(live),
      this.#timing.partsMs ?? TIMING.partsMs,
    );
    const saver = setInterval(() => {
      if (!live.saving) void this.#saveGoing(live);
    }, this.#timing.saveMs ?? TIMING.saveMs);
    const noCloud = await ended
      .then(
        () => null,
        (error) => {
          if (error instanceof NoCloud) return error;
          throw error;
        },
      )
      .finally(() => {
        clearInterval(ticker);
        clearInterval(asker);
        clearInterval(parts);
        clearInterval(saver);
        count();
      });
    if (noCloud) await this.#toMac(live, noCloud.message);
    else await this.#end(live, {});
  }

  /**
   * GitHub clearly won't run it, or its job couldn't open what it was sent, and nothing has run: the claim is taken back, as if it had never been, and
   * the ticket goes on by itself on the Mac, once there is room there. It says so once: the ticket
   * keeps why, and GitHub isn't asked again for it before the user's next yes. A copy that holds something
   * stays, for the run on the Mac to move out of its way (makeRoom).
   */
  async #toMac(live: Live, why: string): Promise<void> {
    const { attempt } = live;
    const { repo, number } = attempt;
    this.#write(live, `runs on the Mac instead: ${why}`);
    await this.#clear(live);
    const now = this.now();
    const stopped = this.#withStore((store) =>
      store.transaction(() => {
        store.refuseCloud(attempt, why);
        if (live.stopped || store.ticket(repo, number)?.state !== "running") return true;
        const look = store.lastLook(repo, number);
        if (!store.dropRun(attempt)) return false;
        store.setState(repo, number, "approved", now);
        if (look) store.keepLastLook(attempt, look.why);
        store.queueStart({ repo, number, id: randomUUID(), due_at: now.toISOString() });
        return false;
      }),
    );
    if (stopped) return this.#end(live, { unstarted: why });
    await live.work?.forget?.();
    await this.#close(live);
  }

  /** Reads what a run that works asks the user, and tells it what became of that. One look at a time. */
  #hear(live: Live): Promise<void> {
    live.heard ??= { file: null, told: "" };
    const { heard, work } = live;
    if (heard.going || live.ending || !work?.asking || !work.answers) return Promise.resolve();
    const look = async () => {
      const file = (await work.asking?.()) ?? null;
      // As the last look read it, it is no longer being written.
      const { refused } = this.#takeQuestions(live, file, file === heard.file);
      heard.file = file;
      const asked = this.#withStore((store) => standing(store, live.attempt));
      const news = questionsNews(asked, refused);
      if (news === heard.told || !news) return;
      const at = (await work.answers?.(news)) ?? null;
      if (at === null) return;
      heard.told = news;
      this.#withStore((store) => hearAnswers(store, live.attempt, asked, at));
    };
    heard.going = look()
      .catch((error) => this.#write(live, `couldn't look at its questions: ${message(error)}`))
      .finally(() => {
        heard.going = undefined;
      });
    return heard.going;
  }

  /** Keeps the questions for the user in the run's file, once each, and says in its log what became of new ones. */
  #takeQuestions(live: Live, file: string | null | undefined, whole: boolean) {
    const { attempt } = live;
    const got = this.#withStore((store) =>
      store.transaction(() =>
        mayAsk(store, attempt)
          ? takeQuestions(store, attempt, file, this.now(), whole)
          : { took: [], refused: [] },
      ),
    );
    for (const _ of got.took) this.#write(live, "it asked you a question");
    const isNew = JSON.stringify(got.refused) !== JSON.stringify(live.notAsked);
    for (const { why } of isNew ? got.refused : [])
      this.#write(live, `a question it asked wasn't taken: ${why}`);
    live.notAsked = got.refused;
    return got;
  }

  /** Takes in the parts a run hands in while it works, and tells it what became of them. One look at a time. */
  #goingParts(live: Live): Promise<void> {
    live.parts ??= { told: "" };
    const { parts, work } = live;
    const { goingPieces, pieceNews } = work ?? {};
    if (parts.going || !takesParts(live) || !goingPieces || !pieceNews) return Promise.resolve();
    const look = async () => {
      await this.#tellParts(live);
      const had = this.#withStore((store) => store.pieceFiles(live.attempt));
      const got = await goingPieces.call(work, had);
      if (!got) return;
      const { pieces, base, refused } = got;
      if (pieces.length) await this.#noteParts(live, { base, pieces, whole: null });
      await this.#tellParts(live, refused);
    };
    parts.going = look()
      .catch((error) => this.#write(live, `couldn't look at its small parts: ${message(error)}`))
      .finally(() => {
        parts.going = undefined;
      });
    return parts.going;
  }

  /** Notes what a run hands in, on top of what it did, unless the user stopped it. */
  async #noteParts(live: Live, { base, pieces, whole, problem }: Handed): Promise<void> {
    const { attempt } = live;
    const most = await this.#mostTries(live);
    if (live.stopped?.outcome === "stopped") return;
    const at = this.now().toISOString();
    this.#withStore((store) =>
      store.transaction(() => {
        const from = { branch: attempt.branch, base, shut: shutFor(store, attempt, most) !== null };
        store.takePieces(attempt, from, pieces, whole, at, problem);
      }),
    );
    if (problem) {
      live.prError = `couldn't take the whole: ${problem}`;
      this.#write(live, live.prError);
    }
    this.#write(live, `handed in ${pieces.length} small part(s)${whole ? " and the whole" : ""}`);
  }

  /** The most failed tries there may be, for shutFor: read only once a part has a no, as nothing else asks for it. */
  async #mostTries({ attempt }: Live): Promise<number> {
    if (!this.#withStore((store) => store.piecesOf(attempt)).some(isNo)) return Infinity;
    const { limits } = await limitsNow(this.deps.registryFile);
    return limits?.max_failed_attempts ?? Infinity;
  }

  /** Tells a run what became of the parts it handed in, once that is something new. */
  async #tellParts(live: Live, refused?: readonly NotTaken[]): Promise<void> {
    const { attempt, work, parts } = live;
    if (!parts) return;
    parts.refused = refused ?? parts.refused ?? [];
    const most = await this.#mostTries(live);
    const [pieces, shut] = this.#withStore((store) => [
      store.piecesOf(attempt),
      shutFor(store, attempt, most),
    ]);
    const news = goingNews(pieces, parts.refused, shut);
    if (news === parts.told || !news) return;
    await work?.pieceNews?.(news);
    parts.told = news;
  }

  readonly #closeLog = (live: Live) =>
    new Promise((resolve) => (live.log ? live.log.end(resolve) : resolve(null)));

  /** Lets go of a run that has nothing more to record. */
  async #close(live: Live): Promise<void> {
    await this.#closeLog(live);
    this.live.delete(id(live.attempt));
    live.over.resolve();
  }

  /**
   * Counts what the run has spent since the last look, its helpers' too, and stops it for a while once the
   * daily limit is reached or nothing has been heard of it for long. One in the cloud goes by its own limits,
   * this Mac asleep or not.
   */
  async #look(live: Live): Promise<void> {
    const { work } = live;
    if (live.looking || live.stopped || live.ending || live.handingIn || work?.leave) return;
    live.looking = true;
    try {
      // Each by itself: what can't be counted, or a limit that can't be read, never keeps the rest from it.
      await this.#orWarn(live, "count", async () => {
        if (await work?.look?.()) await this.#heard(live);
      });
      const quiet = Math.floor(live.hearing.quietMs() / this.#timing.minuteMs);
      const limit = await this.#orWarn(live, "limit", () => this.#overLimit(live));
      await this.#orWarn(live, "stop", async () => {
        if (limit) await this.#halt(live, atLimit(limit));
        else if (quiet >= QUIET_STOP) await this.#halt(live, wentQuiet(quiet));
      });
    } finally {
      live.looking = false;
    }
  }

  /** Does a part of a look at a run, whatever becomes of it. */
  async #orWarn<T>(live: Live, part: string, work: () => Promise<T>): Promise<T | undefined> {
    const said = await work().then(
      (done) => ({ done }),
      (error) => ({ wrong: `couldn't look at run ${id(live.attempt)}: ${message(error)}` }),
    );
    if (!("wrong" in said)) this.#trouble.delete(part);
    else this.#warn(part, said.wrong);
    return "done" in said ? said.done : undefined;
  }

  /** Logs what goes wrong while runs are looked at, once for as long as it is the same; answers whether it did. */
  #warn(part: string, what: string): boolean {
    if (this.#trouble.get(part) === what) return false;
    console.error(`istack engine: ${what}`);
    this.#trouble.set(part, what);
    return true;
  }

  /**
   * How the daily limit holds up all runs now; null while there is room. Asked twice before it holds up any, as the
   * user may have raised it or switched it off after it was read and before the day's cost was.
   */
  async #overLimit(live: Live) {
    return (await this.#limitNow(live)) && this.#limitNow(live);
  }

  /** The same, by one look at the last limit that could be read. */
  async #limitNow(live: Live) {
    const limits = await goingLimit(this.deps);
    if (limits.wrong === undefined) this.#trouble.delete("registry");
    else {
      this.#warn("registry", limits.wrong);
      if (live.wrong !== limits.wrong) this.#write(live, limits.wrong);
    }
    live.wrong = limits.wrong;
    return this.#withStore((store) => moneyLimit(store, limits, this.now()));
  }

  /** Notes that its transcripts grew, now and then on its log's time too: the window goes by that. */
  async #heard(live: Live): Promise<void> {
    live.hearing.heard();
    const now = Date.now();
    if (now - live.told < TOLD_MS) return;
    live.told = now;
    await utimes(live.attempt.log, new Date(now), new Date(now));
  }

  /** Saves the run's work and stops it, to go on from there; not one that hands its work in meanwhile. */
  async #halt(live: Live, { outcome, why }: Halt): Promise<void> {
    live.halted = true;
    await this.saveNow(live.attempt);
    if (!live.ending && !live.handingIn) await this.stop(live, outcome, why);
  }

  /**
   * Stops a run through its adapter, also one still starting (an adapter stops its setup, such
   * as Claude Code's pre-install, and never starts its agent), or, before it has one, by noting it
   * for `start` to see. Resolves once the stop is sent.
   */
  async stop(live: Live, outcome: StopOutcome, why: string): Promise<void> {
    if (live.stopped) return;
    live.stopped = { outcome, why };
    this.#write(live, `stopping: ${why}`);
    await live.work?.stop();
  }

  /**
   * The user's stop of a ticket's run: resolves once its end is recorded; for one in the cloud, once the
   * stop is saved, since GitHub may be out of reach for long. False when this engine has no run going on
   * it. A run already handing in its work is left to end by itself.
   */
  async stopRun({ repo, number }: TicketKey): Promise<boolean> {
    const going = () =>
      [...this.live.values()].find(
        ({ attempt }) => attempt.repo === repo && attempt.number === number,
      );
    // One claimed a moment ago is about to be handed to `start`: before the event loop's next turn.
    const live = going() ?? (await nextTurn(undefined).then(going));
    if (!live) return false;
    const cloud = !live.handingIn && this.#isInCloud(live.attempt);
    // At the press, however the run then ends: nothing more starts without a new yes.
    this.#withStore((store) =>
      store.transaction(() => {
        store.dropYes({ repo, number });
        if (cloud) store.setCloudStopping(live.attempt);
      }),
    );
    if (!live.handingIn) await this.stop(live, YOU_STOPPED.outcome, YOU_STOPPED.why);
    if (!cloud) await live.over.promise;
    return true;
  }

  /**
   * Stops every run, as the engine shuts down: each is recorded `orphaned` as it ends. One in the cloud
   * goes on, for the next engine to pick up.
   */
  async stopAll(): Promise<void> {
    const live = [...this.live.values()].filter((one) => !this.#leave(one));
    const { outcome, why } = ENGINE_STOPPED;
    await Promise.all(live.map((one) => this.stop(one, outcome, why)));
  }

  /** Leaves a run going without this engine, where it can; one that is over is only to be recorded. */
  #leave(live: Live): boolean {
    const how = live.work?.leave?.() ?? null;
    if (how === "left") live.left = true;
    return how !== null;
  }

  /**
   * Stops every run and waits up to `timeoutMs` for each to be recorded, so an engine that is
   * replaced leaves no ticket `running` behind it: the new engine leaves runs alone while their
   * owner still runs. Then kills what every stop left, since the grace period's own SIGKILL
   * wouldn't outlive the engine. Answers whether all were recorded in time. From this call on no
   * run gets a worker, so those live now are all there is to kill.
   */
  async shutdown(timeoutMs: number): Promise<boolean> {
    this.#stopping = true;
    const stopped = [...this.live.values()];
    await this.stopAll();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((done) => {
      timer = setTimeout(() => done(false), timeoutMs);
    });
    const recorded = await Promise.race([this.idle().then(() => true as const), late]);
    clearTimeout(timer);
    for (const { work } of stopped) work?.kill();
    return recorded;
  }

  /**
   * Records how the run ended, then moves the ticket on. The attempt's end is claimed first, in
   * the store, so of two engines ending the same attempt only one writes its ledger row. What it
   * cost is written in that same step: until then what it was last seen to have cost counts.
   */
  async #end(live: Live, exit: Exit): Promise<void> {
    if (live.left) {
      this.#write(live, "the engine stopped; the run goes on in the cloud");
      return this.#close(live);
    }
    try {
      await this.#record(live, exit);
    } finally {
      this.live.delete(id(live.attempt));
      live.over.resolve();
    }
  }

  async #record(live: Live, exit: Exit): Promise<void> {
    const { attempt, work } = live;
    live.ending = true;
    await live.saving;
    await live.heard?.going;
    await live.parts?.going;
    await work?.settle();
    const outcome = exit.unstarted || !work ? { denied: [] } : work.outcome();
    await this.#said(live);
    const decisions = await this.#decisions(live, exit);
    await this.#keepShown(live);
    const pr = await this.#pr(live, exit, outcome);
    live.wrote = (await work?.wrote?.()) ?? null;
    const picked = await this.#picksMade(live, pr);
    const saved = await this.#keepWork(live, pr);
    // Only now: what it may wait with is the work that is saved.
    live.asks = this.#withStore((store) => endsAsking(store, attempt));
    const ended = withSecret(live, judge(live, exit, outcome, pr));
    const verdict = this.#quietAgain(live, ended, saved);
    live.waits = verdict.outcome === "waiting";
    await this.#keepConversation(live);
    const holds = saved?.kept ? null : await this.#clear(live);
    const cost = await this.#cost(live, outcome);
    const ended_at = this.now().toISOString();
    const end = { ...verdict, pr, usd: cost.usd, ended_at };
    const claimed = this.#withStore((store) =>
      store.transaction(() => {
        if (!store.endAttempt(keyOf(attempt), end)) return false;
        const well = !live.stopped && !outcome.failure;
        const how = { outcome: end.outcome, pr: pr !== null, well, picked, decisions, holds };
        keepSaid(store, live, { ...how, now: ended_at });
        if (pr !== null) checkAgain(store, live, end);
        return true;
      }),
    );
    await work?.forget?.();
    if (claimed) {
      if (cost.used) await this.#ledger(live, pr, cost.used);
      await this.#settleOrLater(attempt, end);
    }
    const said = verdict.reason ? ` (${verdict.reason})` : "";
    this.#write(live, claimed ? `ended: ${verdict.outcome}${said}` : "ended elsewhere");
    await this.#closeLog(live);
  }

  /**
   * Reads what the run said besides its PR, however it ended: a problem with its ticket, and drafts; or
   * what a last look found.
   */
  async #said(live: Live): Promise<void> {
    if (live.look) return this.#looked(live);
    const { worktree } = live.attempt;
    const said: Partial<Said> = (await live.work?.said?.()) ?? {};
    const { problem = null, drafts = null, taste = null, disputed = null, trivial } = said;
    live.trivial = trivialWhy(trivial, worktree);
    this.#takeQuestions(live, said.questions, true);
    if (disputed !== null && this.#withStore((s) => noteDispute(s, live.attempt, disputed))) {
      live.disputes = "too";
      this.#write(live, "it disputes what the check found");
    }
    if (problem !== null) {
      live.problem = problemText(problem, worktree);
      this.#write(live, "it says the ticket has a problem");
    }
    const listed = drafts === null ? [] : readDrafts(drafts, worktree);
    live.drafts = listed.slice(0, MOST_DRAFTS);
    live.tastes = readTastes(taste, worktree);
    if (live.plan) await this.#planned(live);
    if (listed.length) {
      const most = listed.length > MOST_DRAFTS ? `, of which ${MOST_DRAFTS} are kept` : "";
      this.#write(live, `it listed ${problems(listed.length)}${most}`);
    }
  }

  /** Reads the plan of a run that only plans: one that may hold a secret is no plan the user can okay. */
  async #planned(live: Live): Promise<void> {
    const { text = null, committed = null } = (await live.work?.planned?.()) ?? {};
    live.planned = { ...readPlan(text, live.attempt.worktree), committed: committed === true };
    if (live.planned.words) this.#write(live, "it handed in its plan");
    if (committed) this.#write(live, "it committed changes too, which aren't used: it only plans");
  }

  /** Reads what a last look found. */
  async #looked(live: Live): Promise<void> {
    const said = await live.work?.looked?.();
    if (said) live.found = handedText(said, live.attempt.worktree) || undefined;
  }

  /**
   * What an ended run's copy holds that isn't on GitHub, for the user (unsavedIn); null when nothing, or
   * unless it stands `alone`, when all of it is saved in the mirror. An agent that never `begun` left
   * nothing. Throws when that can't be told now.
   */
  async holds(attempt: Attempt, alone: boolean, begun = true): Promise<Held | null> {
    const elsewhere = this.#isInCloud(attempt);
    const check = { ...this.#check(attempt), attempt, begun, elsewhere };
    // The saved work goes too once the ticket is over: what is asked about is all that GitHub lacks.
    if (!alone && (await unsavedIn({ ...check, saved: true })) === null) return null;
    return unsavedIn({ ...check, saved: false });
  }

  /** Deletes a run's copy, which `holds` found to hold just this; false when it holds something else by now, and stays. */
  removeCopy(attempt: Attempt, held: Held | null, alone: boolean, begun = true): Promise<boolean> {
    const place = { in: this.deps.isolation.workDir };
    const now = (worktree: string) => this.holds({ ...attempt, worktree }, alone, begun);
    return removeHeld(attempt.worktree, place, held, now);
  }

  /** What of the work a ticket's tries saved in the mirror isn't on GitHub; throws as `holds` does. */
  savedOnly(ticket: TicketKey): Promise<Held | null> {
    return unsavedInMirror({ ...this.#check(ticket), attempt: ticket });
  }

  #check({ repo, number }: TicketKey) {
    const { isolation: places, env } = this.deps;
    const { fetchMs: timeoutMs = TIMING.fetchMs } = this.#timing;
    const key = { repo, number };
    const [runs, pieces] = this.#withStore((store) => [
      store.attempts(repo, number),
      store.ticketPieces(key),
    ]);
    const all = [...runs.flatMap(({ pr, fix_pr }) => [pr, fix_pr]), ...pieces.map(({ pr }) => pr)];
    const prs = all.filter((one) => one != null);
    return { places, env: toolEnv(env), prs: [...new Set(prs)], timeoutMs };
  }

  /**
   * Removes what an ended run leaves on this machine, but its copy only when that holds nothing that is
   * nowhere else. Answers what it holds, for the user to decide on.
   */
  async #clear(live: Live): Promise<Held | null> {
    const held = await this.#clearCopy(live);
    const left = await live.work?.discard(true);
    if (left) this.#write(live, `couldn't remove its clone: ${left}`);
    return held;
  }

  /** Deletes its copy, unless it holds something, which is answered, or can't be checked. */
  async #clearCopy(live: Live): Promise<Held | null> {
    const { attempt, worked } = live;
    const held = await this.holds(attempt, false, worked).catch((error) => {
      this.#write(live, `its copy stays, as iStack couldn't check it: ${message(error)}`);
      return undefined;
    });
    // Not what: a file's path may name another repo, which a log never says. The window tells the user.
    if (held)
      this.#write(
        live,
        `its copy stays, for it holds work that is nowhere else: ${attempt.worktree}`,
      );
    if (held !== null) return held ?? null;
    const said = await this.removeCopy(attempt, null, false, worked).then(
      (gone) => (gone ? null : "its copy stays, for something was only just saved in it"),
      (error) => `couldn't remove its clone: ${message(error)}`,
    );
    if (said) this.#write(live, said);
    return null;
  }

  /**
   * The decision log it left, however it ended, or why there is none; null when it never
   * started, or for a last look or a plan, which aren't asked for one.
   */
  async #decisions(live: Live, exit: Exit): Promise<KeptLog | null> {
    if (exit.unstarted || !live.work || live.look || live.plan) return null;
    const kept = await takeDecisions(live.attempt);
    if (kept.log === null) this.#write(live, `no decision log: ${kept.note}`);
    return kept;
  }

  /**
   * Keeps what it showed, however it ended, and notes when a bug's fix came without the bug shown first,
   * for its PR and the ticket's reason. An engine that died after this left nothing more to take: what it
   * kept stays, and only what is said of it is brought up to date.
   * Never throws: evidence is no part of whether a run went well.
   */
  async #keepShown(live: Live): Promise<void> {
    const { attempt } = live;
    try {
      const { taken, notes } = await takeShown(attempt);
      const bug = live.problem === undefined && (await live.work?.showsBug?.()) === true;
      const before = await this.evidence.of(keyOf(attempt));
      const kept = taken.length ? undefined : before.find((one) => one.attempt === attempt.attempt);
      if (kept) notes.unshift(...kept.notes.filter((one) => one !== NOT_SHOWN));
      const all = [...before.flatMap((one) => one.shown), ...taken.map((one) => one.shown)];
      if (bug && !showsFix(all, await this.#oldVersions(attempt))) {
        live.unshown = NOT_SHOWN;
        notes.push(NOT_SHOWN);
      }
      if (kept) await this.evidence.renote(keyOf(attempt), notes);
      else if (taken.length || notes.length) {
        await this.evidence.save(keyOf(attempt), taken, notes, this.now());
        const names = taken.map(({ shown }) => shown.name).join(", ") || "nothing";
        this.#write(live, `kept what it showed: ${names}`, ...notes);
      }
    } catch (error) {
      this.#write(live, `couldn't keep what it showed: ${message(error)}`);
    }
    await takenDir(attempt.log)
      .then((dir) => removeAll(dir, { in: dirname(attempt.log) }))
      .catch(() => {});
  }

  /** The commits the ticket's runs started at, but for those that went on with a PR of its work. */
  async #oldVersions({ repo, number }: TicketKey): Promise<string[]> {
    const runs = this.#withStore((store) => store.attempts(repo, number));
    const starts = await Promise.all(
      runs.filter((run) => !run.fix_pr).map(({ log }) => startedAt(log)),
    );
    return starts.filter((one) => one !== undefined);
  }

  /** Deletes evidence that is old (evidence-kept.ts). Never throws. */
  async tidyEvidence(): Promise<void> {
    await this.evidence.tidy(this.now()).catch((error) => {
      console.error(`istack engine: couldn't delete old evidence (${error.code ?? "unknown"})`);
    });
  }

  /**
   * Has its adapter save the work of a run that handed in no PR, before its clone goes. Noted at once, so an
   * engine that stops right after loses nothing: one that finds the clone gone has what is noted, and one
   * that finds it there saves it again. Answers `kept` when that failed for something that isn't in the work: its
   * clone must stay.
   */
  async #keepWork(live: Live, pr: number | null): Promise<Saved | null> {
    const { attempt, work } = live;
    // It is on its PR then, however the run ended.
    if (pr !== null && !live.superseded) return this.#dropSaved(attempt);
    if (!this.#saves(live)) return null;
    const got = await saving(work?.save?.());
    return this.#noteLast(live, got);
  }

  /** Notes what the last save of a run came to, beside what was saved of it before. */
  async #noteLast(live: Live, got: Saved | null): Promise<Saved | null> {
    const { attempt } = live;
    const before = this.#withStore((store) => store.savedBy(attempt));
    if (got?.lost === CLONE_GONE) {
      const { lost } = got;
      return before?.kept
        ? this.#noteSaved(live, { ...before, lost, kept: false })
        : (before ?? null);
    }
    if (!got) return this.#dropSaved(attempt);
    // What was saved while it worked still stands when the last save came to nothing.
    const stands = !got.saved && !got.point && got.lost !== null && before?.saved;
    const { lost, kept } = got;
    return this.#noteSaved(live, stands ? { ...before, lost, kept: kept === true } : got);
  }

  /**
   * Tries again to save the work of runs that are over whose clone was kept, as that failed: of all of them, each
   * after a while that grows with its tries, or at once of the one ticket `of`, whose next run is about to
   * start. Then the clone goes, but for one that holds something else: about that the user is asked.
   */
  #saveKept(of?: TicketKey): Promise<void> {
    const now = this.#savingKept.then(async () => {
      const kept = this.#withStore((store) => store.keptClones());
      for (const run of kept) {
        const due = of ? isOf(of)(run) : this.#isDue(run);
        if (due && (await this.#claimKept(run))) await this.#saveAgain(run);
      }
    });
    this.#savingKept = now.catch(() => {});
    return now;
  }

  /** Makes a run whose clone is kept this engine's; false while another engine has it. */
  async #claimKept(run: Attempt): Promise<boolean> {
    const owner = await this.owner();
    if (run.owner_pid === owner.pid && run.owner_started === owner.started) return true;
    return !(await ownerRuns(run)) && this.#withStore((store) => store.takeKept(run, owner));
  }

  readonly #isDue = (run: Attempt) => (this.#tried.get(id(run))?.due ?? 0) <= Date.now();

  async #saveAgain(run: Attempt): Promise<void> {
    const live = { ...this.#newLive(run, ""), worked: true };
    live.work = this.#work(live, "", true);
    await this.#openLog(live);
    try {
      const got = await saving(live.work.saveAgain?.());
      await this.#noteLast(live, got);
      if (!got?.kept) {
        const holds = await this.#clear(live);
        this.#withStore((store) => {
          const isPaused = haltedRun(store, run)?.attempt === run.attempt;
          if (holds && !isPaused) store.askAboutCopy(run, holds);
        });
        return;
      }
      const times = (this.#tried.get(id(run))?.times ?? 0) + 1;
      const wait = Math.min(SAVE_AGAIN_MS * 2 ** times, MOST_WAIT_MS);
      this.#tried.set(id(run), { times, due: Date.now() + wait });
    } finally {
      await this.#closeLog(live);
    }
  }

  /** Whether a run's work is any use to a later one: half of a change of taste isn't, but to that change. */
  #saves({ attempt, look, plan, halted }: Live): boolean {
    if (look || plan) return false;
    return halted === true || !this.#withStore((store) => store.isTasteRun(attempt));
  }

  /** How a run ended, but that one gone quiet as the one before it did, with nothing new to show or handed in, failed. */
  #quietAgain(live: Live, end: Verdict, kept: Saved | null): Verdict {
    const { repo, number, attempt } = live.attempt;
    if (end.outcome !== "quiet" || kept?.further || live.handed) return end;
    const before = this.#withStore((store) => store.attempts(repo, number));
    if (before.findLast((one) => one.attempt < attempt)?.outcome !== "quiet") return end;
    if (live.look) return { outcome: "looked", reason: live.found ?? null };
    return { outcome: live.plan ? "unplanned" : "failed", reason: QUIET_TWICE };
  }

  #noteSaved(live: Live, saved: Saved): Saved {
    const { attempt } = live;
    this.#withStore((store) => store.transaction(() => store.keepSaved(attempt, saved)));
    if (saved.saved) {
      const mirror = mirrorOf(this.deps.isolation, attempt.repo);
      this.#write(live, `saved its work: git fetch ${mirror} ${savedRef(attempt)}`);
    }
    const left = [filesLeft(saved.left ?? []), commitsLeft(saved.left ?? [])].filter(Boolean);
    if (saved.lost) left.push(saved.lost);
    if (left.length) this.#write(live, `couldn't save all its work: ${left.join("; ")}`);
    if (saved.kept)
      this.#write(
        live,
        `couldn't save all its work: its clone is kept, and iStack tries again: ${attempt.worktree}`,
      );
    return saved;
  }

  /**
   * Forgets what was saved of a run while it worked: it handed that in, or took it back. The row goes last,
   * and stays when the ref can't go: the clean-up then has both.
   */
  async #dropSaved(attempt: Attempt): Promise<null> {
    if (!this.#withStore((store) => store.savedBy(attempt))) return null;
    await dropSavedRef(this.deps.isolation, attempt, this.deps.env).then(
      () => this.#withStore((store) => store.dropSaved(attempt)),
      () => {},
    );
    return null;
  }

  /** Saves what a run has committed while it works, after any save of it still going. Never throws. */
  #saveGoing(live: Live): Promise<void> {
    const before = live.saving ?? Promise.resolve();
    const now = before.then(async () => {
      if (live.ending || !live.worked || !live.work?.saveNow || !this.#saves(live)) return;
      try {
        const saved = await live.work.saveNow();
        if (saved) this.#noteSaved(live, saved);
      } catch (error) {
        this.#write(live, `couldn't save its work while it goes on: ${message(error)}`);
      }
    });
    live.saving = now;
    void now.then(() => {
      if (live.saving === now) live.saving = undefined;
    });
    return now;
  }

  /**
   * Saves what the ticket's run has committed so far, now, and answers once that is on the disk and noted:
   * what is saved of it then, or null when it has nothing, no run goes on, or it can't be saved while it
   * works. What it hasn't committed is saved once it has stopped (`stop`): the agent may be writing it. Of a
   * run in the cloud it is the newest that has come, with what wasn't committed. For a run that is ending already, it answers with its last save.
   */
  async saveNow({ repo, number }: TicketKey): Promise<Saved | null> {
    const its = ({ attempt }: Live) => attempt.repo === repo && attempt.number === number;
    const live = [...this.live.values()].find(its);
    if (!live) return null;
    await (live.ending ? live.over.promise : this.#saveGoing(live));
    if (live.ending) await live.over.promise;
    return this.#withStore((store) => store.savedBy(live.attempt)) ?? null;
  }

  /**
   * The run's PR: one its branch already has, else the one it asked for, if it ended well. Then
   * the engine's own check of whatever PR the adapter reports (secretInPr): a PR whose diff or
   * body holds what looks like a secret, or that gh can't show to scan, fails the run and never
   * goes to review.
   */
  async #pr(live: Live, exit: Exit, outcome: WorkerOutcome): Promise<number | null> {
    // A last look, or a run that only plans, can never have one.
    if (exit.unstarted || !live.work || live.look || live.plan) return null;
    let pr: number | null;
    live.handingIn = true;
    try {
      pr = await this.#handedPr(live, live.work, outcome);
    } catch (error) {
      return this.#noPr(live, error);
    }
    const same = live.provedAt !== undefined || live.disputes === "only";
    if (pr !== null && !same) await this.#notePushed(live, pr);
    // A fix pushed by an engine that is gone isn't this run's to hand in, but it is on GitHub.
    const scanned = pr ?? this.#pushedFix(live);
    return scanned === null || (await this.#isClean(live, scanned)) ? pr : null;
  }

  /** The PR the adapter has for the run; null too when it handed in small ones, whose PR comes later. */
  async #handedPr(live: Live, work: WorkerRun, { failure }: WorkerOutcome) {
    const well = !live.stopped && !failure && live.problem === undefined;
    return (await this.#handsIn(live, well)) ? null : work.pr(well, live.unshown);
  }

  /**
   * Takes what a run hands in for its ticket's own branch (WorkerRun.pieces); answers whether it did. Noted
   * at once, so an engine that stops before the run's end is recorded loses none: what is noted stands, and what it
   * handed in while it worked is gone on from. Not of a run the user stopped, or one whose ticket has a problem.
   */
  async #handsIn(live: Live, well: boolean): Promise<boolean> {
    const { attempt, work } = live;
    if (live.stopped?.outcome === "stopped" || live.problem !== undefined) return false;
    const [had, all] = this.#withStore((store) => [
      store.pieceFiles(attempt),
      store.ticketBranch(attempt)?.attempt === attempt.attempt,
    ]);
    live.handed = all || had.size > 0;
    if (all) return true;
    const got = (await work?.pieces?.(well, live.unshown, had)) ?? null;
    if (!got) return live.handed;
    await this.#noteParts(live, got);
    live.handed = true;
    return true;
  }

  /** Answers a run that says its change is trivial, before it pushes (weighTrivial). */
  async #weigh(live: Live, read: () => Promise<BranchChange>): Promise<boolean> {
    if (live.trivial === undefined) return false;
    const withStore = <T>(work: (store: TicketStore) => T) => this.#withStore(work);
    const took = await weighTrivial(withStore, this.deps.gh, live.attempt, live.trivial, read);
    live.withoutPstack = took;
    const said = took
      ? "iStack takes it as that"
      : "that isn't heard: one of it was refused before";
    this.#write(live, `it says its change is trivial: ${said}`);
    return took;
  }

  /** The PR a taken-over run may have pushed its fix to; null for any other run. */
  #pushedFix({ attempt }: Live): number | null {
    return this.#withStore((store) => store.hasPushed(attempt)) ? (attempt.fix_pr ?? null) : null;
  }

  /** The PR's newest commit, as GitHub has it now; undefined when it can't say. */
  #headOf(repo: string, pr: number): Promise<string | undefined> {
    const view = ["pr", "view", String(pr), "--json", "headRefOid"];
    return forRepo(
      this.deps.gh,
      repo,
    )(view)
      .then((text) => (JSON.parse(text) as { headRefOid?: string }).headRefOid)
      .catch(() => undefined);
  }

  /** Notes the PR's commit as the run's own, for an adapter that didn't say what it pushed. */
  async #notePushed({ attempt }: Live, pr: number): Promise<void> {
    if (this.#withStore((store) => store.hasPushed(attempt))) return;
    const head = await this.#headOf(attempt.repo, pr); // without it a fix waits for the user (onOthers)
    if (head) this.#withStore((s) => s.keepOwnCommit(attempt, head, attempt.attempt));
  }

  /**
   * Whether the run put the user's picks on its PR: it says so, or the PR ends in the commit it pushed though
   * it never got to say so, as after a crash. Not when that PR holds a secret, which comes first.
   */
  async #picksMade({ attempt, superseded, secret }: Live, pr: number | null): Promise<boolean> {
    const { repo, fix_pr } = attempt;
    if (secret || !fix_pr || !this.#withStore((store) => store.isTasteRun(attempt))) return false;
    if (pr !== null && !superseded) return true;
    if (!this.#withStore((store) => store.hasPushed(attempt))) return false;
    const head = await this.#headOf(repo, fix_pr);
    return head !== undefined && this.#withStore((store) => store.hasPushed(attempt, head));
  }

  /**
   * Notes why the adapter couldn't open the run's PR or push its fix. Answers null, or the PR of a
   * fix run that moved on without it (Superseded), which goes back to review.
   */
  async #noPr(live: Live, error: unknown): Promise<number | null> {
    const { fix_pr, repo } = live.attempt;
    const moved = error instanceof Superseded;
    const what = fix_pr ? `push to PR #${fix_pr}` : "open its PR";
    const why = moved ? error.message : `couldn't ${what}: ${message(error)}`;
    if (moved) live.superseded = why;
    else if (error instanceof NotTrivial) live.refused = notTrivial(error.message);
    else live.prError = why;
    live.outside = error instanceof Outside || (await isWrongNow(this.deps.gh, repo));
    this.#write(live, live.refused ?? why);
    return moved ? (fix_pr ?? null) : null;
  }

  /**
   * Whether the run's PR can go to review; notes why when it can't: its diff or body, as GitHub has
   * them, holds something secret-shaped (findSecret), or gh can't show them to scan. Every adapter's PR gets
   * this, whoever opened it; Claude Code's adapter also scans every object before it pushes. It
   * fails closed, after a few tries: an unscanned PR is never reviewed, and the review watch looks
   * every head over again itself (reviews.ts).
   */
  async #isClean(live: Live, pr: number): Promise<boolean> {
    const gh = forRepo(this.deps.gh, live.attempt.repo);
    const { scanRetryMs = TIMING.scanRetryMs } = this.#timing;
    for (let tries = 1; ; tries++) {
      try {
        const secret = await secretInPr(gh, pr);
        if (!secret) return true;
        live.secret = `its PR #${pr} holds what looks like a secret: ${secret}`;
        this.#write(live, live.secret);
        return false;
      } catch (error) {
        if (tries >= SCAN_TRIES) {
          live.outside = await isOutsideOn(this.deps.gh, live.attempt.repo, error);
          live.prError = `couldn't check its PR #${pr} for secrets: ${message(error)}`;
          this.#write(live, live.prError);
          return false;
        }
        await sleep(scanRetryMs * tries);
      }
    }
  }

  /**
   * What the run cost: its usage, priced. When that can't be learned (no transcript, or a model with
   * no price) it gets no ledger row, as with `pnpm ledger record`, and costs what its agent says, else
   * what was last seen of it. One whose agent never
   * started, or that GitHub was never asked for (NothingRan), cost nothing.
   */
  async #cost(live: Live, said: WorkerOutcome): Promise<{ usd: number; used?: WorkerUsage }> {
    try {
      if (!live.work) throw new Error("it never got as far as a worker");
      const used = await live.work.usage();
      return { usd: used.usd, used };
    } catch (error) {
      const why = `no ledger row: ${message(error)}`;
      if (!live.worked || error instanceof NothingRan) {
        this.#write(live, why);
        return { usd: 0 };
      }
      const usd = said.usd ?? live.usd;
      const what =
        said.usd === undefined ? "what was last seen of it" : "what its agent says it cost";
      this.#write(live, `${why}; it counts at $${usd.toFixed(2)}, ${what}`);
      return { usd };
    }
  }

  /** Appends the run's ledger row, priced from the usage its adapter reports. */
  async #ledger(live: Live, pr: number | null, used: WorkerUsage): Promise<void> {
    const { attempt } = live;
    try {
      const ticket = this.#withStore((store) => store.ticket(attempt.repo, attempt.number));
      const ended = this.now();
      const row: AttemptRow = {
        v: SCHEMA_VERSION,
        kind: "attempt",
        recorded_at: ended.toISOString(),
        ticket: attempt.number,
        pr,
        ...rowRepo(attempt.repo, await readRepo(this.deps.registryFile)),
        type: ticket?.type ?? null,
        risk: ticket?.risk ?? null,
        size: ticket?.size ?? null,
        agent: attempt.agent,
        models: used.models,
        effort: used.effort.length ? used.effort : [attempt.effort],
        tokens: used.tokens,
        usd: used.usd,
        started_at: attempt.started_at,
        ended_at: ended.toISOString(),
        wall_clock_s: (ended.getTime() - Date.parse(attempt.started_at)) / 1000,
        outcome: pr || live.handed || live.waits ? "open" : "failed",
        review_minutes: null,
        sessions: used.sessions,
      };
      await appendRow(this.deps.ledgerFile, row);
      this.#write(live, `ledger: $${row.usd.toFixed(2)}, ${row.models.join(", ")}`);
    } catch (error) {
      this.#write(live, `no ledger row: ${message(error)}`);
    }
  }

  /**
   * Moves the ticket of an attempt that just ended, if it is still `running`: to `in_review`
   * with a PR; to the user as soon as the worker says the ticket has a problem, labelling the issue
   * `status:needs-user`; to the user's okay after a run that only planned (plan.ts); otherwise on to
   * its next try, or its last look (again.ts). Only for the ticket's last run, so a run settled late never moves a ticket that has gone on since.
   */
  async #settle(attempt: Attempt, end: Verdict & { pr: number | null }) {
    const [{ limits, wrong }, input] = await Promise.all([
      limitsNow(this.deps.registryFile),
      routingInput(this.deps.registryFile, this.deps.settingsFile, this.agents),
    ]);
    if (!limits) throw new Error(wrong);
    const now = this.now();
    const label = this.#withStore((store) =>
      store.transaction(() => {
        const ticket = store.routedTicket(attempt.repo, attempt.number);
        const last = store.attempts(attempt.repo, attempt.number).at(-1)?.attempt;
        if (ticket?.state !== "running" || last !== attempt.attempt) return false;
        return nextState(store, ticket, attempt, end, { limits, input, now });
      }),
    );
    if (!label) return;
    const gh = forRepo(this.deps.gh, attempt.repo);
    await gh(["issue", "edit", String(attempt.number), "--add-label", NEEDS_USER_LABEL]).catch(
      (error: Error) => console.error(`Couldn't label #${attempt.number}: ${error.message}`),
    );
  }

  /** Settles it, or has `recover` do it later: when what that goes by can't be read, such as a registry that is wrong. */
  async #settleOrLater(attempt: Attempt, end: Verdict & { pr: number | null }): Promise<void> {
    try {
      await this.#settle(attempt, end);
    } catch (error) {
      this.#taken.add(attempt.session);
      this.#warn(
        `settle ${id(attempt)}`,
        `ticket #${attempt.number} can't go on yet: ${message(error)}`,
      );
    }
  }

  /**
   * Takes over what an engine that is gone left (its pid no longer runs, or runs a process that
   * started at another time): its open attempts, each stopped by its adapter if it still runs and then
   * recorded as orphaned, and the tickets whose run had ended but that hadn't moved on. Those of an
   * engine still running, this one included, are left alone. One call at a time. Answers how many
   * attempts it took over.
   */
  recover(open?: Attempt[]): Promise<number> {
    const work = this.#recovering.catch(() => 0).then(() => this.#recover(open));
    this.#recovering = work;
    return work;
  }

  async #recover(noted?: Attempt[]): Promise<number> {
    let taken = 0;
    const open = this.openAttempts();
    const still = (one: Attempt) =>
      open.some((now) => now.session === one.session && !this.live.has(id(one)));
    for (const attempt of (noted ?? open).filter(still)) {
      if (!(await this.#isTheirs(attempt)) && (await this.#takeBack(attempt))) taken += 1;
    }
    await this.#endStrays();
    for (const attempt of this.#withStore(unsettled)) {
      if (this.live.has(id(attempt)) || (await this.#isTheirs(attempt))) continue;
      await this.#settle(attempt, attempt);
      this.#trouble.delete(`settle ${id(attempt)}`);
    }
    await this.#saveKept(); // last: it makes them this engine's
    return taken;
  }

  /** Whether the engine a run belongs to still works on it: another, or this one unless it took it over. */
  async #isTheirs(attempt: Attempt): Promise<boolean> {
    return !this.#taken.has(attempt.session) && (await ownerRuns(attempt));
  }

  /** Stops the runs that GitHub listed, or showed again, only after their ticket's run had ended. */
  async #endStrays(): Promise<void> {
    const strays = await forgetOthers(this.#cloudFolder, () => this.openAttempts());
    for (const kept of strays) {
      const ended = await endStray(this.deps.gh, this.#cloudFolder, kept).catch(() => null);
      if (ended) this.#withStore((store) => store.endStray(ended));
    }
  }

  /**
   * Takes over one run of an engine that is gone; false when another engine did. Claimed before anything of it
   * is touched: two engines at once would delete what the other is saving.
   */
  async #takeBack(attempt: Attempt): Promise<boolean> {
    if (!(await this.#takeOver(attempt))) return false;
    const earlier = await this.#earlier(attempt);
    const live: Live = {
      ...this.#newLive(attempt, ""),
      worked: attempt.pid !== null || attempt.usd > 0,
      stopped: { outcome: "orphaned", why: "the engine stopped or restarted mid-run" },
      ...this.#withStore((store) => asked(store, attempt)),
      resume: typeof earlier === "string" ? undefined : earlier,
      own: this.#withStore((store) => ownBranch(store, attempt)),
    };
    const work = this.#work(live, "", true);
    if (work.pickUp) {
      this.#track(this.#pickUp(live, work));
      return true;
    }
    await work.recover();
    await this.#openLog(live);
    await this.#end(live, {});
    return true;
  }

  /** Makes a run this engine's, if no other was first. */
  async #takeOver(attempt: Attempt): Promise<boolean> {
    if (this.#stopping) return false;
    const owner = await this.owner();
    const took = this.#withStore((store) => store.takeOver(attempt, owner));
    if (took) this.#taken.add(attempt.session);
    return took;
  }

  /**
   * Goes on with a run an engine that is gone left in the cloud, to its end; recorded as orphaned when
   * GitHub was never asked for it.
   */
  async #pickUp(live: Live, work: WorkerRun): Promise<void> {
    const { attempt } = live;
    const orphaned = live.stopped;
    live.stopped = undefined;
    live.title = this.#withStore((s) => s.ticket(attempt.repo, attempt.number))?.title ?? "";
    this.live.set(id(attempt), live);
    let ended: Promise<void> | undefined;
    try {
      await this.#openLog(live);
      const stopping = this.#withStore((store) => store.cloudRun(attempt))?.stopping;
      if (stopping) await work.stop(); // the press was saved, whatever else was
      const going = await work.pickUp?.();
      if (going?.stopping) live.stopped ??= YOU_STOPPED;
      if (!going) live.stopped ??= orphaned;
      ended = going?.ended;
      live.worked ||= going != null;
    } catch (error) {
      if (error instanceof NoCloud) return this.#toMac(live, error.message);
      return this.#end(live, { unstarted: `couldn't go on with it: ${message(error)}` });
    }
    if (ended) await this.#watch(live, ended);
    else await this.#end(live, {});
  }

  /** Every attempt the store has as not yet ended. */
  openAttempts(): Attempt[] {
    return this.#withStore((store) => store.openAttempts());
  }
}

interface Verdict {
  outcome: RunOutcome;
  reason: string | null;
}

/** "1 other problem", "3 other problems". */
const problems = (n: number) => `${n} other problem${n === 1 ? "" : "s"}`;

/** Each ticket still `running` though its last run has ended: that run. */
const unsettled = (store: TicketStore): Attempt[] =>
  store.tickets().flatMap(({ repo, number, state }) => {
    const last = state === "running" && store.attempts(repo, number).at(-1);
    return last && last.ended_at !== null ? [last] : [];
  });

const ticketId = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** How the engine's reason starts for a run whose PR, on GitHub already, holds a secret (withSecret). */
const SECRET_IN_PR = /^its PR #\d+ holds what looks like a secret/m;
const SECRET_STOPS =
  "its pull request on GitHub holds something that looks like a password or a key, so replace that one and close the pull request first";

/** What asLeft (isolation.ts) says of a ticket's own branch that isn't as iStack left it. */
const BRANCH_MOVED = /its branch \S+ is (?:at [0-9a-f]{40}|gone) on GitHub, not at /;

/** Why the next try waits for the user at once, by how the last one ended: another would go no better. */
const STOPS: [RegExp, string][] = [
  [SECRET_IN_PR, SECRET_STOPS],
  [
    /^cut short on GitHub by a refused login/,
    "the login on GitHub's machines has to be renewed first",
  ],
  [
    BRANCH_MOVED,
    "someone else changed or deleted its own branch on GitHub. Send the ticket back and then on again, to go on from the branch as it is now",
  ],
];

/** How the ticket's tries went, for the run that is its last look; undefined for any other. */
function lookFor(store: TicketStore, attempt: Attempt): Live["look"] {
  const look = store.lastLook(attempt.repo, attempt.number);
  return look?.attempt === attempt.attempt ? { tries: triesOf(store, attempt) } : undefined;
}

/** What a run is for, but its ticket's work: its last look, a plan, or the work as an okayed plan has it. */
function asked(store: TicketStore, attempt: Attempt): Pick<Live, "look" | "plan" | "okayed"> {
  const look = lookFor(store, attempt);
  if (look) return { look };
  const plan = store.plan(attempt.repo, attempt.number);
  if (store.isPlanRun(attempt)) {
    return { plan: plan ? { before: { words: plan.words, asked: plan.asked } } : {} };
  }
  if (store.isTasteRun(attempt)) return {};
  const okayed = builtPlan(plan);
  return okayed ? { okayed } : {};
}

/** Its ticket's own branch, for a run that goes on there. */
function ownBranch(store: TicketStore, attempt: Attempt): Live["own"] {
  const branch = store.ticketBranch(attempt);
  if (!branch || attempt.fix_pr || branch.branch !== attempt.branch) return undefined;
  const pieces = piecesOn(store, branch);
  const some = pieces.some(({ state }) => state === "landed") || branch.has_work;
  const small = pieces.flatMap(({ pr }) => pr ?? []);
  return { ...branch, some, small, news: piecesNews(store, attempt, attempt.attempt) };
}

/** Whether what a run hands in may be taken now, while it works. */
const takesParts = ({ ending, handingIn, stopped, halted, worked }: Live): boolean =>
  worked && !ending && !handingIn && !stopped && !halted;

/** What a fix run that starts changes its PR for. */
function changeFor(store: TicketStore, attempt: Attempt): Fix | undefined {
  const picks = picksOf(store, attempt);
  if (!picks.length) return store.pendingFix(attempt.repo, attempt.number) ?? undefined;
  return { pr: attempt.fix_pr as number, picks };
}

/** Whether `run` left half of a change of taste (#saves), which only a run that goes on with that gets. */
const isOthersTaste = (store: TicketStore, run: ReturnType<typeof keyOf>, next: Attempt) =>
  store.isTasteRun(run) && !store.isTasteRun(next);

/** The saved work the ticket's next run gets, and how the run that left it ended. */
function savedFor(store: TicketStore, next: Attempt): SavedWork | undefined {
  const { repo, number } = next;
  const attempt = store.goesOnFrom(repo, number);
  if (attempt === undefined || isOthersTaste(store, { repo, number, attempt }, next))
    return undefined;
  const { point, left, saved } = store.savedBy({ repo, number, attempt }) ?? {};
  if (!saved) return undefined; // it is back where it began
  const run = store.attempts(repo, number).find((one) => one.attempt === attempt);
  const said = run?.outcome === "ticket_problem" ? "It said the ticket had a problem." : null;
  const why = said ?? plainWhy(run?.reason ?? null) ?? "It ended without a pull request.";
  const more = { ...(run && { log: run.log }), ...(point && { point }), ...(left && { left }) };
  return { attempt, why, ...more };
}

/** Why a run whose change isn't trivial goes on, for the user (last-try.ts, `ended`). */
const notTrivial = (refused: string) =>
  `${CALLED_TRIVIAL} ${refused}, so it has to be done with pstack whole`;

/** The outcome of a run that didn't end well, by what caused that (WorkerOutcome). */
const CAUSED = { own: "failed", outside: "outside", budget: "killed", crash: "killed" } as const;

/** How a run that ended well by itself, but has no PR, ended. */
function noPr(live: Live, why: (main: string) => string | null) {
  const { attempt, secret, prError, outside, drafts } = live;
  if (secret) return { outcome: CAUSED.own, reason: why("") };
  if (prError) return { outcome: CAUSED[outside ? "outside" : "own"], reason: why(prError) };
  if (live.asks === "waits") return { outcome: "waiting" as const, reason: why("") };
  const asked = attempt.fix_pr ? "its fixes to be pushed" : "a PR";
  const listed = drafts.length ? `, but listed ${problems(drafts.length)}` : "";
  const [no] = live.notAsked;
  const not = no ? `, and its question wasn't one for the user: ${no.why}` : "";
  const idle = live.asks ? ", and did nothing of what doesn't wait for the user's answer" : "";
  return {
    outcome: CAUSED.own,
    reason: why(`it ended without asking for ${asked}${listed}${not}${idle}`),
  };
}

/** How a last look ended: cut short, to be done again, or with what it found, if it said so. */
function lookEnd(
  live: Live,
  outcome: WorkerOutcome,
  why: (main: string) => string | null,
): Verdict {
  if (live.stopped) return { ...live.stopped, reason: live.stopped.why };
  if (outcome.cause === "outside")
    return { outcome: "outside", reason: why(outcome.failure ?? "") };
  return { outcome: "looked", reason: live.found ?? null };
}

/** How a run ended, for what it leaves: whether it made the user's picks, and its log and unfinished work. */
interface Leaves {
  outcome: RunOutcome;
  /** It has a pull request, however it ended. */
  pr: boolean;
  /** It ended by itself, and didn't fail. */
  well: boolean;
  picked: boolean;
  decisions: KeptLog | null;
  now: string;
  /** What its copy, which stays, holds. */
  holds: Held | null;
}

const NOT_ASKED: KeptLog = { log: null, note: "It went without pstack, so it kept none." };

function keepLog(store: TicketStore, { attempt, withoutPstack }: Live, kept: KeptLog): void {
  store.keepDecisions(keyOf(attempt), withoutPstack && kept.log === null ? NOT_ASKED : kept);
}

/** Keeps the questions a run left on what it handed in: of taste, and those for the user that are over. */
function keepAsked(store: TicketStore, live: Live, how: Leaves): void {
  const { attempt, tastes, handed, wrote = null } = live;
  store.keepRefused(attempt, live.notAsked);
  // One stopped to go on later has handed in its parts all the same, but else its questions stay open.
  const done = how.outcome === "pr" || handedParts(store, { ...attempt, outcome: how.outcome });
  if (!done && !how.pr) return;
  const own = endQuestions(store, attempt, { ...how, handed: handed === true, wrote });
  keepLeft(store, attempt, done ? [...own, ...tastes] : own);
}

/** Keeps what a run handed in besides its work, by how it ended. */
function keepSaid(store: TicketStore, live: Live, how: Leaves): void {
  const { attempt, drafts, planned } = live;
  const { outcome, picked, decisions, holds } = how;
  if (picked) store.madeTastes(attempt);
  if (decisions) keepLog(store, live, decisions);
  // A paused run goes on from there, so its copy isn't left over.
  if (holds && !isHalt(outcome)) store.askAboutCopy(attempt, holds);
  store.keepSpotted(attempt, drafts);
  keepAsked(store, live, how);
  if (outcome === "planned" && planned?.words) {
    store.keepPlan(attempt, planned.words, planned.committed);
  }
}

/**
 * How a run that only plans ended: with its plan, however it was stopped after it wrote that, which is then
 * its reason (cutShort in plan.ts); cut short, to be done again; or without one.
 */
function planEnd(
  { planned, stopped }: Live,
  outcome: WorkerOutcome,
  why: (main: string) => string | null,
): Verdict {
  const cut = stopped?.why ?? outcome.failure;
  if (planned?.words) return { outcome: "planned", reason: cut ? why(cut) : null };
  if (stopped) return { outcome: stopped.outcome, reason: stopped.why };
  if (outcome.cause === "outside") {
    return { outcome: "outside", reason: why(outcome.failure ?? "") };
  }
  const main = planned?.why ?? outcome.failure ?? "it ended without a plan";
  return { outcome: "unplanned", reason: why(main) };
}

/** How a run ended, and why, from how it exited, what its adapter says and whether it has a PR. */
function judge(live: Live, exit: Exit, outcome: WorkerOutcome, pr: number | null): Verdict {
  const { denied: actions } = outcome;
  const denied = actions.length ? `denied: ${actions.join("; ")}` : "";
  const unshown = pr !== null && live.unshown;
  const why = (main: string) => [main, denied, unshown].filter(Boolean).join("; ") || null;
  if (live.stopped?.outcome === "stopped") return { ...live.stopped, reason: live.stopped.why };
  if (exit.unstarted) return { outcome: "unstarted", reason: why(exit.unstarted) };
  if (live.look) return lookEnd(live, outcome, why);
  if (live.problem !== undefined) return { outcome: "ticket_problem", reason: live.problem };
  if (live.plan) return planEnd(live, outcome, why);
  return builtEnd(live, outcome, pr, why);
}

/** How a run that was to build ended. */
function builtEnd(
  live: Live,
  { failure, cause }: WorkerOutcome,
  pr: number | null,
  why: (main: string) => string | null,
): Verdict {
  const { stopped, handed } = live;
  // One stopped to go on later still is, with parts handed in too: those are seen to meanwhile.
  if (handed && !isHalt(stopped?.outcome)) {
    return { outcome: "waiting", reason: why(stopped?.why ?? failure ?? live.prError ?? "") };
  }
  if (stopped) return { outcome: stopped.outcome, reason: why(stopped.why) };
  if (failure) return { outcome: CAUSED[cause ?? "own"], reason: why(failure) };
  if (live.refused) return { outcome: "not_trivial", reason: live.refused };
  if (live.superseded) return { outcome: "superseded", reason: why(live.superseded) };
  return pr === null ? noPr(live, why) : { outcome: "pr", reason: why("") };
}

/**
 * Has the same commit checked again, after a run that made no new one. With a dispute the group settles, the
 * check it disputes no longer counts, nor as a failed try, whether or not proof came with it; with one that
 * is the user's, nothing changes. Without any, the proof it handed in is looked at.
 */
function checkAgain(store: TicketStore, { attempt, provedAt, disputes }: Live, end: Verdict): void {
  const { repo, number } = attempt;
  const own = disputes && disputeOf(store, attempt);
  if (own) {
    const same = disputes === "only" || provedAt !== undefined;
    if (!same || usersToSettle(store, attempt) !== null) return;
    store.withdrawReview({ repo, number, head: own.head, started_at: own.at });
  } else if (provedAt && end.outcome === "pr") store.reviewAnew({ repo, number, head: provedAt });
}

/** Why the user is needed at once after a run that ended so (Next.stops), or null. */
const stopsBy = ({ reason }: Verdict) =>
  STOPS.find(([pattern]) => pattern.test(reason ?? ""))?.[1] ?? null;

/**
 * How a run ended, with the secret in its PR told first, however it ended: the reason is what the store
 * keeps of it, so an engine that takes the ticket over knows too, and nothing goes on by itself
 * (SECRET_IN_PR). What a worker says is wrong with its ticket stays first: that goes to the user anyway.
 */
function withSecret({ secret }: Live, { outcome, reason }: Verdict): Verdict {
  if (!secret) return { outcome, reason };
  const said = [secret, reason].filter(Boolean).join("; ");
  return { outcome, reason: outcome === "ticket_problem" ? `${reason}\n\n${secret}` : said };
}

interface Context {
  limits: RunLimits;
  input: Awaited<ReturnType<typeof routingInput>>;
  now: Date;
}

/** Why a run didn't make the user's picks, for them to read; null when there is nothing plain to say. */
function whyMissed({ outcome, reason }: Verdict): string | null {
  if (outcome === "ticket_problem") return `Its agent says: “${agentLine(reason ?? "", "", 400)}”`;
  if (outcome === "superseded") return "Other commits came into its pull request meanwhile.";
  return plainWhy(reason) ?? null;
}

/**
 * Whether a run that ended was to change its PR to the answers the user picked, and that is all that
 * comes of it: a problem its agent has with that is no problem with finished work. Not when the PR holds a
 * secret, which the user must see to first.
 */
function tasteSettles(
  store: TicketStore,
  ticket: RoutedTicket,
  attempt: Attempt,
  end: Verdict,
  { input, now }: Pick<Context, "input" | "now">,
): boolean {
  if (!store.isTasteRun(attempt)) return false;
  if (SECRET_IN_PR.test(end.reason ?? "")) {
    store.missTastes(ticket, null);
    return false;
  }
  const built = !queuedTastes(store, ticket).length;
  const stops = stopsBy(end) !== null;
  afterTaste(store, ticket, { built, why: whyMissed(end), stops, input, now });
  return true;
}

/** Has the ticket's reason say that its bug was never shown, or, once it was, no longer. */
export function noteUnshown(
  store: TicketStore,
  { repo, number, route }: RoutedTicket,
  unshown: boolean,
) {
  if (!route || (!unshown && !route.reason.includes(NOT_SHOWN))) return;
  const own = route.reason.replaceAll(`; ${NOT_SHOWN}`, "");
  store.setRoute(repo, number, { ...route, reason: unshown ? `${own}; ${NOT_SHOWN}` : own });
}

/**
 * Whether a run got to its own end, so that what it disputes is its last word: also one whose commit was on
 * its way to the PR as its engine died, however its end is recorded. Not when its PR holds a secret.
 */
const cameToAnEnd = (store: TicketStore, attempt: Attempt, end: Verdict & { pr: number | null }) =>
  end.pr !== null ||
  (!SECRET_IN_PR.test(end.reason ?? "") && (end.outcome === "failed" || store.hasPushed(attempt)));

/** Why a run that just ended leaves its ticket with the user, whatever else it did; null when it doesn't. */
function endsWithUser(store: TicketStore, attempt: Attempt, end: Verdict & { pr: number | null }) {
  if (end.outcome === "ticket_problem") {
    const says = `attempt ${attempt.attempt} says the ticket is wrong, unclear or impossible`;
    return `${says}: ${end.reason}`;
  }
  return cameToAnEnd(store, attempt, end) ? usersToSettle(store, attempt) : null;
}

/**
 * Gives the user a ticket in review whose run handed its work in after they took their yes back (stopRun),
 * before a check of it is paid for; answers whether it did.
 */
function stoppedLate(
  store: TicketStore,
  { repo, number }: TicketKey,
  pr: number | null,
  now: Date,
): boolean {
  if (pr === null || store.yes(repo, number)) return false;
  toUser(store, { repo, number }, `you stopped it as it handed in PR #${pr}`, now);
  return true;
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
  if (tasteSettles(store, ticket, attempt, end, { input, now })) {
    return stoppedLate(store, ticket, end.pr, now);
  }
  const users = endsWithUser(store, attempt, end);
  if (users !== null) {
    toUser(store, ticket, users, now);
    return true;
  }
  if (handedParts(store, { ...attempt, ...end })) {
    return afterPieces(store, ticket, { most: limits.max_failed_attempts, input, now });
  }
  if (end.outcome === "pr" || end.pr !== null) {
    // A PR is there to review, however the run ended.
    store.setState(repo, number, "in_review", now);
    const isUsers = stoppedLate(store, ticket, end.pr, now);
    const unshown = end.reason?.includes(NOT_SHOWN) === true;
    noteUnshown(store, store.routedTicket(repo, number) ?? ticket, unshown);
    return isUsers;
  }
  if (PLANNED.includes(end.outcome)) {
    afterPlan(store, ticket, now);
    return false;
  }
  const look = store.lastLook(repo, number);
  if (look?.attempt === attempt.attempt) {
    return afterLastLook(store, ticket, { why: look.why, input, now });
  }
  const fixing = attempt.fix_pr ? ` (fixing PR #${attempt.fix_pr})` : "";
  const what = `attempt ${attempt.attempt}${fixing} ${end.outcome}: ${end.reason ?? "no reason given"}`;
  const most = limits.max_failed_attempts;
  return nextTry(store, ticket, {
    what,
    before: "retry after ",
    most,
    input,
    stops: stopsBy(end),
    now,
  });
}
