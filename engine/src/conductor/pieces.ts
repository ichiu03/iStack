// The watch that opens, checks and lands a ticket's small pull requests, also while the run that hands them in
// works on, and once that has ended opens the one big pull request they add up to. It acts only for a ticket that
// waits for that (piece-words.ts, `piecesWaiting`) and whose yes still holds: one that is held or stopped lands nothing. Each
// step is noted before GitHub is asked for it, and looks for what is there already, so an engine that goes on
// after one that died opens nothing twice and loses nothing. See docs/architecture.md, "Small pull requests".

import { kindsFound } from "../alfred/found-twice.ts";
import type { RoutedTicket, TicketKey } from "../api.ts";
import { forRepo } from "../gh.ts";
import { type ReviewSettings, readReviewSettings, readRunLimits } from "../registry.ts";
import type { Holds } from "../repos.ts";
import { NOT_STARTED, runLink } from "../review/ci-end.ts";
import { type PrView, readCi, viewPr } from "../review/gather.ts";
import type { CiResult, Reviewer } from "../review/port.ts";
import { reviewerNamed } from "../review/reviewers.ts";
import { isOutsideOn } from "../wrong-with.ts";
import { noYes } from "./again.ts";
import { NO_DAY, noDayFor, untilLimit } from "./check-limit.ts";
import { toolEnv } from "./claude-worker.ts";
import { type MoneyLimit, moneyLimit, startLimits } from "./dispatch.ts";
import { NOT_SHOWN } from "./evidence.ts";
import { type Answer, checkPiece } from "./piece-check.ts";
import {
  branchOf,
  closePiece,
  findPiece,
  type GithubDeps,
  Held,
  headOfItsOwn,
  isLanded,
  LEFT_OUT,
  makeBranch,
  moveBranch,
  openPiece,
  openWhole,
  pushWhole,
  Theirs,
} from "./piece-github.ts";
import { afterNoPr, afterPieces, askAgain } from "./piece-next.ts";
import type { PieceRow, TicketBranch } from "./piece-rows.ts";
import { isPending, piecesInCheck, piecesWaiting, type Waiting } from "./piece-words.ts";
import { withAnswers } from "./questions.ts";
import { stopLeft } from "./reviews.ts";
import { type RoutingInput, routingInput, toUser } from "./route.ts";
import { NEEDS_USER_LABEL, noteUnshown, ownerRuns, processStart, type Runner } from "./run.ts";
import { secretInPr } from "./secrets.ts";
import { inStore, type TicketStore } from "./store.ts";
import { Watch } from "./watch.ts";

const POLL_MS = 30_000;
/** How long GitHub may take to start CI on a small pull request, before the rest goes into the big one. */
const NO_CI_MS = 20 * 60_000;
/** How long its CI may take then, with the wait for a machine: every job of it has a limit well below. */
const LONG_CI_MS = 90 * 60_000;
/** How long GitHub gets to show a landed one as merged, before the engine closes it. */
const MERGED_MS = 2 * 60_000;
/**
 * The most small pull requests in CI or a check at once, over all tickets of a repo: those of one that is off,
 * or that GitHub refuses, stay open, and would take the places of every other's. A ticket has one.
 */
const MOST_OPEN = 2;
/** How often one step may come to nothing for a reason that isn't GitHub or the network being away. */
const MOST_TRIES = 2;

/** Why a piece whose check an engine left has no answer, once its tries are used up (#dropAbandoned). */
const CUT_OFF = "iStack was cut off as it was checked, and it had been tried before";

const isSame = (one: TicketKey, other: TicketKey) =>
  one.repo === other.repo && one.number === other.number;

export interface PiecesDeps {
  /** Its store, registry, settings, gh and environment are the watch's too, and its owner. */
  runner: Runner;
  repo: string;
  /** The reviewers this engine can run, as the big pull request's. */
  reviewers: readonly Reviewer[];
  /** Why it takes no next step now; one that is under way goes on to its end. */
  holds?: Holds;
  /** Shorter in tests. */
  pollMs?: number;
}

