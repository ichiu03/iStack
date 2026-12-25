// How far the tickets autopilot covers are, as far as whether anything is left for it: read from the
// store alone at each look (autopilot-watch.ts). See docs/architecture.md, "Autopilot".
import type { RoutedTicket, TicketState } from "../api.ts";
import { prOf } from "./approval.ts";
import * as limits from "./dispatch.ts";
import { NO_GROUP } from "./group.ts";
import { MISSED } from "./merges.ts";
import { piecesWaiting, type Waiting } from "./piece-words.ts";
import type { TicketStore } from "./store.ts";
import { judgeWaits } from "./waits.ts";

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
  /** iStack undoes a merge that broke the default branch: merging by itself is on. */
  undoes: boolean;
  /** iStack may merge covered pull requests. */
  merges: boolean;
  now: Date;
}

const GONE: readonly TicketState[] = ["new", "awaiting_approval", "needs_user"];
/** How merges.ts says that a pull request is the user's to merge, or its checks theirs to switch back on. */
const YOURS =
  /waits for (?:you|your yes|your tests-approved label)$|, or merge it yourself$|^(?:a check is|\d+ checks are) switched off on GitHub /;
const BEHIND = /\(ticket #(\d+)\) was opened first .*waits for that one to merge$/;
/** The same of one whose turn it is to be checked on the newest code (turns.ts). */
const AFTER = /^it goes in after #\d+ \(ticket #(\d+)\), /;

function limited(limit: limits.Limit | null): Standing {
  if (!limit || "slots" in limit) return "works";
  const { room } = limits.moneyWords(limit);
  if (room === "never") return "theirs";
  return room === "tomorrow" ? "tomorrow" : "works";
}

function starting(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  const start = store.start(ticket.repo, ticket.number);
  if (!start || !ticket.route?.agent) return "theirs"; // nothing will start it
  const pieces = piecesWaiting(store, ticket);
  if (pieces) return onPieces(store, ticket, pieces, facts);
  // As the store has it now, not as the start last said: what it waits for may just have merged.
  const waits = judgeWaits(store, ticket);
  // Only once its start was looked at, which asks GitHub: until then a ticket it names counts as open.
  if (waits && start.wait === "ticket") return "behind";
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

function inReview(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  const { repo, number } = ticket;
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  if (open) return "works";
  if (!facts.reviews) return "theirs";
  const last = store.latestReview(repo, number);
  if (last?.verdict !== "ship" || last.stale) {
    // Its checks, then its review, which may have to wait for the next day's money.
    return checking(store, facts, facts.reviewUsd(ticket));
  }
  return merging(store, ticket, last.head, facts);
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
  { merges, main }: WorkFacts,
): Standing {
  const pr = prOf(store, ticket);
  const row = pr === null ? undefined : store.merge(ticket.repo, pr);
  if (row?.state === "merging") return "outside";
  if (!merges) return "theirs";
  if (main) return main;
  const why = (row?.head === head && row.why) || "";
  // The group is asked by itself for one that a single fresh agent passed (`stillEnough`, group.ts).
  if (why.includes(NO_GROUP)) return "outside";
  if (why === MISSED || YOURS.test(why)) return "theirs";
  return isBehind(store, ticket.repo, why) ? "behind" : "outside";
}

/**
 * Whether it waits for another ticket's to merge, which may have since that was written, minutes ago. A turn
 * of one that autopilot doesn't cover ends by itself, which nothing else is awake for.
 */
function isBehind(store: TicketStore, repo: string, why: string): boolean {
  const merges = (one: string) => store.ticket(repo, Number(one))?.state === "merged";
  const first = BEHIND.exec(why)?.[1];
  if (first !== undefined) return !merges(first);
  const turn = AFTER.exec(why)?.[1];
  return turn !== undefined && !merges(turn) && store.isCovered({ repo, number: Number(turn) });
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
  const waits = state === "in_review" && !mine && (last?.verdict !== "ship" || last.stale);
  const small = state === "approved" ? piecesWaiting(store, ticket) : undefined;
  const checked = small?.piece?.state === "checking" ? small.piece.started_at : null;
  const at = small ? ` ${small.piece?.n ?? "whole"}` : "";
  return {
    to: `${state} ${store.attempts(repo, number).length} ${last?.started_at}${at}`,
    review: mine?.started_at ?? checked,
    queued: waits && running.length >= most,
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
export function standing(store: TicketStore, ticket: RoutedTicket, facts: WorkFacts): Standing {
  if (ticket.state === "merged") return merged(store, ticket, facts);
  if (GONE.includes(ticket.state)) return "theirs";
  if (ticket.state === "running") return "works";
  return ticket.state === "approved"
    ? starting(store, ticket, facts)
    : inReview(store, ticket, facts);
}
