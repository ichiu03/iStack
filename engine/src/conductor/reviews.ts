// The review watch: while a ticket is `in_review`, polls gh for its PR's head and CI's run on it, has
// the reviewer `review.adapter` names judge each head once, and again when a run hands in proof alone
// (review-judge.ts), acts on the verdict (verdict.ts), and posts the one review comment. Also notices a PR merged or closed while its
// ticket waits on it. Everything that reaches GitHub is this file's plain code; the reviewer only
// answers. See docs/architecture.md, "Reviewer".
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attempt, EvidencePage, RoutedTicket, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { type ReviewSettings, readReviewSettings, readRunLimits } from "../registry.ts";
import type { Holds } from "../repos.ts";
import {
  markStale,
  orShort,
  postOnce,
  postReview,
  renderReview,
  wordless,
} from "../review/comment.ts";
import { doneCheck, leftToUser } from "../review/done-check.ts";
import { readFacts } from "../review/facts.ts";
import { type PrView, readCi, viewPr } from "../review/gather.ts";
import type { Asked } from "../review/group.ts";
import { outsideComment, outsideResult } from "../review/outside.ts";
import { plain } from "../review/plain.ts";
import type { Reviewer } from "../review/port.ts";
import { CLASH, OUTSIDE, type ReviewResult } from "../review/result.ts";
import { reviewerNamed } from "../review/reviewers.ts";
import { LIFT, readNames } from "../settings.ts";
import { keepPictures } from "../try/kept-pictures.ts";
import { checkWaits } from "./again.ts";
import { NO_DAY, noDayFor, untilLimit } from "./check-limit.ts";
import { readChecksChanged } from "./check-lines.ts";
import { clashResult, KEPT, prClash } from "./clash-run.ts";
import { settledFirst } from "./clash-turns.ts";
import { clashWaits, NO_CHECKS, ONLY_GITHUB } from "./clashes.ts";
import { descendants, signal as signalAll } from "./claude-adapter.ts";
import { toolEnv } from "./claude-worker.ts";
import { removeTemp } from "./delete.ts";
import { type MoneyLimit, startLimits } from "./dispatch.ts";
import { disputeComment, disputeMarker } from "./dispute.ts";
import { evidenceOf, keptFiles } from "./evidence-kept.ts";
import { type Asking, groupFor, type Now, stillEnough } from "./group.ts";
import { defaultTip, mirrorNow } from "./isolation.ts";
import { testsNote } from "./okayed-tests.ts";
import {
  askFor,
  noteAnswer,
  noteRefused,
  outsiderOf,
  type Seat,
  saysSo,
  seatOf,
  stillAsks,
  waitFor,
  withSeat,
} from "./outside-review.ts";
import { foundIn, foundLast } from "./piece-check.ts";
import { piecesInCheck } from "./piece-words.ts";
import { CHANGED, type Head, noteHead, prWaits } from "./pr-waits.ts";
import { withAnswers } from "./questions.ts";
import { type Bill, failedReview, type Judged, judgeReview } from "./review-judge.ts";
import type { Discard, NewReview, Review } from "./review-rows.ts";
import { cantBeUndone } from "./risk.ts";
import { routingInput, toUser, withdraw } from "./route.ts";
import { ownerRuns, processStart, type Runner } from "./run.ts";
import { secretInPr } from "./secrets.ts";
import { inStore, openStore, type TicketStore } from "./store.ts";
import { changeOf, queuedTastes } from "./taste.ts";
import { asRated } from "./turns.ts";
import { mainFirst } from "./undo-words.ts";
import {
  applyVerdict,
  type ClaimTerms,
  claimReview,
  dodgesFound,
  keepClash,
  keepOutside,
  toReview,
  type VerdictContext,
} from "./verdict.ts";
import { watch } from "./watch.ts";

export interface ReviewsDeps {
  /** Its store, registry, settings, gh and environment are the watch's too, and its owner. */
  runner: Runner;
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** The reviewers this engine can run, one adapter each (review/reviewers.ts). */
  reviewers: readonly Reviewer[];
  /** What keeps new checks from that repo, though one that runs goes on to its end; nothing when left out. */
  holds?: Holds;
  /** Shorter in tests: between polls, and between done checks of a PR that isn't done. */
  timing?: { pollMs: number; recheckMs: number };
}

const TIMING = { pollMs: 30_000, recheckMs: 5 * 60_000 };
/** How often one commit's review may run and come to nothing the engine can keep. */
const MOST_FAILURES = 2;
/** How often one commit's review may be cut short by its engine stopping. */
const MOST_STOPS = 3;
/** A review that runs no reviewer, for CI red: it costs nothing, so no cap holds it. */
const FREE: ClaimTerms = { cap: null };

/** A ticket the watch looks at: in review, waiting on a fix of its PR, or sent to the user. */
interface Watched {
  ticket: RoutedTicket;
  attempt: Attempt;
  pr: number;
}

type Finished = Exclude<Judged, string | { broken: string }>;

/** What a verdict is acted on with, before the PR is asked whether it waits for the user. */
type Context = Omit<VerdictContext, "held">;

/** A review about to start: what it needs besides the store. */
interface Claimed extends Watched {
  review: NewReview;
  settings: ReviewSettings;
  context: Context;
  /** CI's result on the commit: no reviewer runs on red. */
  ci: "green" | "red";
  reviewer: Reviewer;
  /** What to ask of the group; null for a ticket that gets one fresh agent. */
  group: Asked | null;
  /** How risky the change is, by its label and its files, as the check starts; null when nobody rated it. */
  level: string | null;
  /** The one try a paused reviewer gets from each engine start: if it can review, resume. */
  trial: boolean;
}

/** How long GitHub may say that a PR clashes with a base that git merges it into: after that it won't change. */
const CATCHES_UP_MS = 10 * 60_000;

const id = ({ repo, number }: TicketKey) => `${repo}#${number}`;
/** Names a review: its ticket and commit. */
const headId = (review: NewReview) => `${id(review)}@${review.head}`;
const message = (error: unknown) => (error as Error).message;

/** Why the daily limit holds a review up, and when it starts. */
function cappedWords({ cap, usual, unknown }: ClaimTerms): string {
  if (unknown !== undefined) return `${unknown}; it starts once that is put right`;
  if (cap === 0)
    return `the daily limit is $0, so nothing may run; it starts ${usual ? "tomorrow, or " : ""}once you ${LIFT}`;
  return `the daily limit of $${cap} is reached; it starts when there is room, or tomorrow`;
}