const message = (error: unknown) => (error as Error).message;
const idOf = ({ number, attempt, n }: PieceRow) => `${number}-${attempt}-${n}`;

/** What becomes of a piece that is over, with the reason; `user`: why its ticket is the user's now. */
interface Over {
  state: "landed" | "no" | "folded" | "theirs";
  reason?: string;
  user?: string;
}

/** Why CI that has no result after `waited` gives none; null while it may still come. */
function noCi({ state, conclusion }: CiResult, waited: number): string | null {
  if (state === "missing") return waited < NO_CI_MS ? null : "GitHub started no CI on it";
  if (conclusion === "cancelled") return "its CI was cancelled";
  return waited < LONG_CI_MS ? null : "its CI came to no end";
}

/** Notes that a piece is over, and what that makes of those above it. */
function noteOver(store: TicketStore, piece: PieceRow, { state, reason }: Over, at: string): void {
  store.changePiece(piece, { state, answered_at: at, ...(reason && { reason }) });
  if (state === "landed") return;
  const rest = state === "folded" ? "folded" : "stopped";
  for (const above of store.piecesOf(piece).filter(isPending)) {
    store.changePiece(above, { state: rest, answered_at: at });
  }
}

export class Pieces extends Watch<PiecesDeps> {
  /** The checks this engine has going. */
  readonly #checks = new Map<string, { abort: AbortController; end: Promise<void> }>();
  readonly #said = new Map<string, string>();
  #turn: Promise<void> = Promise.resolve();

  constructor(deps: PiecesDeps) {
    super(deps, POLL_MS);
  }

  /** Stops the checks that run too; each is done again by the next engine. */
  override async stop(): Promise<void> {
    const over = super.stop();
    for (const { abort } of this.#checks.values()) abort.abort();
    await Promise.all([over, this.idle()]);
  }

  /** Resolves once the checks it started have ended and been acted on. */
  async idle(): Promise<void> {
    while (this.#checks.size) await Promise.all([...this.#checks.values()].map(({ end }) => end));
  }

  async poll(): Promise<void> {
    try {
      await this.#dropAbandoned();
      await this.#closeLeft();
      const tickets = this.#withStore((store) =>
        store
          .tickets()
          .filter((one) => one.repo === this.deps.repo && this.#waiting(store, one) !== undefined),
      );
      this.#stopChecks(tickets);
      for (const ticket of tickets) {
        if (this.stopped) return;
        await this.#look(ticket);
      }
    } catch (error) {
      this.#say("all", message(error));
    }
  }

  #withStore<T>(work: (store: TicketStore) => T): T {
    return inStore(this.deps.runner.deps.storeFile, work);
  }

  /** One write transaction. */
  #tx<T>(work: (store: TicketStore) => T): T {
    return this.#withStore((store) => store.transaction(() => work(store)));
  }

  #now = (): Date => this.deps.runner.now();

  #say(what: string, words: string): void {
    if (this.#said.get(what) === words) return;
    this.#said.set(what, words);
    console.error(`istack engine: small pull requests (${what}): ${words}`);
  }

