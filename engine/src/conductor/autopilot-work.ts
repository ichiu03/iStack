// How far the tickets autopilot covers are, as far as whether anything is left for it: read from the
// store alone at each look (autopilot-watch.ts). See docs/architecture.md, "Autopilot".
import type { RoutedTicket, TicketState } from "../api.ts";
import { prOf } from "./approval.ts";
import { leftOpenBy } from "./clashes.ts";
import * as limits from "./dispatch.ts";
import { NO_GROUP } from "./group.ts";
import { DRAFT, goesElsewhere, MISSED, OTHER_BRANCH } from "./merges.ts";
import { piecesInCheck, piecesWaiting, type Waiting } from "./piece-words.ts";
import { risky } from "./pr-waits.ts";
import { isLevel } from "./risk.ts";
import type { TicketStore } from "./store.ts";
import { awaitedBy, judgeWaits } from "./waits.ts";

/**
 * What a covered ticket is at. `works`: a run, a review or a start that is due. `outside`: it waits for
 * GitHub, CI or a network that is gone, which may never answer. `perhaps`: the same, and then today's money
 * has room for its check only if that is of a small fix. `behind`: for another ticket. `tomorrow`:
 * the daily limit is reached. `theirs`: over, or nothing goes on until the user does something.
 */
export type Standing = "works" | "outside" | "perhaps" | "behind" | "tomorrow" | "theirs";

/** What it goes by besides the store. */
export interface WorkFacts {
  limits: limits.StartLimits;
  /** Where runs may go besides the Mac; none while that is off. */
  cloud: limits.CloudRoom | undefined;
  /** Automatic reviews are on: with them off or paused no pull request goes on by itself. */
  reviews: boolean;
  /** The most dollars the ticket's next review may cost, and the most if it is of a small fix. */
  reviewUsd(ticket: RoutedTicket): { most: number; least: number };
  /** The most dollars the check of one of its small pull requests may cost. */
  pieceUsd?(ticket: RoutedTicket): number;
  /** The default branch fails its checks, so nothing merges: until iStack has undone that, or the user has. */
  main: "outside" | "theirs" | null;
  /** Merging by itself is on: iStack undoes a merge that broke the default branch, and merges what isn't covered too. */
  undoes: boolean;
  /** iStack may merge covered pull requests. */
  merges: boolean;
  now: Date;
}

const GONE: readonly TicketState[] = ["new", "awaiting_approval", "needs_user"];
/** How merges.ts says that a pull request is the user's to merge, or its checks theirs to switch back on. */
const FOR_YOU =
  /waits for (?:you|your yes|your tests-approved label)$|, or merge it yourself$|^(?:a check is|\d+ checks are) switched off on GitHub /;
const isYours = (why: string) =>
  FOR_YOU.test(why) ||
  [MISSED, DRAFT, OTHER_BRANCH].includes(why) ||
  goesElsewhere(why) ||
  leftOpenBy(why) !== null;
