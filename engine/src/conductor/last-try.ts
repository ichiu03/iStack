// How a ticket's last run ended, in words for the user. The run's own words, which may hold a command
// or a path, stay in its log; but not what it says is wrong with its ticket, which is for the user.
import type { Attempt, LastTry, Route, RoutedTicket, RunOutcome, TicketKey } from "../api.ts";
import { reviewWords } from "./review-words.ts";
import type { TicketStore } from "./store.ts";
import type { Saved } from "./worker.ts";

const ERROR = "It ended with an error";

/**
 * What ended a run, as far as what helps next goes: the user; something that cut it short and says
 * nothing of the work; the Claude plan's limit, or no login; its own time or dollar budget; the agent
 * itself, with nothing to show (`silent`) or for what is wrong with the ticket (`problem`); or else its
 * own failure.
 */
export type Cause = "user" | "cut" | "limit" | "login" | "budget" | "silent" | "problem" | "own";

/**
 * What the reasons the engine writes mean (run.ts, `judge`), first match wins. What a run was denied
 * is said only of one that ended by itself with nothing to show: another was ended by something else.
 */
const MEANS: [RegExp, string, Cause][] = [
  [/^you stopped it$/, "You stopped it", "user"],
  [/^the engine stopped/, "iStack closed while it was working", "cut"],
  [/^couldn't start: /, "iStack couldn't get it started", "cut"],
  [/^past its time budget/, "It took longer than it may", "budget"],
  [/^past its dollar budget/, "It cost more than it may", "budget"],
  [
    /^cut short by a usage limit/,
    "Your Claude plan's limit was reached while it was working",
    "limit",
  ],
  [/^cut short by a refused login/, "Claude Code isn't signed in on this Mac", "login"],
  [/^claude crashed /, "Claude Code crashed while it was working", "cut"],
  [/^cut short by /, "Claude couldn't be reached while it was working", "cut"],
  [/^(?:claude exited with|the run ended in an error) /, ERROR, "own"],
  [
    /^couldn't check its PR /,
    "Its pull request is open, but iStack couldn't check it for passwords and keys",
    "own",
  ],
  [
    /^(?:couldn't (?:open its|push to) PR|its PR #\d+ ).*what looks like a secret/s,
    "What it wrote holds something that looks like a password or a key",
    "own",
  ],
  [
    /^couldn't (?:open its|push to) PR.*?: it asked for a PR but committed nothing/,
    "It ended without handing in any work",
    "own",
  ],
  [/^couldn't (?:open its|push to) PR/, "Its work couldn't be handed in on GitHub", "own"],
  [
    /^it ended without asking for (?:a PR|its fixes to be pushed)(?:, but listed \d+ other problems?)?; denied: /,
    "It tried something it isn't allowed to do",
    "silent",
  ],
  [
    /^it ended without asking for .*, but listed /,
    "It listed other problems it spotted, but handed in no work for this ticket",
    "silent",
  ],
  [/^it ended without asking for /, "It ended without handing in any work", "silent"],
  // Whatever else it says, it holds a command.
  [/\bCommand failed\b|; denied: /, ERROR, "own"],
];

/** Why a run ended, by its reason, in a sentence; none when it isn't one the engine writes. */
export function plainWhy(reason: string | null): string | undefined {
  const words = MEANS.find(([pattern]) => pattern.test(reason ?? ""))?.[1];
  return words && `${words}.`;
}

/** What ended a run. A reason not known here is its own failure only if the engine says it failed. */
export function causeOf({ outcome, reason }: Pick<Attempt, "outcome" | "reason">): Cause {
  if (outcome === "ticket_problem") return "problem";
  const cause = MEANS.find(([pattern]) => pattern.test(reason ?? ""))?.[2] ?? "own";
  return cause === "own" && outcome !== "failed" ? "cut" : cause;
}

const WITHOUT_PR: readonly RunOutcome[] = [
  ...(["failed", "killed", "orphaned", "unstarted", "stopped", "outside"] as const),
  "ticket_problem",
];

/** What iStack says of a ticket its agent says can't be done; the agent's own words are apart from it. */
export const CANT_DO = "Its agent says this ticket can't be done as it is written.";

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

/** `workWords`, by what is kept of its work. */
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

/** What became of the work of a run that handed in no PR, in a sentence; empty when it had none. */
export const workWords = (store: TicketStore, run: Attempt): string =>
  savedWords(store.savedBy(run));

/** Why a run ended, for the user: its agent's own words when they are about the ticket. */
const ended = ({ outcome, reason }: Attempt): string | null =>
  outcome === "ticket_problem" ? reason : (plainWhy(reason) ?? `${ERROR}.`);

/** Whether the issue's body isn't the one approved, which the last run was given. */
function issueChanged(store: TicketStore, { repo, number }: TicketKey): boolean {
  const body = store.body(repo, number);
  return body !== undefined && body.hash !== body.approved;
}

/** The run a ticket waits for the user after (LastTry); none when it waits for another reason. */
export function lastTry(store: TicketStore, ticket: RoutedTicket): { last_try?: LastTry } {
  const { repo, number, state, route } = ticket;
  const reason = route?.reason ?? "";
  const cameBack = [FAILURES, RETRY, PROBLEM].some((pattern) => pattern.test(reason));
  const waits = state === "awaiting_approval" || (state === "needs_user" && cameBack);
  const last = waits ? store.lastAttempt(repo, number) : undefined;
  if (!last || !WITHOUT_PR.includes(last.outcome) || last.pr !== null) return {};
  const { outcome, usd, log } = last;
  const failures = store.failedAttempts(repo, number);
  const work = store.savedBy(last);
  const why = [ended(last), savedWords(work)].filter(Boolean).join(" ");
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
  if (PROBLEM.test(reason)) return CANT_DO;
  if (!FAILURES.test(reason)) return reviewWords(reason);
  const failures = Number.parseInt(reason, 10);
  const times = ["", "once", "twice"][failures] ?? `${failures} times`;
  return `It failed ${times}, so it came back to you.`;
}
