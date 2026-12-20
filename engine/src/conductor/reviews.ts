// The review watch: while a ticket is `in_review`, polls gh for its PR's head and CI's run on it, has
// the reviewer `review.adapter` names judge each head once, acts on the verdict (verdict.ts), and
// posts the one review comment. Everything that reaches GitHub is this file's plain code; the
// reviewer only answers. See docs/architecture.md, "Reviewer".
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Attempt, EvidencePage, RoutedTicket, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { tail } from "../lines.ts";
import {
  type ReviewSettings,
  readReviewSettings,
  readRunLimits,
  reviewBudget,
} from "../registry.ts";
import { linkablePaths, markStale, postReview, renderReview } from "../review/comment.ts";
import { doneCheck } from "../review/done-check.ts";
import { readFacts } from "../review/facts.ts";
import { gatherInput, readCi, type TicketText, viewPr } from "../review/gather.ts";
import { errorResult, type Reviewer, type ReviewInput, runReview } from "../review/port.ts";
import type { ReviewResult } from "../review/result.ts";
import { backToReview, type FixedPr } from "./dispatch.ts";
import type { NewReview, Review } from "./review-rows.ts";
import { routingInput } from "./route.ts";
import { ownerRuns, type Runner } from "./run.ts";
import { bodyFacts, openStore, type TicketStore } from "./store.ts";
import { fetchIssue } from "./sync.ts";
import { applyVerdict, claimReview } from "./verdict.ts";

export interface ReviewsDeps {
  /** Its store, registry, settings, gh and environment are the watch's too, and its owner. */
  runner: Runner;
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** The reviewers this engine can run, one adapter each (review/reviewers.ts). */
  reviewers: readonly Reviewer[];
  /** Shorter in tests: between polls, and between done checks of a PR that isn't done. */
  timing?: { pollMs: number; recheckMs: number };
}

const TIMING = { pollMs: 30_000, recheckMs: 5 * 60_000 };
/** How often a review's input may fail to gather at one head before that is its `error`. */
const GATHER_TRIES = 3;
/** How many of the run's last log lines the reviewer gets. */
const TRANSCRIPT_LINES = 400;

/** A ticket the watch looks at: in review, or waiting on a fix of its PR. */
interface Watched {
  ticket: RoutedTicket;
  attempt: Attempt;
  pr: number;
}

/** What a review came to: its result and comment, or nothing to keep but what it cost. */
type Judged = { result: ReviewResult; comment: string } | { discarded: number };

const id = ({ repo, number }: TicketKey) => `${repo}#${number}`;
const message = (error: unknown) => (error as Error).message;

/** The PR the watch follows for a ticket: the one in review, or the one it waits to fix. */
function prToWatch(store: TicketStore, { repo, number, state }: RoutedTicket): number | null {
  if (state === "awaiting_approval" || state === "approved") {
    return store.pendingFix(repo, number)?.pr ?? null;
  }
  if (state !== "in_review") return null;
  return store.attempts(repo, number).findLast((one) => one.pr !== null)?.pr ?? null;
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
  const facts = await readFacts(gh, repo, pr, approved);
  return doneCheck(facts, review?.pr === pr ? review.result : null);
}

