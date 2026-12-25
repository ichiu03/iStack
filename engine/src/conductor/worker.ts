// The worker port: what every agent adapter implements, so the conductor runs Claude Code, Codex,
// Devin or any other agent the same way. The Runner (run.ts) owns budgets, recording and where
// the ticket goes next; an adapter owns everything about its agent, isolation included: Claude
// Code's adapter (claude-adapter.ts) makes a private clone, an agent with its own VM makes none.
// See docs/architecture.md, "Runs".
import type { Attempt, CloudState, PlanWords } from "../api.ts";
import type { Gh } from "../gh.ts";
import type { Tokens } from "../ledger/ledger.ts";
import type { PriceTable } from "../ledger/prices.ts";
import type { Row } from "../mistakes.ts";
import type { ReviewResult } from "../review/result.ts";
import type { BranchChange } from "./branch-files.ts";
import type { PrClash } from "./clash-run.ts";
import type { IsolationPlaces } from "./isolation.ts";
import type { LeftOut } from "./left-out.ts";
import type { NotTaken } from "./piece-going.ts";
import type { NewPiece, TakenFiles, TicketBranch, Whole } from "./piece-rows.ts";
import type { TrivialAnswer } from "./trivial.ts";
import type { Undone } from "./undo-words.ts";

/**
 * What a fix run (attempt.fix_pr) changes its PR for: what a review found, or the answers the user picked to
 * its questions of taste, on whatever its branch holds.
 */
export type Fix = { pr: number } & (ReviewFix | { picks: Picked[] });

export interface ReviewFix {
  /** The PR's head the review judged, and the commit the run must start from. */
  head: string;
  review: ReviewResult;
  /** What clashes as its run starts, for one that settles a clash (its adapter says so). */
  clash?: PrClash;
}

/** Another answer the user picked to a question of taste, all in the agent's own words. */
export interface Picked {
  question: string;
  now: string;
  wanted: string;
}

/** A question of taste on the ticket's work, with the answer it has now, which may be the user's. */
export interface Left {
  question: string;
  answer: string;
  theirs: boolean;
}

/**
 * Thrown by `pr()` for a fix run whose PR was merged, closed or pushed to while it ran: nothing
 * was pushed, the ticket goes back to review, and it isn't the worker's failure.
 */
export class Superseded extends Error {}

/**
 * Thrown by `pr()` when something outside the run (the network, GitHub) kept its work from being
 * handed in (isOutside): it isn't the worker's failure.
 */
export class Outside extends Error {}

/**
 * Thrown by a cloud run that GitHub clearly won't start, also through its end when the job there couldn't
 * open what it was sent: no agent ran, and the ticket can run here.
 */
export class NoCloud extends Error {}

/** Thrown for the usage of a run that can't have cost anything: no agent was ever started or asked for. */
export class NothingRan extends Error {}

/** What a run on GitHub's machines gets besides (cloud-adapter.ts). */
export interface CloudPlaces {
  /** Where the engine keeps what it asked GitHub for, and the key to the answer: for the user alone. */
  folder: string;
  /** Notes where the run is, for the window. */
  state(state: CloudState): void;
  /** Notes what its conversation says it cost: only an estimate, since the agent could have written it. */
  estimate(usd: number): void;
  /**
   * Shorter in tests: between looks for the run as it is started, how many, between looks at it, and
   * how long GitHub must have listed none before it is asked again, or not shown one it had named before
   * that is given up on; and between looks for what it sent while it works (`sentMs`).
   */
  timing?: Record<"findMs" | "finds" | "pollMs" | "againMs" | "goneMs", number> & {
    sentMs?: number;
  };
  /** The job's own public key, which what it is sent is sealed to; undefined until it is set up. */
  jobKey(): Promise<string | undefined>;
}

