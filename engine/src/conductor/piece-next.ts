// What a ticket does next once a run handed in small pull requests: it waits, `approved` with its next start
// held, while the engine opens, checks and lands them (pieces.ts); then the same agent goes on by the yes the
// ticket has, or the user has it. Always inside the caller's write transaction, as every other next step.
import { randomUUID } from "node:crypto";
import type { Attempt, RoutedTicket } from "../api.ts";
import { changedSinceYes, nextTry } from "./again.ts";
import type { Taken } from "./piece-github.ts";
import type { PieceRow, TicketBranch } from "./piece-rows.ts";
import { piecesReason, piecesWait, theirsWords } from "./piece-words.ts";
import { questionWait } from "./questions.ts";
import { type RoutingInput, toUser } from "./route.ts";
import type { TicketStore } from "./store.ts";

/** How many runs in a row, of one yes, may end in small pull requests: then the user is asked again. */
export const MOST_ROUNDS = 10;

export interface AfterPieces {
  /** `max_failed_attempts`. */
  most: number;
  input: RoutingInput;
  now: Date;
}

/** Why nothing more of the ticket may go in by itself; null while its yes covers that. */
export const piecesHeld = (store: TicketStore, ticket: RoutedTicket, input: RoutingInput) =>
  store.yes(ticket.repo, ticket.number)
    ? changedSinceYes(store, ticket, input)
    : "it has no yes to go on";

/** Has a ticket whose small pull requests may not go in now wait for a new yes, and say why. */
export function askAgain(store: TicketStore, ticket: RoutedTicket, why: string, now: Date): void {
  store.setState(ticket.repo, ticket.number, "awaiting_approval", now);
  store.setYesWaits(ticket, why);
}

function tooMany(store: TicketStore, { repo, number }: RoutedTicket): string | null {
  const after = store.yes(repo, number)?.after ?? 0;
  const parts = new Set(store.ticketPieces({ repo, number }).map((piece) => piece.attempt));
  // One paused at the daily limit isn't done yet: that it goes on is no round of its own.
  const isRound = ({ attempt, outcome }: Attempt) => outcome !== "paused" && parts.has(attempt);
  const rounds = store
    .attempts(repo, number)
    // However it ended: also one whose big pull request couldn't be opened, but none that only asked the user.
    .filter((run) => run.attempt > after && isRound(run));
  if (rounds.length < MOST_ROUNDS) return null;
  return `it has had ${rounds.length} runs in a row that handed in small parts, the most before you are asked again`;
}

/**
 * Moves on a ticket, `running` or `approved`, whose last run ended in small pull requests. Answers whether the
 * user has it now.
 */
export function afterPieces(store: TicketStore, ticket: RoutedTicket, after: AfterPieces): boolean {
  const { repo, number } = ticket;
  const { most, input, now } = after;
  const waits = piecesWait(store, ticket);
  const held = piecesHeld(store, ticket, input);
  if (waits && held) {
    askAgain(store, ticket, held, now);
    return false;
  }
  if (waits) {
    const id = randomUUID();
    store.setState(repo, number, "approved", now);
    store.queueStart({ repo, number, id, due_at: now.toISOString() });
    store.setStartWait(id, { wait: "piece", why: waits });
    return false;
  }
  if (ticket.state !== "running") store.setState(repo, number, "running", now); // where a next try starts from
  const run = store.attempts(repo, number).at(-1) as Attempt;
  const theirs = theirsWords(store, run);
  if (theirs) {
    toUser(store, ticket, theirs, now);
    return true;
  }
  const what = piecesReason(store, run);
  const isUsers = nextTry(store, ticket, { what, most, input, held: tooMany(store, ticket), now });
  const start = store.start(repo, number);
  const answer = start && questionWait(store, ticket);
  if (answer) store.setStartWait(start.id, { wait: "question", why: answer });
  return isUsers;
}

/**
 * Moves on an approved ticket whose one big pull request couldn't be opened: a failed try of the run that asked
 * for it, as when a run opens its own, so its agent hears why. Answers whether the user has it now.
 */
export function afterNoPr(
  store: TicketStore,
  ticket: RoutedTicket,
  { run, why }: { run: Attempt; why: string },
  { most, input, now }: AfterPieces,
): boolean {
  const { repo, number } = ticket;
  store.failHanded(run, why, now.toISOString());
  store.setState(repo, number, "running", now);
  const what = `attempt ${run.attempt} failed: ${why}`;
  return nextTry(store, ticket, {
    ...{ what, before: "retry after ", most, input },
    ...{ held: tooMany(store, ticket), now },
  });
}

/** Notes a ticket's branch as it was found on GitHub: where it is, and what is in it, whoever put it there. */
export function noteRetaken(
  store: TicketStore,
  own: TicketBranch,
  found: Taken & { pieces: readonly PieceRow[] },
): void {
  const { now, pieces, has, merged, added, has_work, closed } = found;
  for (const piece of pieces) {
    store.changePiece(piece, { added: added.has(piece) });
    // One that got a no may be in it below later work, and that answers nothing: only the user's own merge does.
    const isIn = piece.state === "no" ? merged.has(piece) : has.has(piece);
    if (isIn) store.changePiece(piece, { state: "landed" });
    else if (piece.state === "landed") {
      const reason = "it was taken out of the ticket's branch on GitHub";
      store.changePiece(piece, { state: "stopped", reason });
    }
  }
  const landed = now ?? own.landed; // with none there, the next run starts where any does
  const at = { landed, on_github: now !== null, has_work };
  store.changeBranch(own, { ...at, retake: false, closed, ...(closed && { opened: null }) });
}
