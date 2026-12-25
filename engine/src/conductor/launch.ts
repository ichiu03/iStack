// Launching a run: what the user's Run (server.ts) and an approval that starts the work (starts.ts)
// share. See docs/architecture.md, "Runs".
import type { Attempt, RoutedTicket, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import type { Holds } from "../repos.ts";
import { type PrView, readCi, viewPr } from "../review/gather.ts";
import { CLASH, OUTSIDE } from "../review/result.ts";
import { readNames } from "../settings.ts";
import { isAgain } from "./again.ts";
import { claimRun, type FixedPr, type RunPlaces, startLimits } from "./dispatch.ts";
import { outsiderOf, stillAsks } from "./outside-review.ts";
import { prWaits } from "./pr-waits.ts";
import { routingInput } from "./route.ts";
import type { Runner } from "./run.ts";
import { bodyFacts, type PendingFix, Refusal, type TicketStore } from "./store.ts";
import { fetchIssue } from "./sync.ts";
import { changeOf } from "./taste.ts";
import { mainFirst } from "./undo-words.ts";
import { askAwaited } from "./waits.ts";

/** What runs workers, and where. */
export interface Workers {
  runner: Runner;
  places: RunPlaces;
}

export interface LaunchDeps extends Workers {
  gh: Gh;
  registryFile: string;
  settingsFile: string;
  /** What keeps new work from the ticket's repo; nothing when left out. */
  holds?: Holds | undefined;
}

/** What a launch is for, when it isn't the user's own Run. */
interface LaunchFor {
  /** The queued start the run is for. */
  start?: string;
  /** When that start was looked at: what GitHub said since of what it waits for is new enough. */
  since?: Date;
  signal?: AbortSignal;
}

/** A run claimed and ready for `Runner.start`. */
export interface Launched {
  attempt: Attempt;
  ticket: RoutedTicket;
  body: string;
}

/** The workers given, or a `Refusal` (503) when this engine can't run any. */
export function canRun(workers: Workers | undefined): Workers {
  if (!workers) throw new Refusal(503, "this engine doesn't run workers");
  if (workers.runner.deps.sandbox) return workers;
  throw new Refusal(
    503,
    "workers run only in Claude Code's sandbox, and this engine has it off (ISTACK_WORKER_SANDBOX=0)",
  );
}

/** Refuses while the repo takes no new work. */
async function mayStart(holds?: Holds): Promise<void> {
  const why = await holds?.();
  if (why) throw new Refusal(503, why);
}

/** Where a ticket that couldn't start a run went, in words; one still `approved` waits for others. */
const WENT = {
  needs_user: "went to you",
  awaiting_approval: "went back for approval",
  in_review: "went back to review",
  approved: "hasn't started yet",
};

/** What a fix's PR is asked about by: when, and who the outside reviewer is. */
interface Asking {
  now: Date;
  outsider: () => Promise<string>;
}

/**
 * The PR a run would change, as GitHub has it now. What the user picked waits for nothing there: the window
 * says beside the answers when others have put commits on it, so their press was a yes to those too.
 */
async function changedPr(
  store: TicketStore,
  gh: Gh,
  key: TicketKey,
  asking: Asking,
): Promise<FixedPr | null> {
  const change = changeOf(store, key);
  if (!change) return null;
  return "review" in change
    ? fixedPr(store, gh, key, change, asking)
    : viewPr(gh, key.repo, change.pr);
}

/** Whether a PR to settle still clashes; throws why nobody can tell yet, or why it has to wait. */
function stillClashes(pr: number, { mergeable }: PrView, waits: string | null): boolean {
  if (mergeable === "MERGEABLE") return false;
  if (mergeable !== "CONFLICTING")
    throw new Error(`GitHub is still working out whether PR #${pr} clashes`);
  if (waits) throw new Error(waits);
  return true;
}

/**
 * The PR a fix would run on, as GitHub has it now. What it changes is read for every fix, one the user just
 * said yes to as well: that is what notes a high risk, which needs a plan first, and the start waits while
 * GitHub can't say.
 */
async function fixedPr(
  store: TicketStore,
  gh: Gh,
  key: TicketKey,
  { pr, head, review }: PendingFix,
  { now, outsider }: Asking,
): Promise<FixedPr> {
  const view = await viewPr(gh, key.repo, pr);
  const ciPassed = review.adapter === "ci" && (await readCi(gh, key.repo, head)).state === "green";
  const outside = review.adapter === OUTSIDE && view.state === "OPEN" && view.headRefOid === head;
  const pleased = outside && !(await stillAsks(gh, key.repo, pr, await outsider()));
  const clash = review.adapter === CLASH && view.state === "OPEN" && view.headRefOid === head;
  const unclashed = clash && !stillClashes(pr, view, mainFirst(store, key.repo, now));
  const asks = view.state === "OPEN" && !ciPassed && !unclashed && !pleased;
  const waits = asks ? await prWaits(store, gh, key, pr) : null; // which also notes a raised risk
  return { ...view, ciPassed, unclashed, pleased, waits: isAgain(store, key) ? waits : null };
}

/**
 * Refreshes an approved ticket's issue, and what it waits for, from GitHub, then claims its run
 * (claimRun, one transaction); null, claiming nothing, once `signal` has aborted. A ticket that can't
 * run is a `Refusal` saying where it went.
 */
export async function launch(
  store: TicketStore,
  key: TicketKey,
  deps: LaunchDeps,
  { start, signal, since }: LaunchFor = {},
): Promise<Launched | null> {
  const { runner, places } = canRun(deps);
  await mayStart(deps.holds);
  const asking = { now: () => runner.now(), since: since ?? runner.now(), signal };
  const { repo, number } = key;
  if (!store.ticket(repo, number)) throw new Refusal(404, `no ticket ${repo}#${number}`);
  const issue = await fetchIssue(forRepo(deps.gh, repo), repo, number);
  store.upsert(issue.facts, runner.now());
  store.setBody(repo, number, issue.body);
  const [input, owner, login, { names }, cloud] = await Promise.all([
    routingInput(deps.registryFile, deps.settingsFile, runner.agents),
    runner.owner(),
    runner.login(),
    readNames(deps.settingsFile),
    runner.cloudRoom(repo),
  ]);
  const trusted = [repo.split("/")[0] as string, ...(login ? [login] : [])];
  const bodyHash = bodyFacts(issue.body).hash;
  // A fix runs on its PR's branch: only while GitHub has the PR open at the commit reviewed.
  const outsider = () => outsiderOf(deps, key.repo);
  const pr = await changedPr(store, deps.gh, key, { now: runner.now(), outsider });
  await askAwaited(store, deps.gh, key, asking);
  const limits = await startLimits(deps); // last: the user may have switched the daily limit on since
  await mayStart(deps.holds); // or this repo off
  if (signal?.aborted) return null;
  const { author } = issue;
  const run = { input, limits, places, owner, author, trusted, bodyHash, pr, start, names, cloud };
  const claim = claimRun(store, key, run, runner.now());
  if ("back" in claim) {
    throw new Refusal(409, `ticket ${repo}#${number} ${WENT[claim.to]}: ${claim.back}`);
  }
  const ticket = store.routedTicket(repo, number) as RoutedTicket;
  return { attempt: claim.attempt, ticket, body: issue.body ?? "" };
}
