// Whose turn it is to be checked again on the newest code. Every merge makes the check of each other open PR
// old, so they take turns: one PR at a time is brought up to date, checked and merged, and the others wait for
// it, so that each is checked again about once. See docs/architecture.md, "One at a time".
import type { RoutedTicket, TicketKey } from "../api.ts";
import { wordsChanged } from "./again.ts";
import { AGAIN, AS_RISKY, FIRST } from "./clashes.ts";
import type { Standing } from "./latest.ts";
import type { Review } from "./review-rows.ts";
import type { ChangeRisk } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** How often a run's work is checked again by itself, however often the default branch moves. */
const MOST_RETESTS = 3;
/** How long a turn lasts, so that one whose check never ends holds nothing up for good. */
const TURN_MS = 2 * 60 * 60_000;

/** A finished PR of a ticket's, at the commit that passed. */
export interface Finished extends TicketKey {
  pr: number;
  head: string;
}

/** The finished review that shipped the ticket's PR, while no other review of it runs. */
export function shipReview(
  store: TicketStore,
  { repo, number }: TicketKey,
  pr: number,
): Review | null {
  const last = store.latestReview(repo, number);
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  const ships = last?.verdict === "ship" && last.pr === pr && !last.stale && !open;
  return ships ? last : null;
}

/** Whether a ticket's work is still in review, and may go in with the words the ticket has now. */
function goesOn(store: TicketStore, { repo, number }: TicketKey): boolean {
  const ticket = store.ticket(repo, number);
  const isOpen = ticket?.state === "in_review" && ticket.github === "open";
  return isOpen && !wordsChanged(store, { repo, number });
}

/** Whether iStack merges a ticket's PR by itself as things are set: one it leaves to the user holds up no other. */
type Merges = (one: TicketKey) => boolean;

/** The PR that is being checked again now, unless only the user, or another PR, can get it any further; or null. */
export function inTurn(
  store: TicketStore,
  repo: string,
  now: Date,
  merges: Merges,
): Finished | null {
  const since = new Date(now.getTime() - TURN_MS).toISOString();
  const going = store
    .retestsSince(repo, since, now.toISOString())
    .find(
      (one) =>
        goesOn(store, one) &&
        merges(one) &&
        store.attempts(repo, one.number).at(-1)?.attempt === one.attempt &&
        !store.merge(repo, one.pr)?.held,
    );
  return going ?? null;
}

/**
 * The PR whose turn comes before that of `mine`, which has to be checked again; null when it is its own. The
 * one opened first of those that are ready goes first; one whose turn ended with nothing goes last.
 */
export function turnBefore(
  store: TicketStore,
  mine: Finished,
  now: Date,
  merges: Merges,
): Finished | null {
  const { repo, pr } = mine;
  const going = inTurn(store, repo, now, merges);
  if (going) return going.pr === pr ? null : going;
  const hadTurn = (one: Finished) =>
    store.retests(repo, one.pr).some(({ head }) => head === one.head);
  const last = hadTurn(mine);
  const ready = store
    .readyMerges(repo)
    .filter((one) => one.pr !== pr && goesOn(store, one) && merges(one) && !hadTurn(one))
    .find((one) => shipReview(store, one, one.pr)?.head === one.head);
  return ready && (last || ready.pr < pr) ? ready : null;
}

export const afterWhy = ({ pr, number }: Finished) =>
  `it goes in after #${pr} (ticket #${number}), whose turn it is, ${FIRST}`;

/** Why a PR whose verdict no longer stands isn't merged, and whether iStack has it checked again itself. */
export interface Recheck {
  why: string;
  again: boolean;
}

/**
 * What to do about a PR whose verdict no longer stands (`moved`). Its branch is brought up to date only on
 * top of a commit of iStack's: on one the user pushed, the next step is theirs.
 */
export function recheckOf(
  store: TicketStore,
  { repo, number, pr, head, attempt }: Finished & { attempt: number },
  { moved, base, ahead, dropped }: Standing & { base: string },
): Recheck {
  const what = `since it was checked, ${moved}`;
  const theirs = (why: string): Recheck => ({ why: `${what}, ${why}`, again: false });
  if (dropped === "kept")
    return theirs(
      "and its branch still has what was dropped, which merging it would bring in again, so it waits for you",
    );
  if (!ahead)
    return theirs(
      `and ${base} has nothing newer to check it with yet. iStack checks it again once it has, or merge it yourself`,
    );
  if (!store.isOwnCommit({ repo, number }, head))
    return theirs(
      "and you pushed to its branch, which iStack then leaves alone. Update it on GitHub to have it checked again, so it waits for you",
    );
  const had = store.retests(repo, pr).filter((one) => one.attempt === attempt);
  // One GitHub was asked for and hasn't made yet is asked for again: it is no new round.
  if (had.length < MOST_RETESTS || had.some((one) => one.head === head))
    return { why: `${what}, ${AGAIN}`, again: true };
  return theirs(
    `and iStack has checked it again ${MOST_RETESTS} times already. Update its branch on GitHub to have it checked once more, so it waits for you`,
  );
}

/**
 * What to do about a PR whose check asked for no proof of what makes it safe, as it is above low risk now and the
 * check took it for low (`safetyFact`, review/port.ts): checked again as what it is, once for each commit and
 * risk, and then the user's. Null for one that is low, or whose check has that proof.
 */
export function riskStep(
  store: TicketStore,
  { repo, number, head, result }: Review,
  { level, raised }: ChangeRisk,
): (Recheck & { what: string }) | null {
  if (level === "low" || result?.safety?.status === "proven") return null;
  const what = `${raised ?? `it is ${level} risk`}, and its check hasn't shown what makes it safe`;
  const had = store
    .riskChecks({ repo, number })
    .some((one) => one.head === head && one.risk === level);
  return had
    ? { what, why: `${what}, nor has another one, so it waits for you`, again: false }
    : { what, why: `${what}, ${AS_RISKY}`, again: true };
}

/**
 * The ticket as a check is to take it: as risky as its files make it (`level`), and one its label calls low also
 * as what one of its commits turned out to be when that was checked again.
 */
export function asRated(
  store: TicketStore,
  ticket: RoutedTicket,
  level: string | null,
): RoutedTicket {
  if (level === "high") return { ...ticket, risk: level };
  if (ticket.risk !== "low") return ticket;
  const more = level === "medium" ? level : store.riskChecks(ticket).at(-1)?.risk;
  return more ? { ...ticket, risk: more } : ticket;
}

/** What the newest code of its base keeps a finished PR from going in for, each in plain words or null. */
export interface Step {
  /** Its verdict no longer stands, and iStack can't have it checked again itself. */
  stuck: string | null;
  /** It has to be checked again, which iStack does once nothing else holds it and it is its turn. */
  again: string | null;
  /** Another goes in first. */
  after: string | null;
}

export function stepOf(
  store: TicketStore,
  mine: Finished,
  recheck: Recheck | null,
  now: Date,
  merges: Merges,
): Step {
  const again = recheck?.again ? recheck.why : null;
  const other = again
    ? turnBefore(store, mine, now, merges)
    : inTurn(store, mine.repo, now, merges);
  const after = other && other.pr !== mine.pr ? afterWhy(other) : null;
  return { stuck: recheck && !recheck.again ? recheck.why : null, again, after };
}