/** The PR the watch follows for a ticket: its last run's, or the one it waits to change. */
function prToWatch(store: TicketStore, { repo, number, state }: RoutedTicket): number | null {
  if (state === "awaiting_approval" || state === "approved") {
    return changeOf(store, { repo, number })?.pr ?? null;
  }
  if (state !== "in_review" && state !== "needs_user") return null;
  return store.attempts(repo, number).findLast((one) => one.pr !== null)?.pr ?? null;
}

/**
 * Moves a ticket whose PR was merged or closed, unless it stopped waiting on that PR, or that merge was
 * undone since: then its work isn't in, whatever GitHub says of the PR.
 */
export function settlePr(
  store: TicketStore,
  { repo, number }: TicketKey,
  { pr, merged }: { pr: number; merged: boolean },
  now: Date,
): void {
  const ticket = store.routedTicket(repo, number);
  if (!ticket || prToWatch(store, ticket) !== pr) return;
  if (!merged && ticket.state === "needs_user") return; // the user has it already
  if (merged && store.undoneMerges({ repo, number }).some((one) => one.pr === pr)) return;
  toReview(store, ticket, now);
  if (merged) store.setState(repo, number, "merged", now);
  else toUser(store, ticket, `PR #${pr} was closed without merging`, now);
}

/**
 * The done check on the repo's PR `pr`. For one a conductor run opened: with the stored verdict, and
 * by the ticket it was run for, with the body the user approved.
 */
export async function evidence(
  store: TicketStore,
  gh: Gh,
  repo: string,
  pr: number,
): Promise<EvidencePage> {
  const ticket = store.ticketOfPr(repo, pr);
  const body = ticket && store.approvedBody(repo, ticket.number)?.text;
  const review = ticket && store.latestReview(repo, ticket.number);
  const approved =
    ticket && typeof body === "string"
      ? { number: ticket.number, title: ticket.title, body }
      : undefined;
  const at = { storeFile: store.file };
  const [facts, kept] = await Promise.all([
    readFacts(gh, repo, pr, approved),
    ticket && keptFiles(evidenceOf(at), ticket),
  ]);
  const judged = review?.pr === pr ? review.result : null;
  const page = doneCheck({ ...facts, ...(kept && { kept }) }, judged);
  return ticket ? { ...page, flags: [...page.flags, ...dodgesFound(store, ticket)] } : page;
}

/** The done check on a PR, with what it does to the tests and checks, for the window. */
export async function evidenceShown(
  store: TicketStore,
  gh: Gh,
  repo: string,
  pr: number,
  outside = "",
): Promise<EvidencePage> {
  const own = await evidence(store, gh, repo, pr);
  const number = store.ticketOfPr(repo, pr)?.number;
  const of = { repo, number: number ?? 0, pr, head: own.pr.head };
  // Asked once iStack's own check passes, as before a merge.
  const waits = number !== undefined && own.done && outside;
  const page = waits ? withSeat(store, of, await seatOf(store, gh, of, outside), own) : own;
  return { ...page, checks: await readChecksChanged(gh, repo, pr, page) };
}

/** Sends a ticket still in review to the user: its PR passed its review, and isn't all proven. */
export function unproven(
  store: TicketStore,
  { repo, number, pr }: Pick<NewReview, "repo" | "number" | "pr">,
  why: string,
  now: Date,
): void {
  if (store.ticket(repo, number)?.state !== "in_review") return;
  toUser(store, { repo, number }, `PR #${pr} passed its review, but isn't all proven: ${why}`, now);
}

/** The PR as GitHub has it now, for the group's rules (group.ts). */
const asNow = (number: number, { headRefOid, baseRefName }: PrView): Now => ({
  ...{ pr: number, head: headRefOid, base: baseRefName },
});

/** Stands in where none is asked: CI red is a `fix` before any reviewer is. */
const NONE: Reviewer = {
  name: "none",
  review: async () => {
    throw new Error("no reviewer to ask");
  },
};

/**
 * Stops the reviewer (or Alfred) an engine that is gone left running, with all it started: only a
 * process that started when the row says, so one that reused its pid is never touched.
 */
export async function stopLeft({
  pid,
  pid_started,
}: Pick<Review, "pid" | "pid_started">): Promise<void> {
  if (!pid || !pid_started || (await processStart(pid)) !== pid_started) return;
  const tree = [pid, ...(await descendants(pid))];
  signalAll(tree, "SIGKILL", tree);
}

