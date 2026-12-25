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
import { plain } from "../review/plain.ts";
import { CLASH, type ReviewResult } from "../review/result.ts";
import { isAgain, lastClashed } from "./again.ts";
import { isUnproven } from "./catch-up-picks.ts";
import { commitsLeft, filesLeft } from "./left-out.ts";
import { afterPiecesWords, handedParts, piecesWords } from "./piece-words.ts";
import { PLANNED } from "./plan.ts";
import { reviewWords } from "./review-words.ts";
import type { PendingFix, TicketStore } from "./store.ts";
import { queuedTastes } from "./taste.ts";
import { undoneFor, undoneWords } from "./undo-words.ts";
import { fixesAsked } from "./verdict.ts";
import type { Saved } from "./worker.ts";

const ERROR = "It ended with an error";
/** The one thing to do about what only the cloud does wrong. */
const CLOUD_OFF =
  "If it happens again, turn the cloud off in the settings to have it run on this Mac";
const SECRET = "What it wrote holds something that looks like a password or a key";

/**
 * What ended a run, as far as what helps next goes: the user; something that cut it short and says
 * nothing of the work; the Claude plan's limit, or no login, here or on GitHub's machines; its own time
 * or dollar limit in the cloud; the agent itself, with nothing to show (`silent`) or for what is wrong with the
 * ticket (`problem`); what looks like a secret in a PR that is on GitHub already; or else its own failure.
 */
export type Cause =
  | ("user" | "cut" | "limit" | "login" | "cloud_login" | "budget" | "silent" | "problem")
  | ("secret" | "own");

/** How the reason starts of a run whose change iStack didn't take as trivial: a whole sentence for the user. */
export const CALLED_TRIVIAL = "Its agent called the change trivial, but";

/**
 * What the reasons the engine writes mean (run.ts, `judge`), first match wins. What a run was denied
 * is said only of one that ended by itself with nothing to show: another was ended by something else.
 */