  /** GitHub and git for one step of a ticket, each push and pull request only while it still waits for that. */
  async #github(waiting: Waiting): Promise<GithubDeps> {
    const { gh, isolation, env } = this.deps.runner.deps;
    const input = await this.#input();
    const { number } = waiting.run;
    const still = () => {
      const may = this.#withStore((store) => this.#may(store, waiting, input));
      if (!may || this.stopped) throw new Held(`#${number} may not go on now`);
    };
    return { gh, isolation, env: toolEnv(env), still };
  }

  async #login(): Promise<string> {
    const login = await this.deps.runner.login();
    if (!login) throw new Error("gh doesn't say whose login it has");
    return login;
  }

  #input() {
    const { registryFile, settingsFile } = this.deps.runner.deps;
    return routingInput(registryFile, settingsFile, this.deps.runner.agents);
  }

  /**
   * What the ticket waits for now, while it may go on: read again before each thing done on GitHub. While its run
   * works, or its end is being recorded, that is only a part.
   */
  #waiting(store: TicketStore, key: TicketKey, was?: Waiting): Waiting | undefined {
    const state = store.ticket(key.repo, key.number)?.state;
    if (state !== "approved" && state !== "running") return undefined;
    const now = piecesWaiting(store, key);
    if (state === "running" && !now?.piece) return undefined;
    if (!was) return now;
    const same =
      now?.run.attempt === was.run.attempt &&
      now.piece?.n === was.piece?.n &&
      now.piece?.state === was.piece?.state;
    return same ? now : undefined;
  }

  /** Whether the ticket still waits for that, and has a yes for it as it is now: also after its user pressed Stop. */
  #may(store: TicketStore, waiting: Waiting, input: RoutingInput): boolean {
    const ticket = store.routedTicket(waiting.run.repo, waiting.run.number);
    if (!ticket || !this.#waiting(store, ticket, waiting)) return false;
    return noYes(store, ticket, input) === null;
  }

  /** One ticket, one at a time, so that no step is taken twice: a check that ends looks at its own too. */
  #look(key: TicketKey): Promise<void> {
    const look = this.#turn.then(() => this.#next(key));
    this.#turn = look.catch(() => {});
    return look;
  }

  /** The next step of the one thing the ticket waits for. */
  async #next(key: TicketKey): Promise<void> {
    if (await this.deps.holds?.()) return;
    const what = `#${key.number}`;
    const input = await this.#input();
    const waiting = this.#tx((store) => {
      const ticket = store.routedTicket(key.repo, key.number);
      const now = ticket && this.#waiting(store, ticket);
      const held = now && noYes(store, ticket, input);
      // One whose run works is asked for its yes once that has ended.
      if (held && ticket.state === "approved") askAgain(store, ticket, held, this.#now());
      if (held) this.#stopCheckOf(key);
      return held ? undefined : now;
    });
    if (!waiting) return;
    try {
      await (waiting.piece ? this.#step(waiting.piece, waiting) : this.#whole(waiting));
      this.#said.delete(what);
    } catch (error) {
      if (error instanceof Held) return;
      this.#say(what, message(error));
      await this.#failed(waiting, error).catch((again) => this.#say(what, message(again)));
    }
  }

  #step(piece: PieceRow, waiting: Waiting): Promise<void> {
    if (piece.state === "open" && piece.tries >= MOST_TRIES) {
      return this.#over(waiting, { state: "folded", reason: CUT_OFF });
    }
    if (piece.state === "open") return this.#follow(piece, waiting);
    if (piece.state === "checking") return Promise.resolve();
    return piece.state === "landing" ? this.#land(piece, waiting) : this.#open(piece, waiting);
  }

  #branchOf(key: TicketKey): TicketBranch {
    const own = this.#withStore((store) => store.ticketBranch(key));
    if (!own) throw new Error(`#${key.number} has no branch of its own`);
    return own;
  }

  /**
   * A step that threw: the user's where someone else had a hand in it. What GitHub or the network being away
   * can't explain is tried once more, and then goes without: a piece into the big pull request, and the big
   * one back to its agent, who hears why.
   */
  async #failed(waiting: Waiting, error: unknown): Promise<void> {
    const { run, piece } = waiting;
    const { gh } = this.deps.runner.deps;
    const why = message(error);
    if (error instanceof Theirs) {
      if (piece) await this.#over(waiting, { state: "theirs", reason: why });
      else await this.#toUser(waiting, `attempt ${run.attempt} waiting: someone else ${why}`);
      return;
    }
    if (await isOutsideOn(gh, run.repo, error)) return;
    if (piece) {
      const tries = piece.tries + 1;
      this.#tx((store) => store.changePiece(piece, { tries }));
      if (tries >= MOST_TRIES) await this.#over(waiting, { state: "folded", reason: why });
      return;
    }
    const own = this.#branchOf(run);
    this.#tx((store) => store.changeBranch(own, { tries: own.tries + 1 }));
    if (own.tries + 1 >= MOST_TRIES) {
      await this.#noPr(waiting, `its one big pull request couldn't be opened: ${why}`);
    }
  }

  /** Has the ticket go on after a run whose big pull request can't be opened. */
  async #noPr(waiting: Waiting, why: string): Promise<void> {
    const { run } = waiting;
    const [limits, input] = await Promise.all([
      readRunLimits(this.deps.runner.deps.registryFile),
      this.#input(),
    ]);
    const after = { most: limits.max_failed_attempts, input, now: this.#now() };
    const isUsers = this.#tx((store) => {
      const ticket = store.routedTicket(run.repo, run.number);
      if (!ticket || !this.#waiting(store, ticket, waiting)) return false;
      return afterNoPr(store, ticket, { run, why }, after);
    });
    if (isUsers) await this.#label(run.number);
  }

  /** Gives the ticket to the user for that reason, unless it has gone on since. */
  async #toUser(waiting: Waiting, why: string): Promise<void> {
    const { repo, number } = waiting.run;
    const gave = this.#tx((store) => {
      const ticket = store.routedTicket(repo, number);
      if (!ticket || !this.#waiting(store, ticket, waiting)) return false;
      if (ticket.state === "running") return false; // its run is still at it
      store.setState(repo, number, "running", this.#now()); // where a run's end goes on from
      toUser(store, ticket, why, this.#now());
      return true;
    });
    if (gave) await this.#label(number);
  }

  async #label(number: number): Promise<void> {
    const { gh } = this.deps.runner.deps;
    const label = ["issue", "edit", String(number), "--add-label", NEEDS_USER_LABEL];
    await forRepo(
      gh,
      this.deps.repo,
    )(label).catch((error) => this.#say(`#${number}`, message(error)));
  }

  /**
   * Notes that a piece is over, and what that makes of those above it: none of them lands after a no, or after
   * someone else's hand in it, and all go into the big one when nobody could answer. Then moves the ticket on,
   * in the same transaction, once it waits for none. Nothing is noted when it isn't what it was.
   */
  async #over(waiting: Waiting, { state, reason, user }: Over): Promise<void> {
    const piece = waiting.piece as PieceRow;
    const { repo, number } = piece;
    const [limits, input] = await Promise.all([
      readRunLimits(this.deps.runner.deps.registryFile),
      this.#input(),
    ]);
    const now = this.#now();
    const isUsers = this.#tx((store) => {
      const ticket = store.routedTicket(repo, number);
      const same = store.piecesOf(piece).find((one) => one.n === piece.n);
      if (!ticket || same?.state !== piece.state) return false;
      noteOver(store, piece, { state, reason }, now.toISOString());
      if (ticket.state !== "approved" || piecesWaiting(store, ticket)) return false;
      if (user) {
        store.setState(repo, number, "running", now);
        toUser(store, ticket, user, now);
        return true;
      }
      return afterPieces(store, ticket, { most: limits.max_failed_attempts, input, now });
    });
    if (isUsers) await this.#label(number);
  }

  /** Opens a piece's pull request into the ticket's branch, once there is room for one more in CI. */
  async #open(piece: PieceRow, waiting: Waiting): Promise<void> {
    const settings = await readReviewSettings(this.deps.runner.deps.registryFile);
    const reviewer = this.#reviewer(settings);
    // With nobody to check it, it goes the way all work goes that nobody handed in as pieces.
    if (typeof reviewer === "string" && piece.state === "handed") {
      return this.#over(waiting, { state: "folded", reason: reviewer });
    }
    const login = await this.#login();
    const claimed = this.#tx((store) => {
      if (!this.#waiting(store, piece, waiting)) return false;
      // Not those of a ticket that is held: it may never go on.
      const others = store
        .openPieces()
        .filter(
          (one) => one.repo === piece.repo && !isSame(one, piece) && this.#waiting(store, one),
        );
      if (others.length >= MOST_OPEN) return false;
      store.changePiece(piece, { state: "opening", over: false });
      return true;
    });
    if (!claimed) return;
    piece.state = "opening";
    const own = this.#branchOf(piece);
    const github = await this.#github(waiting);
    if (!own.on_github) {
      await makeBranch(github, own);
      this.#tx((store) => store.changeBranch(own, { on_github: true }));
      own.on_github = true;
    }
    const pr = await openPiece(github, login, { piece, own, run: waiting.run });
    const opened_at = this.#now().toISOString();
    this.#tx((store) =>
      store.changePiece(piece, { state: "open", pr, opened_at, over: false, tries: 0 }),
    );
  }

  /** What GitHub has the piece as; throws when someone else pushed to it, closed it or turned it elsewhere. */
  async #asPushed(piece: PieceRow, own: TicketBranch): Promise<PrView> {
    const pr = await viewPr(this.deps.runner.deps.gh, piece.repo, piece.pr as number);
    const what = `small pull request #${pr.number}`;
    if (pr.state !== "OPEN")
      throw new Theirs(`${pr.state === "MERGED" ? "merged" : "closed"} ${what}`);
    if (pr.headRefOid !== piece.tip) throw new Theirs(`pushed to ${what}. ${LEFT_OUT}`);
    if (pr.baseRefName !== own.branch) throw new Theirs(`turned ${what} into ${pr.baseRefName}`);
    return pr;
  }

  /** Looks at a piece whose CI runs, and starts its check once that has finished. */
  async #follow(piece: PieceRow, waiting: Waiting): Promise<void> {
    const { gh } = this.deps.runner.deps;
    const { repo, pr } = piece;
    await this.#asPushed(piece, this.#branchOf(piece));
    const ci = await readCi(gh, repo, piece.tip as string);
    if (ci.state === "missing" || ci.state === "pending") {
      const waited = this.#now().getTime() - Date.parse(piece.opened_at ?? "");
      const reason = noCi(ci, waited);
      if (reason) await this.#over(waiting, { state: "folded", reason });
      return;
    }
    if (ci.state === "unstarted") {
      const reason = `${NOT_STARTED}: ${runLink(repo, ci.runId as number)}`;
      await this.#over(waiting, { state: "folded", reason });
      return;
    }
    const secret = await secretInPr(forRepo(gh, repo), pr as number);
    if (secret) {
      const what = `its PR #${pr} holds what looks like a secret: ${secret}`;
      await this.#over(waiting, { state: "no", reason: what, user: what });
      return;
    }
    await this.#check(piece, waiting, ci.state);
  }

  /** The reviewer to ask, or why there is none, which is no answer. */
  #reviewer(settings: ReviewSettings): Reviewer | string {
    const paused = this.#withStore((store) => store.reviewPause(this.deps.repo)) !== undefined;
    if (!settings.enabled) return "reviews are off";
    if (paused) return "reviews are paused";
    const none = `no reviewer is named ${settings.adapter}`;
    return reviewerNamed(this.deps.reviewers, settings.adapter) ?? none;
  }

  /** Claims a check of the piece and starts it, once the checks' slot is free and the day has room. */
  async #check(piece: PieceRow, waiting: Waiting, ci: "green" | "red"): Promise<void> {
    const { runner } = this.deps;
    const [settings, limits, owner, input] = await Promise.all([
      readReviewSettings(runner.deps.registryFile),
      startLimits(runner.deps),
      runner.owner(),
      this.#input(),
    ]);
    const reviewer = this.#reviewer(settings);
    if (typeof reviewer === "string" && ci === "green") {
      await this.#over(waiting, { state: "folded", reason: reviewer });
      return;
    }
    const own = this.#branchOf(piece);
    const started_at = this.#now().toISOString();
    const noes = this.#tx((store) => {
      if (this.stopped || !this.#may(store, waiting, input)) return null;
      const busy = store.openReviews().length + piecesInCheck(store) >= settings.concurrency;
      // With CI red no agent runs: that takes no slot and costs nothing.
      if (ci === "green" && (busy || moneyLimit(store, limits, this.#now()))) return null;
      store.keepCheckCost(piece);
      store.changePiece(piece, {
        ...{ state: "checking", owner_pid: owner.pid, owner_started: owner.started },
        ...{ pid: null, pid_started: null, started_at, usd: 0 },
      });
      return store.openNoes(own);
    });
    if (!noes) return;
    const abort = new AbortController();
    const asked = typeof reviewer === "string" ? NOBODY : reviewer;
    const now = { ...piece, state: "checking" as const, started_at };
    const end = this.#judge(now, { ...waiting, piece: now }, { ci, asked, noes, abort })
      .catch((error) => this.#say(`#${piece.number}`, message(error)))
      .finally(() => this.#checks.delete(idOf(piece)));
    this.#checks.set(idOf(piece), { abort, end });
  }

  /** One check to its end, or until the daily limit is reached, and what its answer makes of the piece. */
  async #judge(
    piece: PieceRow,
    waiting: Waiting,
    {
      ci,
      asked: reviewer,
      noes,
      abort,
    }: { ci: "green" | "red"; asked: Reviewer; noes: PieceRow[]; abort: AbortController },
  ): Promise<void> {
    const { signal } = abort;
    const { repo, number } = piece;
    const [ticket, approved, kinds] = this.#withStore((store) => [
      store.routedTicket(repo, number) as RoutedTicket,
      withAnswers(store, piece, store.approvedBody(repo, number)?.text ?? null),
      kindsFound(store, repo),
    ]);
    const started = (pid: number) => {
      processStart(pid)
        .then((at) => at && this.#tx((s) => s.changePiece(piece, { pid, pid_started: at })))
        .catch((error) => this.#say(`#${number}`, message(error)));
    };
    // Its user may have pressed Stop since it was claimed, as GitHub was read.
    const may = async () => {
      const input = await this.#input().catch(() => null);
      const still = input && this.#withStore((store) => this.#may(store, waiting, input));
      if (!still) abort.abort();
    };
    const spent = (usd: number) =>
      this.#tx((store) => store.setPieceSpent(piece, usd, this.#now()));
    const its = piece as PieceRow & { pr: number; tip: string };
    const { deps } = this.deps.runner;
    const check = checkPiece(deps, {
      ...{ ticket, piece: its, approved, noes, kinds, reviewer, signal, started, spent, may },
    });
    let limited = null as MoneyLimit | null;
    const stop = (at: MoneyLimit) => {
      limited = at;
      abort.abort();
    };
    const got = await (ci === "red" ? check : untilLimit(deps, stop, check)).catch((error) => ({
      ...{ usd: null, answer: undefined, error },
    }));
    // Null when nobody can tell: it stays at what was last seen of it.
    if (got.usd !== null) spent(got.usd);
    if (limited) return this.#limited(piece, waiting, limited);
    if (signal.aborted) return this.#again(piece, piece.tries);
    if (!got.answer) {
      this.#say(`#${number}`, message(got.error));
      if (await isOutsideOn(deps.gh, repo, got.error)) return this.#again(piece, piece.tries);
    }
    await this.#answered(piece, waiting, got.answer ?? { is: "none", why: message(got.error) });
  }

  /**
   * One stopped at the daily limit is done again when there is room, from its start, and no try of it is used;
   * its ticket is the user's once that was so two days in a row.
   */
  async #limited(piece: PieceRow, waiting: Waiting, at: MoneyLimit): Promise<void> {
    this.#again(piece, piece.tries);
    const { repo, number, pr } = piece;
    const of = { repo, number, head: piece.tip as string };
    if (!this.#tx((store) => noDayFor(store, of, at, this.#now()))) return;
    const now = { ...waiting, piece: { ...piece, state: "open" as const } };
    await this.#toUser(now, `the check of small pull request #${pr} ${NO_DAY}`);
  }

  /** Has a piece whose check came to nothing checked again. */
  #again(piece: PieceRow, tries: number): void {
    const free = { owner_pid: null, owner_started: null, pid: null, pid_started: null };
    this.#tx((store) => {
      const now = store.piecesOf(piece).find((one) => one.n === piece.n);
      if (now?.state === "checking") store.changePiece(piece, { state: "open", tries, ...free });
    });
  }

  async #answered(piece: PieceRow, waiting: Waiting, answer: Answer): Promise<void> {
    if (answer.is === "none") {
      const tries = piece.tries + 1;
      if (tries < MOST_TRIES) return this.#again(piece, tries);
      await this.#over(waiting, { state: "folded", reason: answer.why });
      return;
    }
    if (answer.is === "no") {
      await this.#over(waiting, { state: "no", reason: answer.why });
      return;
    }
    this.#tx((store) => {
      const now = store.piecesOf(piece).find((one) => one.n === piece.n);
      if (now?.state !== "checking") return;
      store.tellCheck(piece);
      store.changePiece(piece, { state: "landing", tries: 0 });
    });
    await this.#look(piece);
  }

  /**
   * Moves the ticket's branch to the piece's commit, while its pull request is still what was checked and the
   * ticket still waits.
   */
  async #land(piece: PieceRow, waiting: Waiting): Promise<void> {
    const own = this.#branchOf(piece);
    const tip = piece.tip as string;
    const github = await this.#github(waiting);
    if (!(await isLanded(github, own, tip))) {
      await this.#asPushed(piece, own);
      await moveBranch(github, own, tip);
    }
    this.#tx((store) => store.changeBranch(own, { landed: tip }));
    await this.#over(waiting, { state: "landed" });
  }

  /** Opens the ticket's one big pull request, of all its pieces and what its run did after them. */
  async #whole(waiting: Waiting): Promise<void> {
    const { run } = waiting;
    const { repo, number } = run;
    const own = this.#branchOf(run);
    const login = await this.#login();
    const github = await this.#github(waiting);
    // Also one whose number GitHub never answered: it may have been opened.
    const small = this.#withStore((store) => store.ticketPieces(run)).some(
      (one) => (one.pr !== null || !one.over) && one.tip === own.tip,
    );
    let tip = own.tip as string;
    if (small) {
      tip = await headOfItsOwn(github, run, tip);
      this.#tx((store) => store.changeBranch(own, { tip }));
    }
    const may = this.#tx((store) => {
      if (this.stopped || !this.#waiting(store, run, waiting)) return false;
      store.keepOwnCommit(run, tip, run.attempt);
      return true;
    });
    if (!may) return;
    await pushWhole(github, own, tip);
    this.#tx((store) => store.changeBranch(own, { landed: tip, on_github: true, has_work: true }));
    const pr = await openWhole(github, login, { own, run });
    this.#tx((store) => store.changeBranch(own, { opened: pr }));
    const secret = await secretInPr(forRepo(this.deps.runner.deps.gh, repo), pr);
    if (secret) {
      return this.#toUser(
        waiting,
        `attempt ${run.attempt} waiting: its PR #${pr} holds what looks like a secret: ${secret}`,
      );
    }
    this.#tx((store) => {
      const ticket = store.routedTicket(repo, number);
      if (!ticket || !this.#waiting(store, ticket, waiting)) return;
      store.handedInAs(run, pr);
      store.changeBranch(own, { pr });
      const now = this.#now();
      store.setState(repo, number, "running", now);
      noteUnshown(store, ticket, own.body?.includes(NOT_SHOWN) === true);
      store.setState(repo, number, "in_review", now);
    });
  }

  /** Ends the check of a ticket that is held while its run works. */
  #stopCheckOf({ number }: TicketKey): void {
    for (const [id, { abort }] of this.#checks) if (id.startsWith(`${number}-`)) abort.abort();
  }

  /** Ends the checks of tickets that were held or stopped meanwhile. */
  #stopChecks(waiting: readonly TicketKey[]): void {
    const numbers = new Set(waiting.map(({ number }) => String(number)));
    for (const [id, { abort }] of this.#checks) {
      if (!numbers.has(id.split("-")[0] ?? "")) abort.abort();
    }
  }

  /** Whether an engine sees to a piece's check: this one, for this repo or in another's watch, or another. */
  async #hasEngine(piece: PieceRow): Promise<boolean> {
    const { repo, owner_pid, owner_started } = piece;
    const { pid, started } = await this.deps.runner.owner();
    if (owner_pid === pid && owner_started === started) {
      return repo !== this.deps.repo || this.#checks.has(idOf(piece));
    }
    return !!owner_pid && ownerRuns({ owner_pid, owner_started: owner_started ?? "" });
  }

  /**
   * Has the checks that an engine that is gone left done again; each counts at what was last seen of its cost, and
   * is a try without an answer: it may be what ended that engine. After the last, `#step` sees to the piece.
   */
  async #dropAbandoned(): Promise<void> {
    // Of any repo, as they all hold the one slot.
    const open = this.#withStore((store) => store.openPieces());
    for (const piece of open.filter(({ state }) => state === "checking")) {
      if (await this.#hasEngine(piece)) continue;
      await stopLeft(piece);
      this.#again(piece, piece.tries + 1);
    }
  }

  /**
   * Closes the small pull requests that are over: GitHub shows one that landed as merged by itself, soon after.
   * One that can't be closed now is closed later: nothing waits for it.
   */
  async #closeLeft(): Promise<void> {
    for (const piece of this.#withStore((store) => store.leftOpen(this.deps.repo))) {
      if (this.stopped) return;
      await this.#close(piece).catch((error) => this.#say(branchOf(piece), message(error)));
    }
    // And a big one its ticket never got to go on with, once the issue is closed.
    for (const own of this.#withStore((store) => store.leftWhole(this.deps.repo))) {
      if (this.stopped) return;
      await this.#closeWhole(own).catch((error) => this.#say(own.branch, message(error)));
    }
  }

  async #close(piece: PieceRow): Promise<void> {
    const isNew = this.#now().getTime() - Date.parse(piece.answered_at ?? "") < MERGED_MS;
    const pr = piece.pr ?? (await this.#numberOf(piece));
    if (!pr && isNew) return; // GitHub's list can be a while behind
    const isMerging = piece.state === "landed" && isNew;
    const added = pr ? await this.#closePr(piece, pr, isMerging) : false;
    if (added !== null) this.#tx((store) => store.changePiece(piece, { over: true, pr, added }));
  }

  /** Closes its pull request; answers whether someone else had pushed to it. Null while GitHub has yet to show it as merged. */
  async #closePr(piece: PieceRow, pr: number, isMerging: boolean): Promise<boolean | null> {
    const { gh } = this.deps.runner.deps;
    const { state, headRefOid } = await viewPr(gh, piece.repo, pr);
    if (state === "OPEN" && isMerging) return null;
    if (state === "OPEN") await closePiece(gh, piece.repo, pr);
    return state !== "MERGED" && headRefOid !== piece.tip;
  }

  /** The number of a piece's pull request that GitHub never answered; null when it shows none. */
  async #numberOf(piece: PieceRow): Promise<number | null> {
    const run = this.#withStore((store) => store.attempts(piece.repo, piece.number)).find(
      ({ attempt }) => attempt === piece.attempt,
    );
    const { gh } = this.deps.runner.deps;
    return (await findPiece(gh, await this.#login(), piece, run?.branch ?? "")) ?? null;
  }

  async #closeWhole(own: TicketBranch): Promise<void> {
    const { gh } = this.deps.runner.deps;
    const pr = own.opened as number;
    if ((await viewPr(gh, own.repo, pr)).state === "OPEN") await closePiece(gh, own.repo, pr);
    this.#tx((store) => store.changeBranch(own, { opened: null }));
  }
}

/** Stands in where none is asked: with CI red no reviewer runs. */
const NOBODY: Reviewer = {
  name: "none",
  review: async () => {
    throw new Error("no reviewer to ask");
  },
};