const BEHIND = /\(ticket #(\d+)\) was opened first .*waits for that one to merge$/;
/** The same of one whose turn it is to be checked on the newest code (turns.ts). */
const AFTER = /^it goes in after #\d+ \(ticket #(\d+)\), /;

function limited(limit: limits.Limit | null): Standing {
  if (!limit || "slots" in limit) return "works";
  const { room } = limits.moneyWords(limit);
  if (room === "never") return "theirs";
  return room === "tomorrow" ? "tomorrow" : "works";
}

/** The tickets on the way to one that others wait for. */
type Via = readonly number[];

/** Whether the user has to merge a ticket's pull request in the end, whatever becomes of it until then. */
const endsWithUser = (store: TicketStore, { repo, number, risk }: RoutedTicket) =>
  store.raisedRisk(repo, number) !== null ||
  risky({ level: isLevel(risk) ? risk : null, raised: null }) !== null;

/**
 * One that waits for `others` to merge: `behind`, as those that autopilot covers count for themselves. One it
 * doesn't cover counts here, but only while iStack works on it and is to merge it: nothing goes on once any of
 * them is the user's.
 */
function behind(
  store: TicketStore,
  { repo, number }: RoutedTicket,
  others: number[],
  facts: WorkFacts,
  via: Via,
): Standing {
  if (!facts.undoes || !facts.reviews || facts.main === "theirs") return "behind";
  const on = [...via, number];
  const all = others.map((one): { now: Standing; covered: boolean } => {
    const covered = store.isCovered({ repo, number: one });
    const ticket = on.includes(one) ? undefined : store.routedTicket(repo, one);
    const over = ticket?.github !== "open" || (!covered && endsWithUser(store, ticket));
    return { now: over ? "theirs" : standing(store, ticket, facts, on), covered };
  });
  if (all.some(({ now }) => now === "theirs" || now === "behind")) return "behind";
  const rest = all.flatMap(({ now, covered }) => (covered ? [] : now));
  if (!rest.length) return "behind";
  return (["tomorrow", "perhaps"] as const).find((one) => rest.includes(one)) ?? "outside";
}

function starting(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts, via: Via): Standing {
  const start = store.start(ticket.repo, ticket.number);
  if (!start || !ticket.route?.agent) return "theirs"; // nothing will start it
  const pieces = piecesWaiting(store, ticket);
  if (pieces) return onPieces(store, ticket, pieces, facts);
  // As the store has it now, not as the start last said: what it waits for may just have merged.
  const waits = judgeWaits(store, ticket);
  // Only once its start was looked at, which asks GitHub: until then a ticket it names counts as open.
  if (waits && start.wait === "ticket")
    return waits.stuck ? "behind" : behind(store, ticket, awaitedBy(store, ticket), facts, via);
  if (start.wait === "retrying") return "outside";
  return start.wait === "daily_limit"
    ? limited(limits.limitReached(store, ticket, facts, facts.now))
    : "works";
}

/** One whose small pull requests are out (pieces.ts): on GitHub, or in their check, which costs money. */
function onPieces(
  store: TicketStore,
  ticket: RoutedTicket,
  { piece }: Waiting,
  facts: WorkFacts,
): Standing {
  if (piece?.state === "checking") return "works";
  const usd = piece?.state === "open" ? (facts.pieceUsd?.(ticket) ?? 0) : 0;
  return usd ? checking(store, facts, { most: usd, least: usd }) : "outside";
}

function inReview(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts, via: Via): Standing {
  const { repo, number } = ticket;
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  if (open) return "works";
  if (!facts.reviews) return "theirs";
  const last = store.latestReview(repo, number);
  if (last?.verdict !== "ship" || last.stale) {
    // Its checks, then its review, which may have to wait for the next day's money.
    return checking(store, facts, facts.reviewUsd(ticket));
  }
  return merging(store, ticket, last.head, facts, via);
}

/** One whose check comes next: whether today's money has room for it, once its CI is done. */
function checking(
  store: TicketStore,
  facts: WorkFacts,
  { most, least }: { most: number; least: number },
): Standing {
  const over = (usd: number) => limits.moneyLimit(store, usd, facts.limits, facts.now);
  const limit = over(most);
  if (!limit) return "outside";
  const held = limited(limit);
  if (held === "works" || over(least)) return held;
  return held === "tomorrow" ? "perhaps" : "outside";
}

/** A pull request that passed its review at `head`: iStack merges it, or it waits. */
function merging(
  store: TicketStore,
  ticket: RoutedTicket,
  head: string,
  facts: WorkFacts,
  via: Via,
): Standing {
  const { merges, main } = facts;
  const pr = prOf(store, ticket);
  const row = pr === null ? undefined : store.merge(ticket.repo, pr);
  if (row?.state === "merging") return "outside";
  if (!merges) return "theirs";
  if (main) return main;
  const why = (row?.head === head && row.why) || "";
  // The group is asked by itself for one that a single fresh agent passed (`stillEnough`, group.ts).
  if (why.includes(NO_GROUP)) return "outside";
  return waiting(store, ticket, why, facts, via);
}

/** One that isn't merged for that reason, which may have passed since it was written, minutes ago. */
function waiting(
  store: TicketStore,
  ticket: RoutedTicket,
  why: string,
  facts: WorkFacts,
  via: Via,
): Standing {
  if (isYours(why)) return "theirs";
  const first = Number(BEHIND.exec(why)?.[1] ?? 0);
  if (first && store.ticket(ticket.repo, first)?.state !== "merged")
    return behind(store, ticket, [first], facts, via);
  return hasTurn(store, ticket.repo, why) ? "behind" : "outside";
}

/**
 * Whether it still is the turn of the covered one it goes in after: one that is the user's by now has none. A
 * turn of one that autopilot doesn't cover ends by itself, which nothing else is awake for.
 */
function hasTurn(store: TicketStore, repo: string, why: string): boolean {
  const other = { repo, number: Number(AFTER.exec(why)?.[1] ?? 0) };
  if (store.ticket(repo, other.number)?.state !== "in_review" || !store.isCovered(other))
    return false;
  const pr = prOf(store, other);
  return pr !== null && !store.merge(repo, pr)?.held;
}

/** How far a ticket has got, for the time it may hang there (autopilot-watch.ts). */
export interface Got {
  /** What it got to: its state, its runs and its last finished review. */
  to: string;
  /** When its review that runs now began; null while none does. */
  review: string | null;
  /** Its review can't begin yet: as many run as may at once. */
  queued: boolean;
}

/** How far a ticket has got while iStack reviews `most` pull requests at once. */
export function progress(store: TicketStore, ticket: RoutedTicket, most: number): Got {
  const { repo, number, state } = ticket;
  const running = store.openReviews();
  const mine = running.find((one) => one.repo === repo && one.number === number);
  const last = store.latestReview(repo, number);
  const small = state === "approved" ? piecesWaiting(store, ticket) : undefined;
  const big = state === "in_review" && !mine && (last?.verdict !== "ship" || last.stale);
  const waits = big || small?.piece?.state === "open";
  const checked = small?.piece?.state === "checking" ? small.piece.started_at : null;
  const at = small ? ` ${small.piece?.n ?? "whole"}` : "";
  return {
    to: `${state} ${store.attempts(repo, number).length} ${last?.started_at}${at}`,
    review: mine?.started_at ?? checked,
    queued: waits && running.length + piecesInCheck(store) >= most,
  };
}

/** One that was merged: over once it is known what that did to the default branch, and that is undone. */
export function merged(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  const { repo, number } = ticket;
  const mine = store.mainWatches(repo).filter((row) => row.number === number);
  const looks = mine.some(({ state }) => state === "watching");
  const undoes = facts.undoes && mine.some(({ state }) => state === "broke" || state === "undone");
  return facts.main !== "theirs" && (looks || undoes) ? "outside" : "theirs";
}

/** Where a ticket autopilot covers stands. */
export function standing(
  store: TicketStore,
  ticket: RoutedTicket,
  facts: WorkFacts,
  via: Via = [],
): Standing {
  if (ticket.state === "merged") return merged(store, ticket, facts);
  if (GONE.includes(ticket.state)) return "theirs";
  if (ticket.state === "running") return "works";
  return ticket.state === "approved"
    ? starting(store, ticket, facts, via)
    : inReview(store, ticket, facts, via);
}