/** The conversation a run goes on with: that of an earlier run of its ticket, by the same agent. */
export interface Resume {
  /** The run it is from, and how that one and any since went, oldest first. */
  attempt: number;
  since: Pick<Attempt, "attempt" | "outcome" | "reason" | "pr">[];
  /** Its file, which only the engine may read: nothing of it goes into a log, a brief or an error. */
  file: string;
  /** The log of the run it is from, to find what the engine noted of that run beside it. */
  log: string;
  /** That run only planned, so it was never told how to build. */
  planned: boolean;
}

/** A plan as its build gets it: the user okayed it, or autopilot went on without that. */
export type BuiltPlan = PlanWords & { unread?: true };

/** What a run that only plans is to change in the ticket's last plan, as the user said it. */
export interface PlanAgain {
  words: PlanWords;
  asked: string | null;
}

/** What a run that only plans handed in. */
export interface Planned {
  /** Its plan as it wrote it; null when it wrote none. */
  text: string | null;
  /** Whether it committed changes all the same; null when that can't be told. */
  committed: boolean | null;
}

/** What the engine gives a run's adapter, besides the attempt. */
export interface WorkerContext {
  attempt: Attempt;
  /** The issue's title and body: the ticket the worker is briefed with. */
  title: string;
  body: string;
  /**
   * Set for a fix run. `attempt.branch` is then the PR's own branch: start from its head, and push
   * only a fast-forward of it. Open no second PR.
   */
  fix?: Fix;
  /** The work an earlier try of the ticket left without handing it in, for this one to use. */
  saved?: SavedWork;
  /**
   * The ticket's own branch, which the run works on, once small pull requests of its earlier runs go into it;
   * `some`: at least one has; `news`: what became of those, for its brief;
   * `small`: their pull requests' numbers.
   */
  own?: TicketBranch & { some: boolean; news: string; small: number[] };
  /** It may put a question about the product to the user; and what became of those its ticket has had. */
  asks?: boolean;
  asked?: string;
  /** The questions of taste already left on what the ticket's PR holds: none is to be left again. */
  left?: Left[];
  /**
   * The conversation to go on with, told only what is new. An agent that can't takes the whole brief
   * instead, and the log says so.
   */
  resume?: Resume;
  /** Says whether the run did go on with `resume`. */
  resumed?(yes: boolean): void;
  /**
   * Says which commit the run is about to push to its branch, just before it does: any other commit on
   * its PR is someone else's. For an adapter that never says, the Runner takes the PR's as it is then.
   */
  pushing?(commit: string): void;
  /**
   * Says that a fix run made nothing, and answers whether it is done all the same, as it disputes what the
   * check found (`Said.disputed`).
   */
  onlyDisputes?(): boolean;
  /**
   * Called with what the run is about to push, once that passed every check and before any of it is pushed.
   * `read` answers the files its whole branch changes. Throws NotTrivial when the run says its change is
   * trivial and iStack doesn't take it as that: then nothing is pushed. Answers whether it was taken as that.
   */
  weigh?(read: () => Promise<BranchChange>): Promise<boolean>;
  /** What an earlier run that called the ticket's change trivial was answered. */
  trivial?: TrivialAnswer;
  /**
   * Says that the run handed in proof alone, as its review asked for nothing else (asksOnlyProof), so its
   * PR is still at this commit, which is then reviewed again.
   */
  provedOnly?(head: string): void;
  /**
   * The last look after the ticket's last failed try: read-only, nothing of it is pushed or saved, and
   * its answer is `looked`. How each try went, oldest first.
   */
  look?: { tries: string[] };
  /** The merge of an earlier run's PR that broke the default branch and was undone: this run redoes it. */
  undone?: Undone;
  /**
   * The run only plans, for the user to okay: read-only, nothing of it is pushed or saved, and its answer
   * is `planned`. `before` is the plan it is to change, if there is one.
   */
  plan?: { before?: PlanAgain };
  /** The plan the run builds. */
  okayed?: BuiltPlan;
  /** The agent's process is another one now, with this id. */
  moved?(pid: number): void;
  /** Appends lines to the run's log. */
  log(...lines: string[]): void;
  /** The run's dollars so far (API list-price equivalent), as the adapter learns them. */
  spent(usd: number): void;
  /** The user's corrections that iStack keeps for the repo, as rows of its log (mistakesSection). */
  corrected?(): Row[];
  /**
   * Puts the rough versions the ticket names in a folder under `dir`, for a run on this Mac to read, and
   * answers its brief's part on them; "" for none. They never leave this Mac.
   */
  rough?(dir: string): Promise<string>;
  /**
   * The folder of the pstack the run works by (pstack/newest.ts); the one iStack ships when left out. For one
   * that goes on with a conversation, the one that began with, the commit `began`, while runs may work by it.
   */
  pstack?(began?: string): Promise<string>;
  /** The engine's own files a worker may neither read nor write. */
  engineFiles: string[];
  /** Folders it may not read but for its own places in them: other repos' work is there (kept-places.ts). */
  shut?: string[];
  /** The engine's places, tools and environment (see RunnerDeps). */
  deps: WorkerDeps;
  /** The GitHub login gh is signed in as: whose PRs count as the engine's. */
  login(): Promise<string | null>;
  prices(): Promise<PriceTable>;
  /** Set for a run in the cloud. */
  cloud?: CloudPlaces;
}

