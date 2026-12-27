// One agent owns its ticket: after a try that failed, was cut short, or whose PR its checks or its
// review sent back, the same agent goes on by itself, covered by the user's one yes, for at most
// `max_failed_attempts` failed tries; then one last look, and the user has it. Whatever moves a ticket
// on calls `nextTry` inside its own write transaction, so a next try is queued once or not at all.
// See docs/architecture.md, "One agent per ticket".
import { randomUUID } from "node:crypto";
import type { Attempt, Route, RoutedTicket, RunOutcome, TicketKey } from "../api.ts";
import { CLASH } from "../review/result.ts";
import type { Agreed } from "./again-rows.ts";
import { pausedWait } from "./pause.ts";
import {
  decideRoute,
  LOOKS_LAST,
  pickedFor,
  type RoutingInput,
  termsNow,
  toUser,
} from "./route.ts";
import { bodyFacts, CRASHED, type TicketStore } from "./store.ts";

/** How often a ticket goes on by itself after what is no failed try: work cut short, or a clash. */
export const MOST_CUT_SHORT = 3;
const MINUTE = 60_000;
/** How long each of those waits when what cut it short is outside iStack, such as the plan's limit. */
const OUTSIDE_WAITS_MS = [10 * MINUTE, 60 * MINUTE, 300 * MINUTE];
const CUT_SHORT: readonly RunOutcome[] = [
  "orphaned",
  "unstarted",
  "outside",
  "superseded",
  "quiet",
];

/** Whether a run was cut short: it ended without failing, and with no PR of its own. */
const wasCutShort = (store: TicketStore, run: Attempt) =>
  CUT_SHORT.includes(run.outcome) ||
  (run.outcome === "killed" &&
    (run.reason?.startsWith(CRASHED) || store.savedBy(run)?.further === true));

/** Whether a run that ended goes on as the same run: it was cut short, or paused, which never counts. */
const isUnfinished = (store: TicketStore, run: Attempt) =>
  run.outcome === "paused" || wasCutShort(store, run);

/** How many of the runs a yes covers were cut short. */
function cutShort(store: TicketStore, { repo, number }: TicketKey, after: number): number {
  const covered = store.attempts(repo, number).filter((run) => run.attempt > after);
  return covered.filter((run) => wasCutShort(store, run)).length;
}

const lastOf = (store: TicketStore, { repo, number }: TicketKey) =>
  store.attempts(repo, number).at(-1);

/** Whether the ticket's PR was last sent back for a clash with what came into its branch, not for its work. */
export function lastClashed(store: TicketStore, { repo, number }: TicketKey): boolean {
  const last = store.latestReview(repo, number);
  if (last?.verdict !== "fix" || !store.isOwnCommit(last, last.head)) return false;
  if (last.result?.adapter === CLASH) return true;
  return store.clashes(repo, number).at(-1) === last.attempt;
}

/** Why a fix of the PR's commit `head` waits for the user when it isn't iStack's own; else null. */
export const onOthers = (store: TicketStore, key: TicketKey, head: string): string | null =>
  store.isOwnCommit(key, head)
    ? null
    : "its pull request holds commits iStack didn't put there, so a fix on top of them waits for you";

/** Whether the ticket's next run is one the user's yes already covered a run before. */
export function isAgain(store: TicketStore, key: TicketKey): boolean {
  const yes = store.yes(key.repo, key.number);
  return yes !== undefined && (lastOf(store, key)?.attempt ?? 0) > yes.after;
}

/** Whether the ticket still reads as the user said yes to it: its title, its labels and its text. */
export function yesStands(store: TicketStore, { repo, number }: TicketKey): boolean {
  const body = store.body(repo, number);
  return store.yes(repo, number)?.same === true && !!body && body.hash === body.approved;
}

/** Whether a title isn't one the user gave their word on: the last they had the ticket go on by, or approved. */
const isNewTitle = (agreed: Agreed | undefined, title: string | undefined) =>
  !!agreed && title !== agreed.title && title !== agreed.approved_title;

/**
 * Whether the ticket's words, as they are `now` (the store's when left out), aren't ones its work may go in by:
 * a title the user agreed to, and the text they approved, which Review again doesn't. Its labels don't
 * count, nor does it need a yes: one that came back to the user has none.
 */
