// One claimed review, from its input to its comment: the ticket as the user approved it, the PR as
// GitHub has it, the reviewer's answer. It decides nothing about the ticket and writes nothing to
// GitHub or the store: reviews.ts does, with what this answers. See docs/architecture.md, "Reviewer".
import { readFile } from "node:fs/promises";
import { kindsFound } from "../alfred/found-twice.ts";
import type { Attempt, RoutedTicket } from "../api.ts";
import { forRepo } from "../gh.ts";
import { tail } from "../lines.ts";
import { type ReviewSettings, reviewBudget } from "../registry.ts";
import type { LinePicture } from "../review/check-pictures.ts";
import { linkablePaths, renderReview } from "../review/comment.ts";
import { gatherInput, type TicketText, viewPr } from "../review/gather.ts";
import { type Asked, askGroup } from "../review/group.ts";
import { errorResult, type Reviewer, type ReviewInput, tryReview } from "../review/port.ts";
import { LIMITS, type ReviewResult } from "../review/result.ts";
import { clashesSettled, type Settled } from "./clash-run.ts";
import { toolEnv } from "./claude-worker.ts";
import { evidenceOf, keptFiles } from "./evidence-kept.ts";
import { mirrorNow } from "./isolation.ts";
import type { NewReview } from "./review-rows.ts";
import type { RunnerDeps } from "./run.ts";
import { type ApprovedBody, bodyFacts, inStore } from "./store.ts";
import { fetchIssue } from "./sync.ts";

/** How many of the run's last log lines the reviewer gets. */
const TRANSCRIPT_LINES = 400;

export interface Job {
  ticket: RoutedTicket;
  /** The run that opened or last fixed the PR. */
  attempt: Attempt;
  approved: ApprovedBody | undefined;
  review: NewReview;
  settings: ReviewSettings;
  /** CI's result when it was claimed. */
  ci: "green" | "red";
  reviewer: Reviewer;
  /** What to ask of the group of fresh agents; null for a ticket that gets one. */
  group: Asked | null;
  /** A temp folder for the PR's copy. */
  dir: string;
  signal: AbortSignal;
  started: (pid: number) => void;
  /** As each of a group starts: what the review will have cost once that one ends, at most. */
  running: (usd: number) => void;
}

/** What the reviewer has cost so far: null from when it starts until it says. */
export interface Bill {
  ran: boolean;
  usd: number | null;
}

/**
 * What a review came to: its result and comment; `dropped`, since the commit, the base or the CI
 * result it was claimed on isn't what would be judged; or `broken`, why the reviewer can't review at all for now.
 */
export type Judged =
  | { result: ReviewResult; comment: string; pictures?: LinePicture[] }
  | "dropped"
  | { broken: string };

/**
 * The ticket with the body the user approved. Approved before the store kept the text, it is the
 * issue as it is now, if that is still what was approved; else why there is none to judge by.
 */
async function approvedTicket(deps: RunnerDeps, job: Job): Promise<TicketText | string> {
  const { repo, number, title, type, risk, size } = job.ticket;
  const ticket = { number, title, type, risk, size };
  if (typeof job.approved?.text === "string") return { ...ticket, body: job.approved.text };
  const { body } = await fetchIssue(forRepo(deps.gh, repo), repo, number);
  if (bodyFacts(body).hash === job.approved?.hash) return { ...ticket, body };
  return `issue #${number} isn't the one you approved any more, and its approved text wasn't kept`;
}

/** Whether the PR moved on from the reviewed head or base. If gh can't say, the next poll finds out. */
async function moved(deps: RunnerDeps, { repo, pr, head, base }: NewReview): Promise<boolean> {
  const now = await viewPr(deps.gh, repo, pr).catch(() => null);
  if (now === null) return false;
  return now.state !== "OPEN" || now.headRefOid !== head || now.baseRefName !== base;
}

/** A review that couldn't complete, why, and its comment. */
export function failedReview(review: NewReview, why: string) {
  const result = errorResult({ pr: { head: review.head }, ticket: null }, review.adapter, why);
  return { result, comment: renderReview(result, review.repo, null, new Set()) };
}

/** What the PR settled a clash in, for the reviewer and the user: nothing for one into another branch. */
async function settledIn(
  deps: RunnerDeps,
  { repo, head, base }: NewReview,
  body: string,
): Promise<Settled> {
  const env = toolEnv(deps.env);
  const { mirror, branch } = await mirrorNow(deps.isolation, repo, env);
  return branch === base
    ? clashesSettled(mirror, { head, branch, body }, env)
    : { lines: [], kept: [] };
}

/** What its reviewer is told of it. Nothing at all when it is none, as in a change that is wrong on purpose (plant.ts). */
const toldOf = ({ lines }: Settled) => (lines.length ? { settled: lines } : {});

/** The answer of the one reviewer, or of the group, and what it cost. */
async function ask({ reviewer, group, approved, started, running }: Job, input: ReviewInput) {
  const ticket = approved && { ticket: approved.hash };
  if (group) return askGroup(reviewer, input, { ...group, ...ticket }, { started, running });
  const tried = await tryReview(reviewer, input, { started });
  return { ...tried, usd: tried.result.costUsd };
}

/**
 * Has the reviewer judge the PR at the claimed head, as the ticket the user approved asks, keeping
 * `bill`. With CI red no reviewer runs. Throws when the input can't be gathered.
 */
export async function judgeReview(deps: RunnerDeps, job: Job, bill: Bill): Promise<Judged> {
  const { review, settings, signal } = job;
  const approved = await approvedTicket(deps, job);
  if (typeof approved === "string") return failedReview(review, approved);
  const transcript = (await tail(job.attempt.log, TRANSCRIPT_LINES)).join("\n") || null;
  const kinds = inStore(deps.storeFile, (store) => kindsFound(store, review.repo));
  const gathered = await gatherInput({
    ...{ gh: deps.gh, repo: review.repo, pr: review.pr, dir: job.dir, env: deps.env, signal },
    ...{ url: deps.isolation.remote?.(review.repo), ticket: approved, transcript },
    kept: await keptFiles(evidenceOf(deps), review),
    budgetFor: (size) => reviewBudget(settings, size),
  });
  const input = { ...gathered, kinds };
  const settled = await settledIn(deps, review, input.pr.body);
  Object.assign(input.pr, toldOf(settled));
  const { ci } = input.proof;
  const { head, baseRef } = input.pr;
  const same = head === review.head && baseRef === review.base && ci.state === job.ci;
  if (!same || signal.aborted) return "dropped";
  if (ci.state === "green") Object.assign(bill, { ran: true, usd: null });
  const { result, broken, usd, pictures } = await ask(job, input);
  if (bill.ran) bill.usd = usd;
  if (signal.aborted || (await moved(deps, review))) return "dropped";
  if (broken) return { broken: result.summary };
  // Whatever the reviewer makes of it, the user is told what an agent handed in as it found it.
  result.findings = [...settled.kept, ...result.findings].slice(0, LIMITS.findings);
  const diff = await readFile(input.pr.diff, "utf8");
  const linkable = await linkablePaths(result.findings, diff, input.pr.clone);
  return { result, comment: renderReview(result, review.repo, ci.runId, linkable), pictures };
}