/** The parts of the Runner's dependencies an adapter may use. */
export interface WorkerDeps {
  gh: Gh;
  env: NodeJS.ProcessEnv;
  isolation: IsolationPlaces;
  claudeProjects: string;
  /** The most a snapshot fetch from a run's clone may take, and SIGTERM's grace before SIGKILL. */
  fetchMs: number;
  graceMs: number;
}

/** An earlier try whose work is saved in the mirror (savedRef), and how it ended, in a sentence. */
export interface SavedWork {
  attempt: number;
  why: string;
  /** The branch this run starts from has moved on since that work began (its adapter says so). */
  moved?: boolean;
  /** Where a run can go on from it; without it, or `back`, the work is only given as a tag. */
  point?: SavePoint;
  /** What of it couldn't be saved. */
  left?: LeftOut[];
  /** The log of the run that left it. */
  log?: string;
  /** The ticket's text has changed since that run started (its adapter says so). */
  rewritten?: boolean;
  /** It is back in the run's clone as it was left: commits as commits, the rest uncommitted (its adapter says so). */
  back?: boolean;
}

/** A run's work as it is saved: enough to put it back as it was. */
export interface SavePoint {
  /** All of it, in one commit (savedRef): `tip` itself when nothing was uncommitted. */
  commit: string;
  /** The run's own last commit, and the one it began from. */
  tip: string;
  base: string;
  /** The default branch's commit it merges in, for a run that settles a clash. */
  merged?: string;
  /** A hash of the ticket's text as the work began, however many runs have gone on with it since. */
  ticket?: string;
}

/** What became of the work of a run that handed in no PR: the commit it is saved as, and why any of it isn't. */
export interface Saved {
  saved: string | null;
  lost: string | null;
  /** What is saved is neither what the run started from nor what a run of the ticket saved before. */
  further: boolean;
  /** The files and commits it leaves out, each with why. */
  left?: LeftOut[];
  /** Where the next run can go on from. */
  point?: SavePoint;
  /** The run itself went on from an earlier save, so the next one goes on from this, further or not. */
  wentOn?: boolean;
  /** Not all of it could be saved, for a reason that isn't in it: its clone is kept, to try again (saveAgain). */
  kept?: boolean;
}

/** What a run said besides its PR, in its own words; null for what it didn't say. */
export interface Said {
  /** Why its ticket is wrong, unclear or impossible. */
  problem: string | null;
  /** Other problems it spotted (readDrafts). */
  drafts: string | null;
  /** Questions of taste it answered itself (readTastes). */
  taste?: string | null;
  /** What it asks the user about the product (takeQuestions). */
  questions?: string | null;
  /** Of a fix run: which problem of the check isn't one, and why. */
  disputed?: string | null;
  /** Why the whole change is trivial, so that it was made without pstack. */
  trivial?: string | null;
}