export function wordsChanged(
  store: TicketStore,
  { repo, number }: TicketKey,
  now?: { title: string; body: string },
): boolean {
  const hash = now ? bodyFacts(now.body).hash : store.body(repo, number)?.hash;
  const title = now?.title ?? store.ticket(repo, number)?.title;
  const said = store.approvedBody(repo, number);
  return (said && said.hash !== hash) || isNewTitle(store.agreed(repo, number), title);
}

/**
 * Whether a check of the ticket's PR waits for its old words: none is paid for of words the user gave no word on,
 * neither with their yes nor, later, with Review again or as they had it go on, however it came to be in review.
 */
export function checkWaits(store: TicketStore, { repo, number }: TicketKey): boolean {
  const agreed = store.agreed(repo, number);
  if (!agreed) return false;
  const { hash = null, approved = null } = store.body(repo, number) ?? {};
  const isNewText = hash !== agreed.body && hash !== approved;
  return isNewText || isNewTitle(agreed, store.ticket(repo, number)?.title);
}

/**
 * Why a run the yes covers can't go on as the user said yes to it, in plain words; null when it can.
 * Asked as the next try is queued, and again with GitHub's newest facts as it is claimed.
 */
export function changedSinceYes(
  store: TicketStore,
  ticket: RoutedTicket,
  input: RoutingInput,
): string | null {
  const { github } = ticket;
  const last = lastOf(store, ticket);
  if (github !== "open") return "its issue is no longer open for work on GitHub";
  if (!yesStands(store, ticket)) return "the ticket or its labels changed since you said yes";
  if (!last) return null;
  if (input.unavailable.has(last.agent)) return "its agent is off";
  const { model } = termsNow(ticket, last.agent, input);
  return model ? null : "its agent's model is no longer listed";
}

/** Why nothing more of the ticket's work may start or go in by itself, in plain words; null when it may. */
export const noYes = (store: TicketStore, ticket: RoutedTicket, input: RoutingInput) =>
  store.yes(ticket.repo, ticket.number)
    ? changedSinceYes(store, ticket, input)
    : "it has no yes to go on";

/**
 * Why work that keeps being cut short, or keeps clashing with what others merged, waits for a new yes,
 * in plain words; null while it may go on.
 */
function cutShortTooOften(store: TicketStore, ticket: TicketKey): string | null {
  const after = store.yes(ticket.repo, ticket.number)?.after ?? 0;
  const clashes = store.clashes(ticket.repo, ticket.number).filter((run) => run > after).length;
  const times = cutShort(store, ticket, after) + clashes;
  if (times <= MOST_CUT_SHORT) return null;
  const what = clashes ? "was cut short, or clashed with what others merged," : "was cut short";
  return `its work ${what} ${times} times, and iStack goes on by itself only ${MOST_CUT_SHORT} times`;
}

/** What a ticket's next try starts from. */
type Decided = Omit<Route, "routed_at">;

export interface Next {
  /** What the last one came to, for the route's reason, and what that begins with for a retry. */
  what: string;
  before?: string;
  /** `max_failed_attempts`. */
  most: number;
  input: RoutingInput;
  /** Why its PR waits for the user, so that no fix of it starts by itself. */
  held?: string | null;
  /** Why the user is needed at once, so that not even a last look starts. */
  stops?: string | null;
  now: Date;
}

/** When the next try may start: at once, but for what is outside iStack and may take a while. */
function dueAt(store: TicketStore, ticket: TicketKey, last: Attempt | undefined, now: Date) {
  const outside = last?.outcome === "outside" || last?.outcome === "unstarted";
  const yes = store.yes(ticket.repo, ticket.number);
  const nth = outside && yes ? cutShort(store, ticket, yes.after) : 0;
  return new Date(now.getTime() + (OUTSIDE_WAITS_MS[nth - 1] ?? 0)).toISOString();
}

/**
 * Approves the ticket's next run by the yes it already has, and queues its start: for one that was paused,
 * before all that hasn't begun, the one that began first in front.
 */
function queue(store: TicketStore, ticket: RoutedTicket, last: Attempt | undefined, now: Date) {
  const { repo, number } = ticket;
  const paused = last?.outcome === "paused";
  const due_at = paused ? last.started_at : dueAt(store, ticket, last, now);
  const id = randomUUID();
  store.setState(repo, number, "approved", now);
  store.queueStart({ repo, number, id, due_at });
  if (paused) store.setStartWait(id, pausedWait(store.savedBy(last)));
}