export class Reviews {
  readonly #deps: ReviewsDeps;
  readonly #stop = new AbortController();
  /** The reviews this engine is running, by ticket. */
  readonly #running = new Map<
    string,
    { head: string; base: NewReview["base"]; abort: AbortController; end: Promise<void> }
  >();
  /** Heads whose review failed before the reviewer ran: when to try again, and why it failed. */
  readonly #later = new Map<string, { after: number; why: string }>();
  /** When each ticket sent to the user was last looked at. */
  readonly #looked = new Map<string, number>();
  /** The head and base of each PR that GitHub says clash and git merges, since when. */
  readonly #clean = new Map<string, { of: string; since: number }>();
  /** What was so of a ticket when its `ship` was last found to be enough, or not. */
  readonly #enough = new Map<string, string>();
  /** The last thing said of each ticket, so a poll that keeps failing says so once. */
  readonly #said = new Map<string, string>();
  /** The ticket whose review ended in `error`, if the last reviewer to end did. */
  #unfinished?: string;
  /** Whether reviews were paused when this engine started, and no reviewer has run since. */
  #trial?: boolean;
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: ReviewsDeps) {
    this.#deps = deps;
  }

  get #gh() {
    return this.#deps.runner.deps.gh;
  }

  get #timing() {
    return this.#deps.timing ?? TIMING;
  }

  #now(): Date {
    return this.#deps.runner.deps.now?.() ?? new Date();
  }

  #withStore<T>(work: (store: TicketStore) => T): T {
    return inStore(this.#deps.runner.deps.storeFile, work);
  }

  /** Polls now, then every `pollMs`, until `stop`. */
  start(): void {
    this.#loop = watch(this.#stop.signal, this.#timing.pollMs, () => this.poll());
  }

  /** Stops polling and every review it runs; each is discarded, for the next engine to run again. */
  async stop(): Promise<void> {
    this.#stop.abort();
    this.#abortAll();
    await this.#loop;
    await this.idle();
  }

  #abortAll(): void {
    for (const { abort } of this.#running.values()) abort.abort();
  }

  /** Whether automatic reviews are switched on: while they aren't, nothing is written to GitHub. */
  async #enabled(): Promise<boolean> {
    return (await readReviewSettings(this.#deps.runner.deps.registryFile)).enabled;
  }

  /** Whether a check may start: they are switched on, and nothing keeps new work from the repo. */
  async #mayStart(): Promise<boolean> {
    return (await this.#enabled()) && !(await this.#deps.holds?.());
  }

  /** Whether the repo's reviews go by themselves now: on, and not paused. */
  async #reviewing(repo: string): Promise<boolean> {
    if (!(await this.#mayStart())) return false;
    return this.#withStore((store) => store.reviewPause(repo) === undefined);
  }

  /** Resolves once every review this watch started has ended and been recorded. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.all([...this.#running.values()].map(({ end }) => end));
    }
  }

  /**
   * One look at every ticket in review or waiting on a fix, starting the reviews that are due.
   * Never throws: what fails (gh offline, say) leaves the ticket as it was, for the next poll.
   */
  async poll(): Promise<void> {
    try {
      const { repo } = this.#deps;
      this.#dropRetired(); // before anything is awaited: as the engine starts, before it can merge
      this.#trial ??= this.#withStore((store) => store.reviewPause(repo) !== undefined);
      await this.#dropAbandoned();
      // Settings that can't be read, as while they are being edited, stop no review that is running.
      if (!(await this.#enabled().catch(() => true))) this.#abortAll();
      const held = await this.#deps.holds?.();
      for (const watched of held ? [] : this.#withStore((store) => this.#watched(store))) {
        if (this.#stop.signal.aborted) return;
        await this.#look(watched).then(
          () => this.#waits(watched.ticket, null),
          (error) => this.#waits(watched.ticket, message(error)),
        );
      }
      for (const review of this.#withStore((store) => this.#unposted(store))) {
        if (await this.#leftToUs(review)) await this.#post(review);
      }
    } catch (error) {
      this.#say("reviews", message(error));
    }
  }

  /**
   * Withdraws the `ship` of a reviewer this engine no longer has from each ticket still in review, so
   * its PR is checked again: a reader's word doesn't pass what is now to be run.
   */
  #dropRetired(): void {
    const { repo, reviewers } = this.#deps;
    this.#withStore((store) => {
      for (const { number, state } of store.tickets().filter((one) => one.repo === repo)) {
        const last = state === "in_review" ? store.latestReview(repo, number) : undefined;
        const ours = reviewers.some(({ name }) => name === last?.adapter);
        if (last?.verdict === "ship" && !ours) store.withdrawReview(last);
      }
    });
  }

  #say(about: string, what: string): void {
    if (this.#said.get(about) === what) return;
    this.#said.set(about, what);
    console.error(`istack engine: review of ${about}: ${what}`);
  }

  /** Keeps why a ticket's review hasn't started, for the app and the engine's log; null clears it. */
  #waits(ticket: TicketKey, why: string | null): void {
    const { repo, number } = ticket;
    if (why === null) this.#said.delete(id(ticket));
    else this.#say(id(ticket), why);
    this.#withStore((store) => {
      const now = why === null ? null : plain(why);
      if (store.reviewWait(repo, number) !== now) store.setReviewWait({ repo, number }, now);
    });
  }

  /** Whether to look at a ticket now; one sent to the user only for a merge, so less often. */
  #due(ticket: RoutedTicket): boolean {
    if (ticket.state !== "needs_user") return true;
    const now = this.#now().getTime();
    if (now - (this.#looked.get(id(ticket)) ?? 0) < this.#timing.recheckMs) return false;
    this.#looked.set(id(ticket), now);
    return true;
  }

  #watched(store: TicketStore): Watched[] {
    const ours = store.routedTickets().filter((ticket) => ticket.repo === this.#deps.repo);
    return ours.flatMap((ticket) => {
      if (!this.#due(ticket)) return [];
      const pr = prToWatch(store, ticket);
      const attempt = store.attempts(ticket.repo, ticket.number).findLast((one) => one.pr === pr);
      return pr && attempt ? [{ ticket, attempt, pr }] : [];
    });
  }

  /** The tickets' last verdicts whose comment isn't on the PR yet (gh failed, or the engine stopped). */
  #unposted(store: TicketStore): Review[] {
    const { repo } = this.#deps;
    return store.tickets().flatMap((ticket) => {
      const last = ticket.repo === repo && store.latestReview(repo, ticket.number);
      const posting = this.#running.has(id(ticket));
      const due = last && last.comment_id === null && !last.stale && !posting;
      return due && ticket.state !== "merged" ? [last] : [];
    });
  }

  /** Whether a review is this engine's, or that of an engine that is gone. */
  async #leftToUs(review: Review): Promise<boolean> {
    const { pid, started } = await this.#deps.runner.owner();
    const ours = review.owner_pid === pid && review.owner_started === started;
    // Another repo's is on the list of that repo's own watch, beside this one, so it is none of ours.
    if (ours) return review.repo === this.#deps.repo;
    return !(await ownerRuns(review));
  }

  /**
   * Discards the reviews an engine that is gone left open, so their heads are reviewed again: after
   * stopping the reviewer's own process. What was last seen of its cost stays counted.
   */
  async #dropAbandoned(): Promise<void> {
    for (const review of this.#withStore((store) => store.openReviews())) {
      if (this.#running.has(id(review)) || !(await this.#leftToUs(review))) continue;
      await stopLeft(review);
      this.#discard(review, { usd: null, failed: true });
    }
  }

  #discard(review: NewReview, how: Pick<Discard, "usd"> & Partial<Discard>): void {
    const end = { failed: false, stopped: false, ended_at: this.#now().toISOString(), ...how };
    this.#withStore((store) => store.discardReview(review, end));
  }

  /** One ticket: what its PR is now, then whatever that makes due. */
  async #look(watched: Watched): Promise<void> {
    const { ticket, pr: number } = watched;
    const { repo } = ticket;
    const pr = await viewPr(this.#gh, repo, number);
    const head = pr.headRefOid;
    const running = this.#running.get(id(ticket));
    const same = running?.head === head && running.base === pr.baseRefName;
    if (running && (pr.state !== "OPEN" || !same)) running.abort.abort();
    if (pr.state !== "OPEN") return this.#settled(ticket, number, pr.state === "MERGED");
    // Noted before a fix run can rewrite the description.
    const said = { tickets: [], body: pr.body, files: [] };
    this.#withStore((store) => cantBeUndone(store, { repo, pr: number }, said));
    await this.#sayDisputes(ticket, number);
    if (ticket.state === "needs_user") return this.#putAway(ticket); // reviewed again only when asked
    const last = await this.#lastReview(ticket, number, head);
    if (ticket.state !== "in_review") return this.#fixWaiting(ticket, last, pr);
    if (running) return;
    await this.#noteHead(ticket, pr, last);
    await this.#noteCi(ticket, number, head);
    await this.#inReview(watched, last, pr);
  }

  /** A PR in review that nothing reviews now: acts on what was said of its head, or has it reviewed. */
  async #inReview(watched: Watched, last: Review | undefined, pr: PrView): Promise<void> {
    const { ticket } = watched;
    const stands = last?.head === pr.headRefOid && (await this.#stands(ticket, last, pr));
    const moves = stands && last.verdict !== "ship"; // its verdict has the ticket's next step already
    if (!moves && (await this.#clashed(watched, pr))) return;
    if (stands) return this.#judgedAlready(ticket, last);
    await this.#begin(watched, pr);
  }

  /**
   * Puts what the ticket's builders dispute on the PR, a comment for each, once: when GitHub doesn't take one
   * the next look tries again, and one it took is never put back, so the user can delete it. Meanwhile the
   * store has the words, and the group is given those.
   */
  async #sayDisputes(ticket: RoutedTicket, pr: number): Promise<void> {
    const { repo, number } = ticket;
    const unsaid = this.#withStore((store) => store.unsaidDisputes(repo, number));
    if (!unsaid.length || !(await this.#enabled())) return;
    try {
      for (const one of unsaid) {
        const marker = disputeMarker(ticket, one);
        const post = (body: string) => postOnce(this.#gh, repo, pr, { marker, body });
        await orShort(post, disputeComment(ticket, one), disputeComment(ticket, one, false));
        this.#withStore((store) => store.saidDispute(ticket, one.attempt));
      }
    } catch (error) {
      this.#say(`${id(ticket)}'s disputes`, message(error));
    }
  }

  /** Whether what a review said of the PR's head still holds; one that no longer does stops counting. */
  async #stands(ticket: RoutedTicket, last: Review, pr: PrView): Promise<boolean> {
    if (last.stale || this.#otherBase(last, pr)) return false;
    return !(await this.#outgrown(ticket, last, pr));
  }

  /**
   * Whether a review judged the PR against another branch than it goes into now, so not the changes
   * it would bring: it then no longer counts. One from before the store kept the branch stands.
   */
  #otherBase(review: Review, pr: PrView): boolean {
    if (review.base === null || review.base === pr.baseRefName) return false;
    this.#withStore((store) => store.withdrawReview(review));
    return true;
  }

  /**
   * The ticket's last review, marked stale here if it judged another commit, and on the PR once
   * reviews are on.
   */
  async #lastReview(ticket: RoutedTicket, pr: number, head: string): Promise<Review | undefined> {
    const { repo, number } = ticket;
    const last = this.#withStore((store) => store.latestReview(repo, number));
    if (!last || last.head === head || last.marked) return last;
    const on = await this.#enabled();
    if (on) await markStale(this.#gh, repo, pr, head);
    this.#withStore((store) => store.staleReviews({ repo, number, head }, on));
    return { ...last, stale: true };
  }

  /** The user merged or closed the PR, whatever the ticket was waiting for. */
  #settled(key: TicketKey, pr: number, merged: boolean): void {
    this.#withStore((store) =>
      store.transaction(() => settlePr(store, key, { pr, merged }, this.#now())),
    );
    this.#putAway(key);
  }

  /** One with the user whose issue isn't open work now, and whose PR didn't merge: nothing is left to do. */
  #putAway({ repo, number }: TicketKey): void {
    this.#withStore((store) =>
      store.transaction(() => {
        const now = store.ticket(repo, number);
        if (now?.state !== "needs_user" || now.github === "open") return;
        withdraw(store, now, this.#now());
      }),
    );
  }

  /**
   * A ticket waiting on a fix goes back to review once its PR has commits the review never saw, or
   * once what asked for the fix is gone on the same commit: CI's failure, a clash, or what the outside
   * reviewer asked to change; then it wasn't a
   * round. One that waits to be changed to an answer the user picked isn't for this, whatever that review said.
   */
  async #fixWaiting(ticket: RoutedTicket, last: Review | undefined, pr: PrView): Promise<void> {
    const { repo, number } = ticket;
    const head = pr.headRefOid;
    const same = last?.head === head;
    // Its fix began and they took their yes back: then this PR waits for a new one, even with nothing left to fix.
    const isTheirs = (store: TicketStore) =>
      same &&
      !store.yes(repo, number) &&
      (store.lastAttempt(repo, number)?.started_at ?? "") > last.started_at;
    const waits = (store: TicketStore) =>
      store.pendingFix(repo, number) !== null &&
      !queuedTastes(store, ticket).length &&
      !isTheirs(store);
    if (!this.#withStore(waits)) return; // looked at for its merge only
    if (same && !(await this.#gone(repo, last, pr))) return;
    this.#withStore((store) =>
      store.transaction(() => {
        if (!waits(store)) return;
        const state = store.ticket(repo, number)?.state;
        if (state !== "awaiting_approval" && state !== "approved") return;
        if (same) store.withdrawReview({ repo, number, head });
        toReview(store, ticket, this.#now());
      }),
    );
  }

  /**
   * Whether a fix that no reviewer of iStack's asked for has nothing to fix any more: CI passes, nothing
   * clashes, or the outside reviewer has taken back what it asked for, or has no seat any more.
   */
  async #gone(repo: string, { result, head, pr }: Review, { mergeable }: PrView): Promise<boolean> {
    if (result?.adapter === CLASH) return mergeable === "MERGEABLE";
    if (result?.adapter === OUTSIDE)
      return !(await stillAsks(this.#gh, repo, pr, await this.#outsider()));
    return result?.adapter === "ci" && (await readCi(this.#gh, repo, head)).state === "green";
  }

  /**
   * While reviews are on and not paused, takes a PR that clashes with what has merged since as one to fix, whatever was
   * said of its commit before: CI doesn't run on it, and it can't merge. No reviewer is asked. Throws why
   * when it waits its turn. False when it doesn't clash, as when it is only behind.
   */
  async #clashed(watched: Watched, pr: PrView): Promise<boolean> {
    const { ticket } = watched;
    const { repo } = ticket;
    if (pr.mergeable !== "CONFLICTING" || !(await this.#reviewing(repo))) return false;
    const { isolation, env } = this.#deps.runner.deps;
    const { mirror, branch } = await mirrorNow(isolation, repo, toolEnv(env));
    if (branch !== pr.baseRefName) return false;
    const commit = await defaultTip({ mirror, defaultBranch: branch }, toolEnv(env));
    const clash = await prClash(mirror, pr.headRefOid, { branch, commit }, toolEnv(env));
    if (!clash.files.length) return this.#nothingHere(ticket, `${pr.headRefOid} ${commit}`);
    const waits =
      this.#withStore(
        (store) => mainFirst(store, repo, this.#now()) ?? settledFirst(store, ticket),
      ) ?? (await this.#clashWaits(watched));
    if (waits) throw new Error(waits);
    if (await this.#secret(watched)) return true;
    const review = await this.#newReview(watched, pr, CLASH);
    const result = clashResult(pr.headRefOid, clash);
    const files = new Set(clash.files.map(({ file }) => file));
    const comment = renderReview(result, repo, null, files);
    const context = { ...(await this.#verdictContext()), held: await this.#held(review, result) };
    if (!(await this.#reviewing(repo))) return true; // as before a review: they may be off or paused by now
    const end = { result, comment, usd: 0, ended_at: this.#now().toISOString() };
    const { kept, first } = this.#withStore((store) => keepClash(store, review, end, context));
    if (first) throw new Error(first);
    if (kept) await this.#post({ ...review, comment });
    return true;
  }

  /**
   * What GitHub calls a clash and git finds none in, for a PR's head and the newest base (`of`). GitHub may
   * not have caught up: once it still says so for the same two later on, it is the user's, and this throws.
   */
  #nothingHere(ticket: TicketKey, of: string): false {
    const now = this.#now().getTime();
    const had = this.#clean.get(id(ticket));
    if (had?.of !== of) this.#clean.set(id(ticket), { of, since: now });
    else if (now - had.since >= CATCHES_UP_MS) throw new Error(ONLY_GITHUB);
    return false;
  }

  async #clashWaits({ ticket, pr }: Watched): Promise<string | null> {
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      return await clashWaits(store, this.#gh, ticket, pr);
    } finally {
      store.close();
    }
  }

  /** The review of a PR's head as this engine claims it. */
  async #newReview({ ticket, attempt, pr }: Watched, view: PrView, adapter: string) {
    const { repo, number } = ticket;
    const owner = await this.#deps.runner.owner();
    const review: NewReview = {
      ...{ repo, number, head: view.headRefOid, attempt: attempt.attempt, pr },
      ...{ base: view.baseRefName, adapter, owner_pid: owner.pid, owner_started: owner.started },
      started_at: this.#now().toISOString(),
    };
    return review;
  }

  /** This head has its verdict: `ship` gets its done check, any other still has to move the ticket. */
  async #judgedAlready(ticket: RoutedTicket, last: Review): Promise<void> {
    if (last.verdict === "ship") return this.#checkDone(last);
    const held = await this.#held(last, last.result);
    const context = { ...(await this.#verdictContext()), held };
    this.#withStore((store) =>
      store.transaction(() => {
        const now = store.routedTicket(ticket.repo, ticket.number);
        if (now?.state !== "in_review" || !last.result) return;
        applyVerdict(store, now, { ...last, result: last.result }, context);
      }),
    );
  }

  async #verdictContext(): Promise<Omit<VerdictContext, "held">> {
    const { registryFile, settingsFile } = this.#deps.runner.deps;
    const [input, settings, limits] = await Promise.all([
      routingInput(registryFile, settingsFile, this.#deps.runner.agents),
      readReviewSettings(registryFile),
      readRunLimits(registryFile),
    ]);
    const [most, tries] = [settings.max_review_rounds, limits.max_failed_attempts];
    return { input, most, tries, now: this.#now() };
  }

  /**
   * Why a fix of the PR waits for the user (prWaits), asked only for a verdict that wants one, so the
   * window says it at once. Null too when GitHub can't say: the fix's start asks it again (launch.ts),
   * and never goes on without an answer.
   */
  async #held(review: NewReview | Review, result: ReviewResult | null): Promise<string | null> {
    if (result?.verdict !== "fix") return null;
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      return await prWaits(store, this.#gh, review, review.pr);
    } catch {
      return null;
    } finally {
      store.close();
    }
  }

  /**
   * Whether a `ship` isn't enough any more, as the ticket turned high risk after it, say: it then no
   * longer counts, so that the group is asked. Looked at once for each engine, commit and thing that
   * may change it; while GitHub can't say, or reviews are off, it stands.
   */
  async #outgrown({ risk }: RoutedTicket, last: Review, pr: PrView): Promise<boolean> {
    if (last.verdict !== "ship" || !(await this.#enabled())) return false;
    const store = openStore(this.#deps.runner.deps.storeFile);
    const by = () =>
      JSON.stringify([
        last.head,
        last.started_at,
        risk,
        store.raisedRisk(last.repo, last.number),
        store.disputes(last.repo, last.number).length,
        store.approvedBody(last.repo, last.number)?.hash,
      ]);
    try {
      if (this.#enough.get(id(last)) === by()) return false;
      const enough = await stillEnough(store, this.#gh, last, asNow(last.pr, pr));
      this.#enough.set(id(last), by());
      if (!enough) store.withdrawReview(last);
      return !enough;
    } catch {
      return false; // asked again at the next poll
    } finally {
      store.close();
    }
  }

  /**
   * What to ask for the PR as it is: nothing when CI's failure stands in for any check. Throws when GitHub
   * can't say what it changes.
   */
  async #asking(review: NewReview, pr: PrView, ci: Claimed["ci"]): Promise<Asking> {
    if (ci === "red") return { group: null, level: null };
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      return await groupFor(store, this.#gh, review, asNow(review.pr, pr));
    } finally {
      store.close();
    }
  }

  /** Settles whose commit the PR's head is: before its verdict counts as a try, and for the window. */
  async #noteHead(ticket: TicketKey, pr: Head, last: Review | undefined): Promise<void> {
    if (last?.head === pr.headRefOid) return;
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      await noteHead(store, this.#gh, ticket, pr);
    } finally {
      store.close();
    }
  }

  /**
   * After `ship`: the done check, stored, with what the outside reviewer says of it; again every `recheckMs`
   * while it says not done, and as soon as that reviewer says otherwise. What it finds unproven that no wait
   * will settle sends the ticket to the user, with why.
   */
  async #checkDone(review: Review | NewReview): Promise<void> {
    const { repo, pr } = review;
    const seat = await this.#seat(review);
    if (!seat) return; // its ticket moved on what the outside reviewer said, or didn't
    const had = this.#withStore((store) => store.review(review));
    const now = this.#now();
    const since = now.getTime() - Date.parse(had?.checked_at ?? "1970-01-01");
    const same = this.#withStore((store) => saysSo(store, review, seat, had?.notes ?? []));
    if (same && (had?.done || since < this.#timing.recheckMs)) return;
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      const own = await evidence(store, this.#gh, repo, pr);
      const page = withSeat(store, review, seat, own);
      const tests = await testsNote(store, this.#gh, review, page);
      const kept = (had?.result?.findings ?? []).filter(({ category }) => category === KEPT);
      const asLeft = kept.map(({ title, body }) => `${title}. ${body.replace(/\.$/, "")}`);
      const notes = [...page.reasons, ...page.flags, ...tests, ...asLeft];
      const why = own.pr.head === review.head ? leftToUser(own) : null;
      store.transaction(() => {
        store.setReviewDone(review, page.done, notes, now.toISOString());
        if (why !== null) unproven(store, review, why, now);
      });
    } finally {
      store.close();
    }
  }

  /** The outside reviewer's login; "" while the user has named none. */
  #outsider(): Promise<string> {
    return outsiderOf(this.#deps.runner.deps, this.#deps.repo);
  }

  /**
   * What the outside reviewer says of a commit that iStack's own check passed, acted on while reviews go by
   * themselves: what it asks to change goes to the ticket's agent, and one that says nothing is asked once,
   * and then the ticket is the user's. Null once that has moved the ticket.
   */
  async #seat(review: Review | NewReview): Promise<Seat | null> {
    const login = await this.#outsider();
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      const seat = await seatOf(store, this.#gh, review, login);
      const { word } = seat;
      if (!word || !(await this.#reviewing(review.repo))) return seat;
      if (word.says !== "waits") noteAnswer(store, review, seat, this.#now());
      if (word.says === "changes")
        return (await this.#takeBack(review, outsideResult(login, review.head, word.findings)))
          ? null
          : seat;
      if (word.says === "passes") return seat;
      const wait = waitFor(store, review, { login, words: word.words }, this.#now());
      if (wait === "ask") await this.#ask(store, review, login);
      return wait === "over" ? null : seat;
    } finally {
      store.close();
    }
  }

  /** Has the agent fix what the outside reviewer asked for, in the place of the pass that commit had. */
  async #takeBack(review: Review | NewReview, result: ReviewResult): Promise<boolean> {
    const { repo, number, head, attempt, pr, base } = review;
    const { pid: owner_pid, started: owner_started } = await this.#deps.runner.owner();
    const own = {
      repo,
      number,
      head,
      attempt,
      pr,
      base,
      adapter: OUTSIDE,
      owner_pid,
      owner_started,
    };
    const asked: NewReview = { ...own, started_at: this.#now().toISOString() };
    const comment = outsideComment(result, repo);
    const context = { ...(await this.#verdictContext()), held: await this.#held(asked, result) };
    if (!(await this.#reviewing(repo))) return false; // they may be off or paused by now
    const end = { result, comment, usd: 0, ended_at: this.#now().toISOString() };
    const kept = this.#withStore((store) => keepOutside(store, asked, end, context));
    if (kept) await this.#post({ ...asked, comment });
    return kept;
  }

  /** Asks the outside reviewer for its review, once. When GitHub doesn't take that, the wait goes on, and the ticket says so. */
  async #ask(store: TicketStore, review: NewReview, login: string): Promise<void> {
    await askFor(this.#gh, review, login).catch((error) => {
      this.#say(`${id(review)}, by ${login}`, `couldn't ask for it: ${message(error)}`);
      noteRefused(store, review, login);
    });
  }

  /** Whether CI passed on a commit: null while it hasn't finished. */
  async #ciFinished(repo: string, head: string): Promise<boolean | null> {
    const { state } = await readCi(this.#gh, repo, head);
    return state === "green" || state === "red" ? state === "green" : null;
  }

  /** Whether CI passed on the PR's head: null while it hasn't finished; throws if it never will. */
  async #ciPassed(repo: string, pr: PrView): Promise<boolean | null> {
    const passed = await this.#ciFinished(repo, pr.headRefOid);
    if (passed !== null) return passed;
    if (pr.mergeable !== "CONFLICTING") return null;
    throw new Error(NO_CHECKS);
  }

  /** With reviews off a PR waits for its checks alone: throws, for the window, when none will come. */
  async #noChecks(repo: string, pr: PrView): Promise<void> {
    if (pr.mergeable === "CONFLICTING") await this.#ciPassed(repo, pr);
  }

  /**
   * While automatic reviews are off, keeps CI's finished result on the PR's head: the PR is then the
   * user's to check. A failure is asked about again, since CI may be run again. When CI can't be
   * read, what it knew of this head stands: with reviews off, no review waits for it.
   */
  async #noteCi({ repo, number }: TicketKey, pr: number, head: string): Promise<void> {
    const on = await this.#enabled().catch(() => false);
    const had = this.#withStore((store) => store.ciResult(repo, number));
    if (!on && had?.head === head && had.passed) return;
    if (had && (on || had.head !== head)) {
      this.#withStore((store) => store.setCiResult({ repo, number }, null));
    }
    if (on) return;
    const passed = await this.#ciFinished(repo, head).catch(() => undefined);
    if (passed === undefined) return;
    const now = passed === null ? null : { head, passed };
    this.#withStore((store) =>
      store.transaction(() => {
        // Only while it still waits on this PR: it may have left review meanwhile.
        const ticket = store.routedTicket(repo, number);
        const here = ticket?.state === "in_review" && prToWatch(store, ticket) === pr;
        if (here) store.setCiResult({ repo, number }, now);
      }),
    );
  }

  /**
   * Starts the review of the PR's head once CI has finished on it. It waits, throwing why where the
   * user should know, while reviews are off or paused, the limits are reached, or something it
   * will need can't be read: nothing is spent on a review the engine couldn't act on.
   */
  async #begin(watched: Watched, pr: PrView): Promise<void> {
    const { repo } = watched.ticket;
    const { registryFile } = this.#deps.runner.deps;
    const settings = await readReviewSettings(registryFile);
    if (!settings.enabled) return this.#noChecks(repo, pr);
    const green = await this.#ciPassed(repo, pr);
    if (green === null) return;
    const ci = green ? "green" : "red";
    const none = { reviewer: { ...NONE, name: settings.adapter }, trial: false };
    const asked = green ? this.#toAsk(settings.adapter) : none;
    const checks = this.#withStore(piecesInCheck);
    if (!asked || this.#running.size + checks >= settings.concurrency) return;
    const [review, context, { names }] = await Promise.all([
      this.#newReview(watched, pr, asked.reviewer.name),
      this.#verdictContext(),
      readNames(this.#deps.runner.deps.settingsFile),
    ]);
    this.#checkLater(review);
    const asking = await this.#asking(review, pr, ci);
    if (await this.#secret(watched)) return;
    // Not GitHub's `baseRefOid`, which stays where the PR's branch began.
    const path = `repos/${repo}/commits/${encodeURIComponent(pr.baseRefName)}`;
    const { sha: tip } = JSON.parse(await this.#gh(["api", path])) as { sha: string };
    if (!(await this.#mayStart())) return; // again, last: the user may have switched them off since
    if (this.#gaveUp(review, context)) return;
    const seen = { head: pr.headRefOid, tip };
    this.#withStore((store) => store.seeTip(repo, watched.pr, pr.baseRefName, seen));
    const limit = await startLimits(this.#deps.runner.deps);
    const { daily_cap_usd: cap, usual_usd: usual, unknown } = limit;
    const terms = {
      cap,
      usual,
      unknown,
      most: settings.concurrency,
      unpaused: !asked.trial,
      names,
    };
    this.#claim(
      { ...watched, ...asked, ...asking, ci, review, settings, context },
      green ? terms : FREE,
    );
  }

  /** Claims a review and starts it, unless it is taken or held up, or the engine is stopping. */
  #claim(claimed: Claimed, terms: ClaimTerms): void {
    const { review } = claimed;
    if (this.#stop.signal.aborted) return;
    // One of red CI costs nothing, and its fix asks for a new yes.
    if (terms !== FREE && this.#withStore((store) => checkWaits(store, review)))
      throw new Error(CHANGED);
    const claim = this.#withStore((s) => claimReview(s, review, terms, this.#now()));
    if (claim === "capped") throw new Error(cappedWords(terms));
    if (claim !== "claimed") return;
    if (claimed.ci === "green") this.#trial = false;
    const abort = new AbortController();
    const run = this.#run(claimed, abort.signal);
    let limited = null as MoneyLimit | null;
    const stop = (at: MoneyLimit) => {
      limited = at;
      abort.abort();
    };
    // One of red CI costs nothing, so the limit doesn't stop it either.
    const end = (terms === FREE ? run : untilLimit(this.#deps.runner.deps, stop, run))
      .then(() => {
        if (limited) this.#limited(review, limited);
      })
      .catch((error) => this.#say(id(review), message(error))) // the next poll discards it
      .finally(() => this.#running.delete(id(review)));
    this.#running.set(id(review), { head: review.head, base: review.base, abort, end });
  }

  /**
   * One stopped at the daily limit is done again when there is room, from its start; the user's once that
   * was so two days in a row.
   */
  #limited(review: NewReview, at: MoneyLimit): void {
    this.#withStore((store) =>
      store.transaction(() => {
        const { repo, number, pr } = review;
        if (store.review(review)?.verdict || !noDayFor(store, review, at, this.#now())) return;
        if (store.ticket(repo, number)?.state !== "in_review") return;
        toUser(
          store,
          review,
          `the check of PR #${pr} ${NO_DAY}, then ask for another review`,
          this.#now(),
        );
      }),
    );
  }

  /** Throws why a head's last try failed before the reviewer ran, until it is time for another. */
  #checkLater(review: NewReview): void {
    const failed = this.#later.get(headId(review));
    if (failed && failed.after > this.#now().getTime()) throw new Error(failed.why);
  }

  /** The reviewer to ask, or null while reviews are paused and this engine's one try is spent. */
  #toAsk(name: string): { reviewer: Reviewer; trial: boolean } | null {
    const reviewer = this.#reviewer(name);
    const { repo } = this.#deps;
    const trial = this.#withStore((store) => store.reviewPause(repo)) !== undefined;
    return !reviewer || (trial && !this.#trial) ? null : { reviewer, trial };
  }

  /**
   * The reviewer the setting names. One there isn't pauses reviews, since every review would fail.
   */
  #reviewer(name: string): Reviewer | undefined {
    const found = reviewerNamed(this.#deps.reviewers, name);
    const why = `no reviewer is named ${name} (review.adapter in .istack/agents.yaml)`;
    if (!found) this.#withStore((store) => this.#pause(store, why));
    return found;
  }

  #pause(store: TicketStore, why: string): void {
    const { repo } = this.#deps;
    if (store.reviewPause(repo) === why) return;
    store.pauseReviews(repo, why, this.#now().toISOString());
    console.error(`istack engine: automatic reviews paused: ${why}`);
  }

  /**
   * Looks the PR over for secrets before its head is reviewed, whoever pushed it: one found sends
   * the ticket to the user, and a PR gh can't show isn't reviewed (this throws).
   */
  async #secret({ ticket, pr }: Watched): Promise<boolean> {
    const { repo, number } = ticket;
    const secret = await secretInPr(forRepo(this.#gh, repo), pr);
    if (!secret) return false;
    this.#withStore((store) =>
      store.transaction(() => {
        if (store.ticket(repo, number)?.state !== "in_review") return;
        toUser(store, ticket, `PR #${pr} holds what looks like a secret: ${secret}`, this.#now());
      }),
    );
    return true;
  }

  /** Ends a head's review as `error`, with no more runs, after too many that came to nothing. */
  #gaveUp(review: NewReview, context: Context): boolean {
    const had = this.#withStore((store) => store.review(review));
    if (!had || had.verdict) return false;
    const { failures, stops } = had;
    if (failures < MOST_FAILURES && stops < MOST_STOPS) return false;
    const said = this.#said.get(id(review)) ?? "see the engine's log";
    const why =
      failures < MOST_FAILURES
        ? `${stops} reviews of this commit were stopped by iStack quitting or restarting`
        : `it failed ${failures} times after the reviewer ran: ${said}`;
    this.#withStore((store) => {
      if (claimReview(store, review, FREE, this.#now()) !== "claimed") return;
      const end = failedReview(review, why);
      store.transaction(() => this.#record(store, review, end, 0, { ...context, held: null }));
    });
    return true;
  }

  /** Keeps a review's verdict and moves its ticket on it; false when the review isn't ours now. */
  #record(
    store: TicketStore,
    review: NewReview,
    { result, comment }: Finished,
    usd: number | null,
    context: VerdictContext,
  ): boolean {
    const now = this.#now();
    const end = { result, comment, usd, ended_at: now.toISOString() };
    if (!store.endReview(review, end)) return false;
    const ticket = store.routedTicket(review.repo, review.number);
    if (ticket?.state === "in_review") {
      applyVerdict(store, ticket, { ...review, result }, { ...context, now });
    }
    return true;
  }

  /**
   * One claimed review to its end. Whatever happens, its row ends and keeps what it cost: its
   * verdict with what that does to the ticket, then posted; dropped; a pause of every review; or a
   * failure, tried again later.
   */
  async #run(claimed: Claimed, signal: AbortSignal): Promise<void> {
    const { review } = claimed;
    const bill: Bill = { ran: false, usd: 0 };
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "istack-review-"));
      const judged = await this.#judge(claimed, dir, signal, bill);
      const stopped = bill.ran && this.#stop.signal.aborted;
      if (judged === "dropped") this.#discard(review, { usd: bill.usd, stopped });
      else if ("broken" in judged) this.#broke(review, judged.broken, bill);
      else await this.#finish(claimed, judged, bill);
    } catch (error) {
      const why = message(error);
      const after = this.#now().getTime() + this.#timing.recheckMs;
      if (!bill.ran) this.#later.set(headId(review), { after, why });
      this.#discard(review, { usd: bill.usd, failed: bill.ran }); // only if it is still open
      this.#waits(review, why);
    } finally {
      if (dir) await removeTemp(dir);
    }
  }

  #judge(claimed: Claimed, dir: string, signal: AbortSignal, bill: Bill): Promise<Judged> {
    const { review } = claimed;
    const approved = this.#withStore((store) => {
      const body = store.approvedBody(review.repo, review.number);
      return body && { ...body, text: withAnswers(store, review, body.text) };
    });
    const ticket = this.#withStore((store) => asRated(store, claimed.ticket, claimed.level));
    const found = this.#withStore((store) => [
      ...foundIn(store.openNoes(review)),
      ...foundLast(store, review, claimed.group?.earlier),
    ]);
    const save = (pid: number, started: string) =>
      this.#withStore((store) => store.setReviewPid(review, pid, started));
    const started = (pid: number) => {
      processStart(pid)
        .then((at) => at && save(pid, at))
        .catch((error) => this.#say(id(review), message(error)));
    };
    const spent = (usd: number) =>
      this.#withStore((store) => store.setReviewSpent(review, usd, this.#now()));
    return judgeReview(
      this.#deps.runner.deps,
      { ...claimed, ticket, approved, found, dir, signal, started, spent },
      bill,
    );
  }

  /** The reviewer can't review for now: no more reviews until the user, or an engine start, tries. */
  #broke(review: NewReview, why: string, { usd }: Bill): void {
    const ended_at = this.#now().toISOString();
    this.#withStore((store) =>
      store.transaction(() => {
        const end = { usd, failed: false, stopped: false, ended_at };
        const ours = store.discardReview(review, end);
        if (ours) this.#pause(store, plain(why));
      }),
    );
  }

  /**
   * Why a review that ended in `error` is the reviewer's doing and not its ticket's: the last one,
   * of another ticket, ended so too, or it was the one try of a pause that still stands.
   */
  #systemic({ review, trial }: Claimed, { result }: Finished, { ran }: Bill): string | null {
    if (!ran) return null;
    const last = this.#unfinished;
    this.#unfinished = result.verdict === "error" ? id(review) : undefined;
    if (result.verdict !== "error") return null;
    if (trial && this.#withStore((store) => store.reviewPause(review.repo)) !== undefined) {
      return result.summary;
    }
    if (last === undefined || last === id(review)) return null;
    this.#unfinished = undefined;
    return `two reviews in a row didn't finish, ${last} and ${id(review)}: ${result.summary}`;
  }

  async #finish(claimed: Claimed, judged: Finished, bill: Bill): Promise<void> {
    const { review, context, trial } = claimed;
    const systemic = this.#systemic(claimed, judged, bill);
    if (systemic) return this.#broke(review, systemic, bill);
    const held = await this.#held(review, judged.result);
    // Before its verdict shows, or the page would be read without them.
    const { storeFile: ticketsFile } = this.#deps.runner.deps;
    await keepPictures({ ...review, ticketsFile }, judged.pictures ?? []);
    const kept = this.#withStore((store) =>
      store.transaction(() => {
        const works = trial && bill.ran && judged.result.verdict !== "error";
        if (works) store.resumeReviews(review.repo);
        return this.#record(store, review, judged, bill.usd, { ...context, held });
      }),
    );
    if (!kept) return;
    await this.#post({ ...review, comment: judged.comment });
    if (judged.result.verdict === "ship") await this.#checkDone(review);
  }

  async #post(review: Pick<Review, "repo" | "number" | "head" | "pr" | "comment">): Promise<void> {
    if (!review.comment) return;
    try {
      if (!(await this.#enabled())) return; // the poll after they are on again posts it
      const post = (body: string) => postReview(this.#gh, review.repo, review.pr, body);
      const { id: comment } = await orShort(post, review.comment, wordless(review.comment));
      this.#withStore((store) => store.setReviewComment(review, comment));
    } catch (error) {
      this.#say(id(review), `couldn't post its comment: ${message(error)}`); // the next poll tries
    }
  }
}