/** What a run's usage was, for its ledger row. */
export interface WorkerUsage {
  models: string[];
  effort: string[];
  tokens: Tokens;
  usd: number;
  sessions: string[];
}

/** How a run that ended on its own went, as far as the agent says. */
export interface WorkerOutcome {
  /** Why it didn't finish well (it reported an error, or exited non-zero); absent when it did. */
  failure?: string;
  /**
   * What ended it, when that wasn't its own doing: something `outside` it (the model's API, the
   * plan's limit), its `budget`, all that a run in the cloud may use, or a
   * `crash` of the agent's own process.
   */
  cause?: "outside" | "budget" | "crash";
  /** Each action it was denied, once, in words. */
  denied: string[];
  /**
   * The dollars the agent itself says it cost, for when its usage can't be read or priced. Never those
   * of the earlier runs whose conversation it goes on with.
   */
  usd?: number;
}

/** One run of an agent, from start (or takeover) to its PR and cleanup. */
export interface WorkerRun {
  /**
   * What the run asks the user so far, as it wrote it, and how it is told what became of that, while it works
   * (questions.ts). Absent for an agent that can't be: it hears in its next run.
   */
  asking?(): Promise<string | null>;
  /** Answers since when it can read it, by the clock of its files; null when it can't. */
  answers?(text: string): Promise<number | null>;
  /** When it last wrote the text of its pull request, by that clock; null when it has none. */
  wrote?(): Promise<number | null>;
  /**
   * Sets up its isolation and starts the agent; resolves once it runs, with a promise that
   * resolves when it ends (on its own or stopped). Throws why it couldn't start.
   */
  start(): Promise<{ ended: Promise<void> }>;
  /** Its process id, once started, so a restarted engine can stop it; absent when it has none. */
  readonly pid?: number;
  /** Takes over a run an engine that is gone left: stops it, if it still runs. */
  recover(): Promise<void>;
  /**
   * Goes on with a run that outlives its engine, as `start` does; null when there is nothing to go on
   * with, and it is taken over as any other. `stopping`: the user had stopped it. Absent for an agent
   * whose runs end with their engine.
   */
  pickUp?(): Promise<{ ended: Promise<void>; stopping: boolean } | null>;
  /**
   * The engine is going: "left" when the run goes on without it, for the next engine to pick up, after
   * which `start` or `ended` settles and nothing is to be recorded; "over" when it has ended, and only
   * needs recording; null when it has to be stopped. Absent as `pickUp` is.
   */
  leave?(): "left" | "over" | null;
  /** Its end is recorded: deletes what `pickUp` went by. */
  forget?(): Promise<void>;
  /**
   * Counts what it and its helpers have spent since the last look (`spent`), and answers whether anything was
   * heard of them. Absent for an agent that says both by itself.
   */
  look?(): Promise<boolean>;
  /** Asks it to stop (a pause, engine shutdown). Resolves once asked. */
  stop(): Promise<void>;
  /** Stops at once whatever a stop left running; for an engine about to exit. */
  kill(): void;
  /** After it ended: stops what it left running, before anything of it is read. */
  settle(): Promise<void>;
  /** How it went: read once it has ended. */
  outcome(): WorkerOutcome;
  /**
   * The PR it opened: one already open for its branch, else, if it ended well (`opened`), the
   * one it asked for. Null when there is none; throws why it couldn't open one.
   *
   * What every adapter must hold to (docs/architecture.md, "Invariants"): a PR only in the
   * run's own repo (never a fork's) and only on the attempt's branch; opened by the engine's
   * login or the vendor's app, never with a token the worker could read; never when `opened` is
   * false (a stopped or failed run); no labels, ever; and its body closing only the run's own
   * issue (prBody). Before anything is pushed, the adapter checks what its agent wrote: every
   * object scanned for secrets, its history descending from the base, within PUSH_LIMITS. The
   * Runner then scans the PR's diff and body as GitHub shows them (findSecret) and fails the run
   * on a hit, whatever the adapter did.
   *
   * For a fix run (`attempt.fix_pr`), the PR is that one, and only if the run pushed to it: null
   * when `opened` is false or it pushed nothing; `Superseded` when the PR is no longer open at the
   * commit the run started from. `note` is what the engine has to say of the work in the PR's text.
   */
  pr(opened: boolean, note?: string): Promise<number | null>;
  /**
   * What it hands in for its ticket's own branch: the small pull requests it wrote, however it ended, and, if
   * it ended well (`well`), the whole they add up to. Nothing of it is pushed: every commit is checked as `pr`
   * checks one, and kept in the mirror. Null for a run that hands in none, whose work goes the way of `pr`.
   * Read once, before `pr`; absent when its agent can't. `had` are those `goingPieces` took: only what is on
   * top of them is answered.
   */
  pieces?(well: boolean, note?: string, had?: TakenFiles): Promise<Handed | null>;
  /**
   * The small pull requests it has written on top of `had` while it works on, checked and kept as `pieces` does, and
   * which of its files weren't taken. Null when nothing can be taken now, or there is nothing new to look at.
   */
  goingPieces?(had: TakenFiles): Promise<GoingHanded | null>;
  /** Tells it what became of them, and answers when, by the clock of its files; null when it can't be told. */
  pieceNews?(text: string): Promise<number | null>;
  /** What it said besides its PR. Read once, before `pr`; absent when its agent can't say any. */
  said?(): Promise<Said>;
  /**
   * Saves what it committed and what it left uncommitted, before `discard`, for a run that handed in
   * no PR: null when there is nothing. Only work that passes the checks a push does is saved. Throws, or
   * answers `kept`, when it failed for something else: the clone is then not to be discarded. Absent when the
   * adapter can't.
   */
  save?(): Promise<Saved | null>;
  /**
   * Tries again what `save` couldn't, from a run's clone that was kept for that, by whichever engine: as it, it
   * throws when that still isn't for something in the work. Absent when the adapter can't.
   */
  saveAgain?(): Promise<Saved | null>;
  /**
   * Saves what it has committed so far while it goes on, or answers null when that is nothing new. What is
   * uncommitted isn't read: the agent may be writing it. Absent when the adapter can't.
   */
  saveNow?(): Promise<Saved | null>;
  /** Whether it had to show its ticket's bug on the old version first (proof-brief.ts). */
  showsBug?(): Promise<boolean>;
  /** What a last look found, in the agent's words; null when it said nothing. */
  looked?(): Promise<string | null>;
  /** What a run that only plans handed in. Absent when its agent can't plan. */
  planned?(): Promise<Planned>;
  /**
   * The file its conversation is in, once it has said something new, to keep for the ticket's next run;
   * null when it hasn't. Absent when its agent can't go on with one.
   */
  conversation?(): Promise<string | null>;
  /**
   * Removes its isolation, but not its copy when `keepCopy`: that holds something nowhere else. Answers
   * what couldn't be removed, or null.
   */
  discard(keepCopy?: boolean): Promise<string | null>;
  /** Its usage for the ledger; throws when there is none (it never got going). */
  usage(): Promise<WorkerUsage>;
}

/** What a run hands in for its ticket's own branch, and the commit it started from. */
export interface Handed {
  base: string;
  pieces: NewPiece[];
  whole: Whole | null;
  /** Why the whole it asked for can't be taken, though its pieces can. */
  problem?: string;
}

/** What a run handed in while it works on. */
export interface GoingHanded {
  base: string;
  pieces: NewPiece[];
  refused: NotTaken[];
}

/** An agent the conductor can run: the one thing to add, beside its registry entry. */
export interface WorkerAdapter {
  /** Its name under `agents:` in `.istack/agents.yaml`. */
  readonly agent: string;
  run(context: WorkerContext): WorkerRun;
  /** The same agent on GitHub's machines (`context.cloud` is set). Absent when it can't run there. */
  cloud?(context: WorkerContext): WorkerRun;
}
