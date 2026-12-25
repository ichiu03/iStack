// What a ticket does next once a run handed in small pull requests: it waits, `approved` with its next start
// held, while the engine opens, checks and lands them (pieces.ts); then the same agent goes on by the yes the
// ticket has, or the user has it. Always inside the caller's write transaction, as every other next step.
import { randomUUID } from "node:crypto";
import type { RoutedTicket } from "../api.ts";
import { changedSinceYes, nextTry } from "./again.ts";
import { piecesReason, piecesWait, theirsWords } from "./piece-words.ts";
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
  const rounds = store
    .attempts(repo, number)
    .filter((run) => run.attempt > after && run.outcome === "waiting").length;
  if (rounds < MOST_ROUNDS) return null;
  return `it has had ${rounds} runs in a row that handed in small parts, the most before you are asked again`;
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
  const run = store.lastAttempt(repo, number);
  if (!run) return false;
  const theirs = theirsWords(store, run);
  if (theirs) {
    toUser(store, ticket, theirs, now);
    return true;
  }
  const what = piecesReason(store, run);
  return nextTry(store, ticket, { what, most, input, held: tooMany(store, ticket), now });
}