/** Queues the last look: read-only, by the same agent. */
function queueLastLook(
  store: TicketStore,
  ticket: RoutedTicket,
  { why, input, now }: { why: string; input: RoutingInput; now: Date },
): void {
  const { repo, number } = ticket;
  const last = lastOf(store, ticket) as Attempt;
  const { agent } = last;
  const { said } = pickedFor(ticket.route, agent);
  // `why` can quote the run: with LOOKS_LAST after it, none of that reads as the user's own pick.
  const quoted = pickedFor({ reason: why }, agent).said;
  const reason = said || quoted ? `${why}${LOOKS_LAST}${said}` : why;
  const terms = { ...termsNow(ticket, agent, input), minutes: null, usd: null };
  store.setRoute(repo, number, { agent, ...terms, reason, routed_at: now.toISOString() });
  queue(store, ticket, last, now);
  store.keepLastLook(ticket, why);
}

/** After the most failed tries: a last look, or the user at once. Answers whether the user has it now. */
function lastLookOrUser(
  store: TicketStore,
  ticket: RoutedTicket,
  { what, input, stops, now }: Next,
  tries: number,
): boolean {
  const why = `${tries} failed attempts, the most before it comes back to you; ${what}`;
  const looks = !stops && noYes(store, ticket, input) === null;
  if (looks) queueLastLook(store, ticket, { why, input, now });
  else toUser(store, ticket, why, now);
  return !looks;
}

/**
 * `next` with what the ticket's agent runs on now: what the user picked for this ticket holds for its next
 * tries too, unless that model is gone.
 */
function asPicked(ticket: RoutedTicket, next: Decided, input: RoutingInput): Decided {
  if (!next.agent) return next;
  const terms = termsNow(ticket, next.agent, input);
  if (!terms.model) return next;
  return { ...next, ...terms, reason: `${next.reason}${pickedFor(ticket.route, next.agent).said}` };
}

/**
 * Moves on a ticket whose try came to nothing yet, still `running` or `in_review`: the same agent
 * again by itself; or it waits for a yes, saying why; or, after the most
 * failed tries, a last look and then the user. Answers whether the user has it now.
 */
export function nextTry(store: TicketStore, ticket: RoutedTicket, next: Next): boolean {
  const { repo, number } = ticket;
  const { what, before = "", input, held = null, now } = next;
  const tries = store.failedTries(repo, number);
  if (tries >= next.most) return lastLookOrUser(store, ticket, next, tries);
  const waits =
    next.stops ?? noYes(store, ticket, input) ?? held ?? cutShortTooOften(store, ticket);
  const last = store.lastAttempt(repo, number);
  const { route, state } = decideRoute(ticket, input);
  const goes = !waits && last !== undefined && state === "awaiting_approval";
  const same = { ...route, ...(goes && { agent: last.agent }) };
  const terms = asPicked(ticket, { ...same, reason: `${before}${what}; ${route.reason}` }, input);
  store.setRoute(repo, number, { ...terms, routed_at: now.toISOString() });
  if (goes) {
    queue(store, ticket, last, now);
    return false;
  }
  store.setState(repo, number, state, now);
  if (waits) store.setYesWaits(ticket, waits);
  return false;
}

/**
 * Queues the same run once more when the last one was only cut short, or has to be done with pstack
 * (NotTrivial), and the yes still covers it. Answers whether it did: for a run that is none of its ticket's
 * tries.
 */
export function goesOn(
  store: TicketStore,
  ticket: RoutedTicket,
  input: RoutingInput,
  now: Date,
): boolean {
  const run = lastOf(store, ticket) as Attempt;
  const goes = run.outcome === "not_trivial" || isUnfinished(store, run);
  if (!goes || run.outcome === "superseded") return false;
  if (noYes(store, ticket, input) ?? cutShortTooOften(store, ticket)) return false;
  queue(store, ticket, run, now);
  return true;
}

/**
 * Moves on a ticket whose last look ended: to the user, whatever it came to, or to the same look once
 * more when it was cut short. Answers whether the user has it now.
 */
export function afterLastLook(
  store: TicketStore,
  ticket: RoutedTicket,
  { why, input, now }: { why: string; input: RoutingInput; now: Date },
): boolean {
  const run = lastOf(store, ticket) as Attempt;
  const stays = noYes(store, ticket, input) ?? cutShortTooOften(store, ticket);
  if (isUnfinished(store, run) && !stays) {
    queueLastLook(store, ticket, { why, input, now });
    return false;
  }
  toUser(store, ticket, why, now);
  return true;
}