const MEANS: [RegExp, string, Cause][] = [
  [
    new RegExp(`^${CALLED_TRIVIAL} `),
    "It called its change trivial, and iStack doesn't take it as that",
    "cut",
  ],
  [/^you stopped it$/, "You stopped it", "user"],
  [/^the engine stopped/, "iStack closed while it was working", "cut"],
  [/^the daily limit is (?:reached: |\$0)/, "It was paused at the daily limit", "cut"],
  [
    /^iStack can't (?:tell what work costs|read its limits): /,
    "iStack paused it, as it couldn't tell whether the daily limit is reached",
    "cut",
  ],
  [
    /^it said nothing for \d+ minutes$/,
    "Nothing was heard of it for long, so iStack stopped it",
    "cut",
  ],
  [
    /^it went quiet twice in a row/,
    "It went quiet twice in a row, and did nothing new in between",
    "silent",
  ],
  [/^couldn't start: /, "iStack couldn't get it started", "cut"],
  [/^past its time budget/, "It took longer than it may", "budget"],
  [/^past its dollar budget/, "It cost more than it may", "budget"],
  [
    /^cut short by a usage limit/,
    "Your Claude plan's limit was reached while it was working",
    "limit",
  ],
  [
    /^cut short on GitHub by a refused login/,
    "Claude's login on GitHub's machines was refused: make a new one with claude setup-token, and save it on GitHub as CLAUDE_CODE_OAUTH_TOKEN in istack-agents",
    "cloud_login",
  ],
  [
    /^cut short on GitHub's machine/,
    `GitHub's machine stopped before the work was done. ${CLOUD_OFF}`,
    "cut",
  ],
  [
    /^its work couldn't be fetched from GitHub/,
    `GitHub didn't hand its work back. ${CLOUD_OFF}`,
    "cut",
  ],
  [
    /^the engine refused what came back from GitHub/,
    `What came back from GitHub's machine isn't work iStack can take in. ${CLOUD_OFF}`,
    "own",
  ],
  [
    /^some of its work is missing/,
    `Some of its work didn't come back from GitHub's machine. ${CLOUD_OFF}`,
    "own",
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
  [/^its PR #\d+ .*what looks like a secret/s, SECRET, "secret"],
  [/^couldn't (?:open its|push to) PR.*what looks like a secret/s, SECRET, "own"],
  [
    /^couldn't (?:open its|push to) PR.*?: it asked for a PR but committed nothing/,
    "It ended without handing in any work",
    "own",
  ],
  [
    /^couldn't (?:open its|push to) PR.*?: it didn't settle the clash/,
    "It didn't settle what clashes with the changes merged since",
    "own",
  ],
  [
    /^couldn't (?:open its|push to) PR.*?: (?:its commits|its PR's title or body) names? another of your repos/,
    "What it made names another of your repos, so iStack sent none of it to GitHub",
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
  [
    /^its plan holds what looks like a secret/,
    "Its plan holds something that looks like a password or a key",
    "own",
  ],
  [/^it ended without a plan; denied: /, "It tried something it isn't allowed to do", "silent"],
  [/^it ended without a plan/, "It ended without a plan you can read", "silent"],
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
  return cause === "own" && outcome !== "failed" && outcome !== "unplanned" ? "cut" : cause;
}

/**
 * The PR on GitHub that the ticket's newest run left something like a secret in, if it did: such a run
 * failed, so it has no PR of its own (`Attempt.pr`), and only its reason says which one it is.
 */
export function secretPr(store: TicketStore, { repo, number }: TicketKey): number | null {
  const last = store.lastAttempt(repo, number);
  if (!last || causeOf(last) !== "secret") return null;
  return Number(/^its PR #(\d+) /.exec(last.reason ?? "")?.[1]) || null;
}

const WITHOUT_PR: readonly RunOutcome[] = [
  ...(["failed", "killed", "orphaned", "unstarted", "stopped", "outside"] as const),
  ...(["paused", "quiet"] as const),
  ...(["ticket_problem", "unplanned", "waiting", "not_trivial"] as const),
];

/** What iStack writes in place of what an agent said of its ticket, when it has none of it. */
export const UNSAID = /^(?:It gave a reason iStack couldn't read: |It didn't say what is wrong\.$)/;

/** Somebody else's words in quotation marks that only iStack closes, so that none are taken for its own. */
export const inQuotes = (words: string): string => `“${words.replace(/[“”]/g, '"')}”`;

/** Somebody else's words for the user, never to be taken for iStack's: named, and closed only by iStack. */
export const ownWords = (who: "agent" | "reviewer", words: string): string =>
  `The ${who}'s own words: ${inQuotes(words)}`;

/** What iStack says of a ticket its agent says can't be done; the agent's own words are apart from it. */
export const CANT_DO = "Its agent says this ticket can't be done as it is written.";

/** Why a ticket came to the user as its run ended (run.ts, `nextState`): its runs kept failing, ... */
const FAILURES = /^\d+ failed attempts, the most before it comes back to you;/;
/** ... or its agent says the ticket can't be done as it is; ... */
const PROBLEM = /^attempt \d+ says the ticket is wrong, unclear or impossible:/;
/** ... or it would be tried again, but nothing can take it. A route with an agent may say this too. */
const RETRY = /^retry after attempt /;
/** ... or someone else had a hand in one of its small pull requests (piece-words.ts, `theirsWords`). */
const THEIRS = /^attempt \d+ waiting: someone else /;

/** Why nothing can take a ticket, by how its reason ends (route.ts, `decideRoute`). */
const NOT_TAKEN: [RegExp, string][] = [
  [
    /(?:^|; )size [^;]+: too big: split it$/,
    "Its size label stops it: take that off on GitHub and try again, unless it holds more than one result.",
  ],
  [
    /(?:^|; )no size: too big: split it$/,
    "It had no size, which tickets no longer need: try again.",
  ],
  [/(?:^|; )no routing rule matches$/, "No routing rule says who takes it now."],
];

/** Why no agent can take a ticket now, by the reason routing gave it to the user for. */
export const cantStart = (reason: string): string =>
  NOT_TAKEN.find(([pattern]) => pattern.test(reason))?.[1] ?? "No agent can take it now.";

/** What `decideRoute` wrote at the end of a retry's reason, after the run's own words. */
const ROUTED = /^.*; ((?:any ticket|(?:type|risk|size|complexity) [^;→]*) → .*)$/s;

/** Why a ticket whose run ended goes to its agent again, or to the user when nothing can take it. */
function retryReason({ agent, reason }: Pick<Route, "agent" | "reason">): string {
  if (agent === null) return cantStart(reason);
  const routed = ROUTED.exec(reason)?.[1];
  return routed ? `Another try: ${routed}` : "It is another try.";
}

/** Why some of a run's work isn't saved, by what the checks on it say (saveWork, isolation.ts). */
const LOST: [RegExp, string][] = [
  [/what looks like a secret/, "it holds something that looks like a password or a key"],
  [/, over \d+$/, "there is too much of it"],
];

/** That a run's clone is kept, as its work couldn't be saved from it yet (saveAgain). */
const keptWords = ({ saved }: Saved, { worktree }: Attempt) =>
  `${
    saved
      ? "Only what it had committed is saved for the next try so far"
      : "What it had done isn't saved yet"
  }: something went wrong on this Mac. Nothing is lost: its folder is kept, ${worktree}, and iStack tries again by itself.`;

/** `workWords`, by what is kept of its work. */
const savedWords = (work: Saved | undefined, run: Attempt): string =>
  work?.kept ? keptWords(work, run) : work ? overWords(work) : "";

/** The same of a run whose clone is gone. */
function overWords(work: Saved): string {
  const why = LOST.find(([pattern]) => pattern.test(work.lost ?? ""))?.[1];
  const lost = `couldn't be saved: ${why ?? "iStack couldn't read it safely"}`;
  if (!work.saved && work.lost) return `What it had done ${lost}.`;
  if (work.lost) return `What it had committed is saved for the next try. The rest ${lost}.`;
  const [files, commits] = [filesLeft(work.left ?? [], true), commitsLeft(work.left ?? [])];
  const but = files && `, but for ${files}`;
  const said = work.further
    ? `What it had done is saved for the next try${but}.`
    : `It left nothing new to save.${files && ` Left out: ${files}.`}`;
  return [said, commits].filter(Boolean).join(" ");
}

/** What became of the work of a run that handed in no PR, in a sentence; empty when it had none. */
export const workWords = (store: TicketStore, run: Attempt): string =>
  savedWords(store.savedBy(run), run);

/** Why a run ended, for the user: in its agent's own words when they are about the ticket. */
function ended({ outcome, reason }: Attempt): string | null {
  if (outcome === "not_trivial") return `${reason}.`;
  if (outcome !== "ticket_problem") return plainWhy(reason) ?? `${ERROR}.`;
  return reason && (UNSAID.test(reason) ? reason : ownWords("agent", reason));
}

/** What may still come of a run in the cloud that ended here while GitHub didn't list or show it. */
const mayRun = (store: TicketStore, run: Attempt) =>
  store.cloudRun(run)?.state === "unlisted" &&
  "GitHub may still be running it: iStack stops it there as soon as GitHub lists it.";

/** Why a run ended, and what became of its work, for the user. */
const wentHow = (store: TicketStore, run: Attempt): string => {
  if (run.outcome === "waiting") return piecesWords(store, run);
  const parts = handedParts(store, run) && piecesWords(store, run);
  return [ended(run), parts, mayRun(store, run), savedWords(store.savedBy(run), run)]
    .filter(Boolean)
    .join(" ");
};

/**
 * That a small part got no answer, so that it is checked only with the rest, and why: for the ticket, as long as it
 * is what its last run with parts came to. The why is a line of whoever looked, so in quotation marks.
 */
export function foldedWords(store: TicketStore, key: TicketKey): { unchecked_part?: string } {
  const all = store.ticketPieces(key);
  const last = all.at(-1)?.attempt;
  const first = all.find(({ attempt, state }) => attempt === last && state === "folded");
  if (!first) return {};
  const [why] = (first.reason ?? "").split("\n");
  const said = why ? ` Why: ${inQuotes(why)}` : "";
  return {
    unchecked_part: `Its small part ${inQuotes(first.title)} couldn't be checked by itself, so it goes in with the one big pull request, with any part after it.${said}`,
  };
}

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
  const sentBack = store
    .fixesAskedOf(repo, number)
    .map(({ attempt, result }) => ({ attempt, how: askedFor(result, prOf(attempt)) }));
  const partBack = (attempt: number) => ({ attempt, how: "One of its small parts was sent back." });
  const parts = store.refused({ repo, number });
  const refused = parts.map(({ attempt }) => partBack(attempt));
  const more = parts.flatMap(({ attempt, times }) => Array(times - 1).fill(partBack(attempt)));
  const broke = store
    .brokeMain({ repo, number })
    .map(({ attempt, pr }) => ({ attempt, how: undoneWords({ pr }) }));
  // One try a run, said by the last thing that went wrong with it, beside those it put right as it worked.
  const byRun = new Map(
    [...sentBack, ...refused, ...failed, ...broke].map((one) => [one.attempt, one]),
  );
  const all = [...more, ...byRun.values()].sort((a, b) => a.attempt - b.attempt);
  return all.map(({ how }) => how);
}

/** What its review, or CI, sent the ticket's PR back for, in a sentence or two. */
function sentBack(store: TicketStore, ticket: TicketKey, fix: PendingFix): string {
  const asked = askedFor(fix.review, fix.pr);
  if (!lastClashed(store, ticket) || fix.review.adapter === CLASH) return asked;
  return `Its work had passed, then other changes came into its branch. ${asked}`;
}

/** Why the ticket's next run, or the one going on, isn't its first: how the `runs` before it went. */
function whyAgain(store: TicketStore, { repo, number }: TicketKey, runs: Attempt[]): string {
  const last = runs.findLast((run) => run.ended_at !== null && run.outcome !== "looked");
  const undone = undoneFor(store, { repo, number });
  if (undone && last?.pr === undone.pr) return undoneWords(undone);
  const fix = store.pendingFix(repo, number);
  const judged = fix && store.latestReview(repo, number)?.attempt;
  const since = last && last.attempt !== judged ? wentHow(store, last) : "";
  return [since, fix && sentBack(store, { repo, number }, fix)].filter(Boolean).join(" ");
}

/** Whether what follows `last` is no other try: there was none, or its small pull requests came to no no. */
const isFirst = (store: TicketStore, last: Attempt | undefined): boolean =>
  !last ||
  (last.outcome === "waiting" &&
    !store.refused(last).some(({ attempt }) => attempt === last.attempt));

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
  if (isFirst(store, earlier.at(-1))) return {};
  const look = store.lastLook(repo, number) !== undefined;
  const same = running ? store.resumed(now) : null; // null too while it is being set up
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

/**
 * Whether a ticket is with the user for another try, or could be. Finished work that waits to be changed to
 * the user's pick isn't.
 */
function waitsForTry(store: TicketStore, ticket: RoutedTicket): boolean {
  const { state, route } = ticket;
  if (state === "awaiting_approval") return !queuedTastes(store, ticket).length;
  const cameBack = [FAILURES, RETRY, PROBLEM, THEIRS].some((one) => one.test(route?.reason ?? ""));
  return state === "needs_user" && cameBack;
}
const inCloud = (store: TicketStore, run: Attempt) => {
  const cloud = store.cloudRun(run);
  return cloud ? { cloud } : {};
};

/** The run a ticket waits for the user after (LastTry); none when it waits for another reason. */
export function lastTry(store: TicketStore, ticket: RoutedTicket): { last_try?: LastTry } {
  const { repo, number } = ticket;
  const newest = waitsForTry(store, ticket) ? store.lastAttempt(repo, number) : undefined;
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
      ...inCloud(store, last),
    },
  };
}

/** What a review that blocked a PR said of it, after the engine's own words (verdict.ts). */
const BLOCKED = /^(the review of PR #\d+ was blocked): (.+)$/s;

/** What iStack says of a PR held only because not all of it is proven, whatever that is. */
const HELD = "It waits for you, as not all of it is proven.";

/**
 * What iStack says of a review that sent the ticket to the user, and apart, what the reviewer said: as
 * the engine wrote it, so for whoever shows it to hide its paths. Null when no review did.
 */
export function blockedWords(
  store: TicketStore,
  { repo, number, route }: RoutedTicket,
): { own: string; found: string | null } | null {
  const [, blocked, found] = BLOCKED.exec(route?.reason ?? "") ?? [];
  if (!blocked || !found) return null;
  if (!isUnproven(route?.reason ?? null)) return { own: blocked, found };
  // What isn't proven is iStack's own line, with the reviewer's under it (review/port.ts, `judge`).
  const summary = store.latestReview(repo, number)?.result?.summary ?? "";
  if (plain(summary) !== found) return { own: `${blocked}: ${HELD}`, found: null };
  const [line, ...rest] = summary.split("\n");
  return { own: `${blocked}: ${line}`, found: rest.join("\n") || null };
}

/** Why the user's last yes to a ticket started nothing (dispatch.ts, `sendBack`), while it waits again. */
const NOT_STARTED = /^.*; not started: (.+?)(?:; reassigned by the user to .*)?$/s;

/** Why a ticket that waits for a yes had one that came to nothing, in plain words; null when it hadn't. */
export const notStarted = ({ state, route }: RoutedTicket): string | null =>
  (state === "awaiting_approval" && NOT_STARTED.exec(route?.reason ?? "")?.[1]) || null;

/** A route's reason with what the user needn't read left out: a sentence, not a list of facts. */
export function plainReason(route: Pick<Route, "agent" | "reason">): string {
  const { reason } = route;
  if (/^sent back by the user\b/.test(reason)) return "It was sent back by the user.";
  if (RETRY.test(reason)) return retryReason(route);
  if (PROBLEM.test(reason)) return CANT_DO;
  const parts = afterPiecesWords(reason);
  if (parts) return parts;
  if (!FAILURES.test(reason)) return reviewWords(reason);
  const failures = Number.parseInt(reason, 10);
  const times = ["", "once", "twice"][failures] ?? `${failures} times`;
  return `It failed ${times}, so it came back to you.`;
}

/** Why a ticket is where it is, for the user: what a reviewer said of it is named as the reviewer's. */
export function reasonWords(
  store: TicketStore,
  ticket: RoutedTicket & { route: Pick<Route, "agent" | "reason"> },
): string {
  const { own, found } = blockedWords(store, ticket) ?? {};
  if (!own) return plainReason(ticket.route);
  if (!found) return reviewWords(own);
  return `${own.replace(/\.$/, "")}. ${ownWords("reviewer", reviewWords(found))}`;
}