export class Reviews {
  readonly #deps: ReviewsDeps;
  readonly #stop = new AbortController();
  /** The reviews this engine is running, by ticket. */
  readonly #running = new Map<
    string,
    { head: string; abort: AbortController; end: Promise<void> }
  >();
  /** Failed gathers, by ticket and head. */
  readonly #gathers = new Map<string, number>();
  /** The last thing said of each ticket, so a poll that keeps failing says so once. */
  readonly #said = new Map<string, string>();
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
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      return work(store);
    } finally {
      store.close();
    }
  }

  /** Polls now, then every `pollMs`, until `stop`. */
  start(): void {
    const { signal } = this.#stop;
    this.#loop = (async () => {
      while (!signal.aborted) {
        await this.poll();
        await sleep(this.#timing.pollMs, undefined, { signal }).catch(() => {});
      }
    })();
  }

  /** Stops polling and every review it runs; each is discarded, for the next engine to run again. */
  async stop(): Promise<void> {
    this.#stop.abort();
    for (const { abort } of this.#running.values()) abort.abort();
    await this.#loop;
    await this.idle();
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
      await this.#dropAbandoned();
      for (const watched of this.#withStore((store) => this.#watched(store))) {
        if (this.#stop.signal.aborted) return;
        await this.#look(watched).then(
          () => this.#said.delete(id(watched.ticket)),
          (error) => this.#say(id(watched.ticket), message(error)),
        );
      }
      for (const review of this.#withStore((store) => this.#unposted(store))) {
        if (await this.#leftToUs(review)) await this.#post(review);
      }
    } catch (error) {
      this.#say("reviews", message(error));
    }
  }

  #say(about: string, what: string): void {
    if (this.#said.get(about) === what) return;
    this.#said.set(about, what);
    console.error(`istack engine: review of ${about}: ${what}`);
  }

  #watched(store: TicketStore): Watched[] {
    const ours = store.routedTickets().filter((ticket) => ticket.repo === this.#deps.repo);
    return ours.flatMap((ticket) => {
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
    return ours || !(await ownerRuns(review));
  }

  /** Discards the reviews an engine that is gone left open, so their heads are reviewed again. */
  async #dropAbandoned(): Promise<void> {
    for (const review of this.#withStore((store) => store.openReviews())) {
      if (this.#running.has(id(review)) || !(await this.#leftToUs(review))) continue;
      this.#withStore((store) => store.discardReview(review, 0, this.#now().toISOString()));
    }
  }

  /** One ticket: what its PR is now, then whatever that makes due. */
  async #look({ ticket, attempt, pr: number }: Watched): Promise<void> {
    const { repo } = ticket;
    const pr = await viewPr(this.#gh, repo, number);
    const head = pr.headRefOid;
    const running = this.#running.get(id(ticket));
    if (running && (pr.state !== "OPEN" || running.head !== head)) running.abort.abort();
    if (pr.state === "MERGED") return this.#merged(ticket);
    if (pr.state !== "OPEN") return; // closed unmerged: the user's to decide (conductor phase 5)
    const last = await this.#lastReview(ticket, number, head);
    if (ticket.state !== "in_review") return this.#fixWaiting(ticket, last, pr);
    if (running) return;
    if (last?.head === head && !last.stale) return this.#judgedAlready(ticket, last);
    await this.#begin({ ticket, attempt, pr: number }, head);
  }

  /** The ticket's last review, marked stale here and on the PR if it judged another commit. */
  async #lastReview(ticket: RoutedTicket, pr: number, head: string): Promise<Review | undefined> {
    const { repo, number } = ticket;
    const last = this.#withStore((store) => store.latestReview(repo, number));
    if (!last || last.head === head || last.stale) return last;
    await markStale(this.#gh, repo, pr, head);
    this.#withStore((store) => store.staleReviews({ repo, number, head }));
    return { ...last, stale: true };
  }

  /** The user merged the PR, whatever the ticket was waiting for. */
  #merged(ticket: RoutedTicket): void {
    this.#withStore((store) =>
      store.transaction(() => {
        const now = this.#now();
        if (store.pendingFix(ticket.repo, ticket.number)) this.#toReview(store, ticket, now);
        if (store.ticket(ticket.repo, ticket.number)?.state === "in_review") {
          store.setState(ticket.repo, ticket.number, "merged", now);
        }
      }),
    );
  }

  /** Puts a ticket still waiting on a fix back in review. */
  #toReview(store: TicketStore, { repo, number }: TicketKey, now: Date): void {
    const state = store.ticket(repo, number)?.state;
    if (state === "awaiting_approval" || state === "approved") {
      backToReview(store, { repo, number }, now);
    }
  }

  /** A ticket waiting on a fix goes back to review once its PR has commits the review never saw. */
  #fixWaiting(ticket: RoutedTicket, last: Review | undefined, { headRefOid }: FixedPr): void {
    if (last?.head === headRefOid) return;
    this.#withStore((store) => store.transaction(() => this.#toReview(store, ticket, this.#now())));
  }

  /** This head has its verdict: `ship` gets its done check, any other still has to move the ticket. */
  async #judgedAlready(ticket: RoutedTicket, last: Review): Promise<void> {
    if (last.verdict === "ship") return this.#checkDone(last);
    const context = await this.#verdictContext();
    this.#withStore((store) =>
      store.transaction(() => {
        const now = store.ticket(ticket.repo, ticket.number);
        if (now?.state !== "in_review" || !last.result) return;
        applyVerdict(store, now, { pr: last.pr, result: last.result }, context);
      }),
    );
  }

  async #verdictContext() {
    const { registryFile, settingsFile } = this.#deps.runner.deps;
    const [input, settings] = await Promise.all([
      routingInput(registryFile, settingsFile, this.#deps.runner.agents),
      readReviewSettings(registryFile),
    ]);
    return { input, most: settings.max_review_rounds, now: this.#now() };
  }

  /** After `ship`: the done check, stored; again every `recheckMs` while it says not done. */
  async #checkDone(review: Review | NewReview): Promise<void> {
    const { repo, pr } = review;
    const had = this.#withStore((store) => store.review(review));
    const now = this.#now();
    const since = now.getTime() - Date.parse(had?.checked_at ?? "1970-01-01");
    if (had?.done || since < this.#timing.recheckMs) return;
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      const page = await evidence(store, this.#gh, repo, pr);
      const notes = [...page.reasons, ...page.flags];
      store.setReviewDone(review, page.done, notes, now.toISOString());
    } finally {
      store.close();
    }
  }

  /** Starts the review of `head` once CI has finished on it, unless it is busy, full or over the cap. */
  async #begin(watched: Watched, head: string): Promise<void> {
    const { repo, number } = watched.ticket;
    const { registryFile } = this.#deps.runner.deps;
    const ci = await readCi(this.#gh, repo, head);
    if (ci.state !== "green" && ci.state !== "red") return;
    const [settings, limits, owner] = await Promise.all([
      readReviewSettings(registryFile),
      readRunLimits(registryFile),
      this.#deps.runner.owner(),
    ]);
    if (this.#running.size >= settings.concurrency || this.#stop.signal.aborted) return;
    const now = this.#now();
    const review: NewReview = {
      ...{ repo, number, head, attempt: watched.attempt.attempt, pr: watched.pr },
      ...{ adapter: settings.adapter, owner_pid: owner.pid, owner_started: owner.started },
      started_at: now.toISOString(),
    };
    const cap = ci.state === "green" ? limits.daily_cap_usd : null; // CI red costs nothing
    const claim = this.#withStore((store) => claimReview(store, review, cap, now));
    if (claim === "capped") throw new Error(`waits: the day's spend has reached $${cap}`);
    if (claim !== "claimed") return;
    const abort = new AbortController();
    const end = this.#run(watched, review, settings, abort.signal).finally(() =>
      this.#running.delete(id(review)),
    );
    this.#running.set(id(review), { head, abort, end });
  }

  /** One claimed review to its end: judged, recorded with what it does to the ticket, and posted. */
  async #run(watched: Watched, review: NewReview, settings: ReviewSettings, signal: AbortSignal) {
    const dir = await mkdtemp(join(tmpdir(), "istack-review-"));
    try {
      const judged = await this.#judge(watched, review, settings, signal, dir);
      const ended_at = this.#now().toISOString();
      if ("discarded" in judged) {
        this.#withStore((store) => store.discardReview(review, judged.discarded, ended_at));
        return;
      }
      const context = await this.#verdictContext();
      const kept = this.#withStore((store) =>
        store.transaction(() => {
          if (!store.endReview(review, { ...judged, ended_at })) return false;
          const ticket = store.ticket(review.repo, review.number);
          if (ticket?.state === "in_review") {
            applyVerdict(store, ticket, { pr: review.pr, result: judged.result }, context);
          }
          return true;
        }),
      );
      if (!kept) return;
      await this.#post({ ...review, comment: judged.comment });
      if (judged.result.verdict === "ship") await this.#checkDone(review);
    } catch (error) {
      this.#say(id(review), message(error));
      const at = this.#now().toISOString();
      this.#withStore((store) => store.discardReview(review, 0, at)); // only if still open
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async #post(review: Pick<Review, "repo" | "number" | "head" | "pr" | "comment">): Promise<void> {
    if (!review.comment) return;
    try {
      const { id: comment } = await postReview(this.#gh, review.repo, review.pr, review.comment);
      this.#withStore((store) => store.setReviewComment(review, comment));
    } catch (error) {
      this.#say(id(review), `couldn't post its comment: ${message(error)}`); // the next poll tries
    }
  }

  /**
   * Has the reviewer judge the PR at the claimed head, as the ticket the user approved asks. A head
   * that moved, CI running again, or a stop discards the review.
   */
  async #judge(
    watched: Watched,
    review: NewReview,
    settings: ReviewSettings,
    signal: AbortSignal,
    dir: string,
  ): Promise<Judged> {
    const input = await this.#gather(watched, review, settings, signal, dir);
    if (typeof input === "string") {
      const facts = { pr: { head: review.head }, ticket: null };
      const result = errorResult(facts, review.adapter, input);
      return { result, comment: renderReview(result, review.repo, null, new Set()) };
    }
    const { ci } = input.proof;
    const finished = ci.state === "green" || ci.state === "red";
    if (input.pr.head !== review.head || !finished || signal.aborted) return { discarded: 0 };
    const result = await runReview(this.#reviewer(review.adapter), input);
    if (signal.aborted || (await this.#moved(review))) return { discarded: result.costUsd ?? 0 };
    const diff = await readFile(input.pr.diff, "utf8");
    const linkable = await linkablePaths(result.findings, diff, input.pr.clone);
    return { result, comment: renderReview(result, review.repo, ci.runId, linkable) };
  }

  /** The reviewer the setting names; one that isn't there fails its review, which says so. */
  #reviewer(name: string): Reviewer {
    const review = async () => {
      throw new Error(`no reviewer is named ${name} (review.adapter in .istack/agents.yaml)`);
    };
    return this.#deps.reviewers.find((one) => one.name === name) ?? { name, review };
  }

  /** Whether the PR moved on from the reviewed head. If gh can't say, the next poll finds out. */
  async #moved({ repo, pr, head }: NewReview): Promise<boolean> {
    const now = await viewPr(this.#gh, repo, pr).catch(() => null);
    return now !== null && (now.state !== "OPEN" || now.headRefOid !== head);
  }

  /** The review's input, or why there can't be one; throws what is worth another try. */
  async #gather(
    { ticket, attempt }: Watched,
    review: NewReview,
    settings: ReviewSettings,
    signal: AbortSignal,
    dir: string,
  ): Promise<ReviewInput | string> {
    const { deps } = this.#deps.runner;
    const at = `${id(review)}@${review.head}`;
    try {
      const approved = await this.#approved(ticket);
      if (typeof approved === "string") return approved;
      const transcript = (await tail(attempt.log, TRANSCRIPT_LINES)).join("\n") || null;
      const input = await gatherInput({
        ...{ gh: this.#gh, repo: review.repo, pr: review.pr, dir, env: deps.env, signal },
        ...{ url: deps.isolation.remote?.(review.repo), ticket: approved, transcript },
        budgetFor: (size) => reviewBudget(settings, size),
      });
      this.#gathers.delete(at);
      return input;
    } catch (error) {
      const tries = (this.#gathers.get(at) ?? 0) + 1;
      this.#gathers.set(at, tries);
      if (tries < GATHER_TRIES) throw error;
      this.#gathers.delete(at);
      return `the engine couldn't gather the PR ${tries} times: ${message(error)}`;
    }
  }

  /**
   * The ticket with the body the user approved. Approved before the store kept the text, it is the
   * issue as it is now, if that is still what was approved; else why there is none to judge by.
   */
  async #approved({ repo, number, title, risk, size }: RoutedTicket): Promise<TicketText | string> {
    const approved = this.#withStore((store) => store.approvedBody(repo, number));
    const ticket = { number, title, risk, size };
    if (typeof approved?.text === "string") return { ...ticket, body: approved.text };
    const { body } = await fetchIssue(forRepo(this.#gh, repo), repo, number);
    if (bodyFacts(body).hash === approved?.hash) return { ...ticket, body };
    return `issue #${number} isn't the one you approved any more, and its approved text wasn't kept`;
  }
}
