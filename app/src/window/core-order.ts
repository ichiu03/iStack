// The page's order: which part each ticket is in, and the place it has there. What needs the user is
// the engine's own list (api.ts, `Board.waiting`), in its order; nothing here ranks anything.
import type { Board, BoardTicket, BoardWaiting, Category } from "../../../engine/src/api.ts";
import { idOf, type State } from "./core-state.ts";

/** What needs the user, who works on what, then finished work: what to try, and what has shipped. */
export const CATEGORIES: Category[] = ["needs_yes", "working", "ready", "shipped"];

/** How long the user must have left the window alone before what is in it changes places. */
const ALONE_MS = 60_000;

/**
 * What the ticket waits for the user for, as the engine lists it; undefined when it doesn't. What main
 * waits for is only a merged ticket's: one that is back at work stands for itself.
 */
export const waitsOf = (
  { number, state }: BoardTicket,
  { waiting }: Board,
): BoardWaiting | undefined =>
  waiting.find((one) => one.number === number && (one.for !== "main" || state === "merged"));

/** The part a ticket is in. */
export function partOf(ticket: BoardTicket, board: Board): Category {
  const { number, category } = ticket;
  if (waitsOf(ticket, board)) return "needs_yes";
  if (board.ready.some((one) => one.number === number)) return "ready";
  // One on its way through routing isn't on the engine's list, and stays where it was.
  return category === "ready" ? "working" : category;
}

const lastFirst = (a: BoardTicket, b: BoardTicket) => b.updated_at.localeCompare(a.updated_at);

/** One part's tickets as the engine has them now: by number, but for the two that have an order. */
function inPart(board: Board, category: Category): BoardTicket[] {
  const tickets = board.tickets.filter((one) => partOf(one, board) === category);
  if (category === "shipped") return tickets.sort(lastFirst);
  if (category !== "needs_yes") return tickets;
  const listed = board.waiting.flatMap((one) => tickets.find((t) => t.number === one.number) ?? []);
  return [...new Set([...listed, ...tickets])];
}

const keyOf = (category: Category, ticket: BoardTicket) => `${category} ${idOf(ticket)}`;

/**
 * Takes the order of the board that just came. While the user is at the window, what is on show keeps
 * its place and what is new goes last in its part, so nothing moves under their eyes or the pointer;
 * once they have left it alone for a while, or have done something to a ticket, it is as the engine has it.
 */
export function takeOrder(state: State, now: number): void {
  const { board, order, touched, acted, sync } = state;
  if (!board) return;
  const fresh = CATEGORIES.flatMap((one) => inPart(board, one).map((t) => keyOf(one, t)));
  const checked = sync.at !== null || sync.error !== null; // before that, tickets are still coming in
  const stay = checked && !acted && now - touched < ALONE_MS;
  const kept = stay ? order.filter((key) => fresh.includes(key)) : [];
  state.acted = false;
  state.order = [...kept, ...fresh.filter((key) => !kept.includes(key))];
}

/** One part's tickets in the order they are on show. */
export function ordered({ board, order }: State, category: Category): BoardTicket[] {
  const place = (ticket: BoardTicket) => {
    const at = order.indexOf(keyOf(category, ticket));
    return at < 0 ? order.length : at;
  };
  return board ? inPart(board, category).sort((a, b) => place(a) - place(b)) : [];
}

/** Every ticket in the order the window lists it. */
export const listed = (state: State): BoardTicket[] =>
  CATEGORIES.flatMap((category) => ordered(state, category));

/** The ticket on show: the user's choice, or the first there is when it is none or gone. */
export function selectedTicket(state: State): BoardTicket | null {
  const all = listed(state);
  return all.find((one) => idOf(one) === state.selected) ?? all[0] ?? null;
}
