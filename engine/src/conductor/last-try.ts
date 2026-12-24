// How a ticket's last run ended, in words for the user. The run's own words, which may hold a command
// or a path, stay in its log; but not what it says is wrong with its ticket, which is for the user.
import type {
  AgainView,
  Attempt,
  LastLookView,
  LastTry,
  Route,
  RoutedTicket,
  RunOutcome,
  TicketKey,
} from "../api.ts";
import type { ReviewResult } from "../review/result.ts";
import { isAgain, lastClashed } from "./again.ts";
import { PLANNED } from "./plan.ts";
import { reviewWords } from "./review-words.ts";
import type { PendingFix, TicketStore } from "./store.ts";
import { queuedTastes } from "./taste.ts";
import { fixesAsked } from "./verdict.ts";
import type { Saved } from "./worker.ts";

const ERROR = "It ended with an error";

/**
 * What the reasons the engine writes mean (run.ts, `judge`), first match wins. What a run was denied
 * is said only of one that ended by itself with nothing to show: another was ended by something else.
 */
const MEANS: [RegExp, string][] = [
  [/^you stopped it$/, "You stopped it"],
  [/^the engine stopped/, "iStack closed while it was working"],
  [/^couldn't start: /, "iStack couldn't get it started"],
  [/^past its time budget/, "It took longer than it may"],
  [/^past its dollar budget/, "It cost more than it may"],
  [/^cut short by a usage limit/, "Your Claude plan's limit was reached while it was working"],
  [/^cut short by a refused login/, "Claude Code isn't signed in on this Mac"],
  [/^claude crashed /, "Claude Code crashed while it was working"],
  [/^cut short by /, "Claude couldn't be reached while it was working"],
  [/^(?:claude exited with|the run ended in an error) /, ERROR],
  [
    /^couldn't check its PR /,
    "Its pull request is open, but iStack couldn't check it for passwords and keys",
  ],
  [
    /^(?:couldn't (?:open its|push to) PR|its PR #\d+ ).*what looks like a secret/s,
    "What it wrote holds something that looks like a password or a key",
  ],
  [
    /^couldn't (?:open its|push to) PR.*?: it asked for a PR but committed nothing/,
    "It ended without handing in any work",
  ],
  [/^couldn't (?:open its|push to) PR/, "Its work couldn't be handed in on GitHub"],
  [
    /^it ended without asking for (?:a PR|its fixes to be pushed)(?:, but listed \d+ other problems?)?; denied: /,
    "It tried something it isn't allowed to do",
  ],
  [
    /^it ended without asking for .*, but listed /,
    "It listed other problems it spotted, but handed in no work for this ticket",
  ],
  [/^it ended without asking for /, "It ended without handing in any work"],
  [
    /^its plan holds what looks like a secret/,
    "Its plan holds something that looks like a password or a key",
  ],
  [/^it ended without a plan; denied: /, "It tried something it isn't allowed to do"],
  [/^it ended without a plan/, "It ended without a plan you can read"],
  // Whatever else it says, it holds a command.
  [/\bCommand failed\b|; denied: /, ERROR],
];

/** Why a run ended, by its reason, in a sentence; none when it isn't one the engine writes. */
export function plainWhy(reason: string | null): string | undefined {
  const words = MEANS.find(([pattern]) => pattern.test(reason ?? ""))?.[1];
  return words && `${words}.`;
}

const WITHOUT_PR: readonly RunOutcome[] = [
  ...(["failed", "killed", "orphaned", "unstarted", "stopped", "outside"] as const),
  ...(["ticket_problem", "unplanned"] as const),
];

/** Why a ticket came to the user as its run ended (run.ts, `nextState`): its runs kept failing, ... */
const FAILURES = /^\d+ failed attempts, the most before it comes back to you;/;
/** ... or its agent says the ticket can't be done as it is; ... */
const PROBLEM = /^attempt \d+ says the ticket is wrong, unclear or impossible:/;
/** ... or it would be tried again, but nothing can take it. A route with an agent may say this too. */
const RETRY = /^retry after attempt /;

/** Why nothing can take a retry, by how its reason ends (route.ts, `decideRoute`). */
const NOT_TAKEN: [RegExp, string][] = [
  [/; size [^;]+: too big: split it$/, "It is too big for one run now: split it."],
  [/; no size: too big: split it$/, "It has no size label now: give it one on GitHub."],
  [/; no routing rule matches$/, "No routing rule says who takes it now."],
];

/** What `decideRoute` wrote at the end of a retry's reason, after the run's own words. */
const ROUTED = /^.*; ((?:any ticket|(?:type|risk|size|complexity) [^;→]*) → .*)$/s;

/** Why a ticket whose run ended goes to its agent again, or to the user when nothing can take it. */
function retryReason({ agent, reason }: Pick<Route, "agent" | "reason">): string {
  if (agent === null) {
    const why = NOT_TAKEN.find(([pattern]) => pattern.test(reason))?.[1];
    return why ?? "No agent can take it now.";
  }
  const routed = ROUTED.exec(reason)?.[1];
  return routed ? `Another try: ${routed}` : "It is another try.";
}

/** Why some of a run's work isn't saved, by what the checks on it say (saveWork, isolation.ts). */
const LOST: [RegExp, string][] = [
  [/what looks like a secret/, "it holds something that looks like a password or a key"],
  [/, over \d+$/, "there is too much of it"],
];

/** Some of its files are in a folder that is never saved (commitRest). */
const LEFT = /^left out /;

/** What became of the work of a run that handed in no PR, in a sentence; empty when it had none. */
function savedWords(work: Saved | undefined): string {
  if (!work) return "";
  const why = LOST.find(([pattern]) => pattern.test(work.lost ?? ""))?.[1];
  const lost = `couldn't be saved: ${why ?? "iStack couldn't read it safely"}`;
  if (!work.saved) return `What it had done ${lost}.`;
  if (LEFT.test(work.lost ?? ""))
    return "What it had done is saved for the next try, but for a folder iStack never saves.";
  if (work.lost) return `What it had committed is saved for the next try. The rest ${lost}.`;
  if (!work.further) return "It left nothing new to save.";
  return "What it had done is saved for the next try.";
}

/** Why a run ended, for the user: its agent's own words when they are about the ticket. */
const ended = ({ outcome, reason }: Attempt): string | null =>
  outcome === "ticket_problem" ? reason : (plainWhy(reason) ?? `${ERROR}.`);

/** Why a run ended, and what became of its work, for the user. */
const wentHow = (store: TicketStore, run: Attempt): string =>
  [ended(run), savedWords(store.savedBy(run))].filter(Boolean).join(" ");

/** Whether the issue's body isn't the one approved, which the last run was given. */
function issueChanged(store: TicketStore, { repo, number }: TicketKey): boolean {
  const body = store.body(repo, number);
  return body !== undefined && body.hash !== body.approved;
}

/** What a review, or CI, asked to be fixed on a PR, in a sentence. */
const askedFor = (result: ReviewResult, pr: number | null) => {
  const what = reviewWords(fixesAsked(result));
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}${pr ? ` (pull request #${pr})` : ""}.`;
};

/** How each of the ticket's failed tries went, oldest first, in a sentence each (failedTries). */
export function triesOf(store: TicketStore, { repo, number }: TicketKey): string[] {
  const runs = store.attempts(repo, number);
  const prOf = (attempt: number) => runs.find((run) => run.attempt === attempt)?.pr ?? null;
  const failed = store.failedRuns(repo, number).map((run) => ({
    attempt: run.attempt,
    how: ended(run) as string,
  }));
  const sentBack = store.fixesAskedOf(repo, number).map(({ attempt, result }) => ({
    attempt,
    how: askedFor(result, prOf(attempt)),
  }));
  const all = [...failed, ...sentBack].sort((a, b) => a.attempt - b.attempt);
  return all.map(({ how }) => how);
}

/** What its review, or CI, sent the ticket's PR back for, in a sentence or two. */
function sentBack(store: TicketStore, ticket: TicketKey, fix: PendingFix): string {
  const asked = askedFor(fix.review, fix.pr);
  if (!lastClashed(store, ticket)) return asked;
  return `Its work had passed, then other changes came into its branch. ${asked}`;
}

/** Why the ticket's next run, or the one going on, isn't its first: how the `runs` before it went. */
function whyAgain(store: TicketStore, { repo, number }: TicketKey, runs: Attempt[]): string {
  const last = runs.findLast((run) => run.ended_at !== null && run.outcome !== "looked");
  const fix = store.pendingFix(repo, number);
  const judged = fix && store.latestReview(repo, number)?.attempt;
  const since = last && last.attempt !== judged ? wentHow(store, last) : "";
  return [since, fix && sentBack(store, { repo, number }, fix)].filter(Boolean).join(" ");
}

/**
 * Which try a ticket is on, and why (AgainView), once an earlier run of it came to nothing and it goes
 * on: while its next run is queued without a new yes, or going. A run that planned was no try at it.
 * `most` is `max_failed_attempts`.
 */
export function againView(
  store: TicketStore,
  ticket: RoutedTicket,
  most: number | null,
): { again?: AgainView } {
  const { repo, number, state } = ticket;
  const running = state === "running";
  if (queuedTastes(store, ticket).length) return {}; // a change to finished work is no other try at it
  const first = store.lastAttempt(repo, number); // none since it was last put through routing again
  if (!first || !(running || (state === "approved" && isAgain(store, ticket)))) return {};
  const runs = store.attempts(repo, number);
  const now = runs.at(-1) as Attempt;
  const before = running ? runs.slice(0, -1) : runs;
  const earlier = before.filter(({ outcome }) => !PLANNED.includes(outcome));
  const last = earlier.at(-1);
  if (!last) return {};
  const look = store.lastLook(repo, number) !== undefined;
  const same = running ? store.resumed(now) : null;
  const tries = store.failedTries(repo, number);
  const why = whyAgain(store, ticket, earlier);
  return {
    again: { try: Math.min(tries + 1, most ?? Infinity), most, why, same, ...(look && { look }) },
  };
}

/** What a ticket whose tries are used up came to: how each went, and what its last look found. */
export function lastLookView(
  store: TicketStore,
  ticket: RoutedTicket,
): { last_look?: LastLookView } {
  const { repo, number, state, route } = ticket;
  if (state !== "needs_user" || !FAILURES.test(route?.reason ?? "")) return {};
  const last = store.lastAttempt(repo, number);
  const found = last?.outcome === "looked" ? last.reason : null;
  return { last_look: { tries: triesOf(store, ticket), found } };
}

/** The run a ticket waits for the user after (LastTry); none when it waits for another reason. */
export function lastTry(store: TicketStore, ticket: RoutedTicket): { last_try?: LastTry } {
  const { repo, number, state, route } = ticket;
  const reason = route?.reason ?? "";
  const cameBack = [FAILURES, RETRY, PROBLEM].some((pattern) => pattern.test(reason));
  const waits = state === "awaiting_approval" || (state === "needs_user" && cameBack);
  const newest = waits ? store.lastAttempt(repo, number) : undefined;
  const last =
    newest?.outcome === "looked"
      ? store.attempts(repo, number).findLast((run) => run.outcome !== "looked")
      : newest;
  if (!last || !WITHOUT_PR.includes(last.outcome) || last.pr !== null) return {};
  const { outcome, usd, log } = last;
  const failures = store.failedAttempts(repo, number);
  const work = store.savedBy(last);
  const why = wentHow(store, last);
  const changed = outcome === "ticket_problem" && issueChanged(store, ticket);
  return {
    last_try: {
      ...{ outcome, failures, why, usd, log },
      ...(work?.further && { saved: true as const }),
      ...(changed && { changed: true as const }),
    },
  };
}

/** A route's reason with what the user needn't read left out: a sentence, not a list of facts. */
export function plainReason(route: Pick<Route, "agent" | "reason">): string {
  const { reason } = route;
  if (/^sent back by the user\b/.test(reason)) return "It was sent back by the user.";
  if (RETRY.test(reason)) return retryReason(route);
  if (PROBLEM.test(reason)) return "Its agent says this ticket can't be done as it is written.";
  if (!FAILURES.test(reason)) return reviewWords(reason);
  const failures = Number.parseInt(reason, 10);
  const times = ["", "once", "twice"][failures] ?? `${failures} times`;
  return `It failed ${times}, so it came back to you.`;
}
