// The page's order, what it says to do about each ticket that waits, and that it holds still while the
// user is at it.
import { describe, expect, it } from "vitest";
import type { Board, BoardTicket, Press, TicketState } from "../../engine/src/api.ts";
import { boardOf, waits } from "../../test-support/page-lists.ts";
import { listed, takeOrder } from "../src/window/core-order.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const MINUTE = 60_000;

const ticket = (number: number, state: TicketState, more: object = {}) =>
  ({
    ...{ repo: "octo/demo", number, title: `Ticket ${number}`, state, github: "open", pr: null },
    ...{ category: state === "running" ? "working" : "needs_yes", model: "Opus 5.5", run: null },
    ...{ route: { agent: "a", model: "m", effort: "low" }, reason: "docs", waiting: null },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, start: null, updated_at: "" },
    ...more,
  }) as unknown as BoardTicket;
const inReview = (number: number, category: string) =>
  ticket(number, "in_review", { category, pr: number + 100 });

const stateOf = (board: Board, more: Partial<State> = {}): State => ({
  ...{ ...firstState(), status: null, board },
  ...{ sync: { at: NOW, running: false, error: null }, ...more },
});
const viewOf = (state: State) => buildView(state, { bar: {}, alfred: {} } as never, NOW);
const numbers = (state: State) => listed(state).map(({ number }) => number);

describe("what needs the user", () => {
  it("is the engine's list in its order, whatever the ticket's category or number", () => {
    const tickets = [
      ticket(1, "awaiting_approval"),
      ticket(2, "running"),
      inReview(3, "ready"),
      inReview(4, "ready"),
      inReview(5, "working"),
    ];
    const [one, , three, , five] = tickets as [BoardTicket, 0, BoardTicket, 0, BoardTicket];
    const waiting = [three, five, one].map((of) => waits(of as BoardTicket));
    const view = viewOf(stateOf(boardOf(tickets, { waiting })));
    expect(view.groups.map(({ cards }) => cards.map((card) => card.number))).toEqual([
      ["#3", "#5", "#1"],
      ["#2"],
      ["#4"],
      [],
    ]);
    expect(view.ticket).toMatchObject({ number: "#3", category: "needs_yes", where: "Needs you" });
  });

  it("isn't a ticket that goes on by itself, and says why another didn't", () => {
    const again = { try: 2, most: 2, why: "It broke.", same: null };
    const start = { state: "starting", at: new Date(NOW).toISOString(), why: null };
    const on = ticket(1, "approved", { again, start, category: "working" });
    const held = ticket(2, "awaiting_approval", { yes_again: "its text changed" });
    const { groups, ticket: page } = viewOf(stateOf(boardOf([on, held])));
    expect(groups.map(({ cards }) => cards.map((card) => card.number))).toEqual([
      ["#2"],
      ["#1"],
      [],
      [],
    ]);
    expect(page).toMatchObject({
      number: "#2",
      because: "It didn't go on by itself: its text changed.",
    });
  });

  it("says what iStack would do and why, or that it can't say", () => {
    const one = ticket(1, "awaiting_approval");
    const said = (pick: string | null) => {
      const waiting = [waits(one, { recommended: { pick, why: "Because." } })];
      return viewOf(stateOf(boardOf([one], { waiting }))).ticket?.advice;
    };
    expect(said("Say yes.")).toEqual({ pick: "Recommended: Say yes.", why: "Because." });
    expect(said(null)).toEqual({ pick: "No recommendation:", why: "Because." });
    const running = viewOf(stateOf(boardOf([ticket(2, "running")])));
    expect(running.ticket?.advice).toBeNull();
  });
});

describe("the button that stands out", () => {
  const pressed = (one: BoardTicket, press: Press | null, more: Partial<Board> = {}) => {
    const board = boardOf([one], { waiting: [waits(one, { press })], ...more });
    const actions = viewOf(stateOf(board)).ticket?.actions ?? [];
    return actions.map(({ label, main }) => (main ? `[${label}]` : label));
  };
  const stopped = ticket(1, "needs_user", { reason: "it failed", pr: 101 });
  const asked = ticket(1, "awaiting_approval");
  const secret = ticket(1, "awaiting_approval", {
    ...{ pr: 101, yes_again: "its pull request holds what looks like a password" },
    last_try: { outcome: "failed", failures: 1, why: "It broke.", usd: 1 },
  });

  it.each<[string, BoardTicket, Press | null, string[]]>([
    ["the first, with no rule", asked, null, ["[Approve]", "Send back"]],
    ["to send it back", asked, "change", ["Approve", "[Send back]"]],
    ["none", asked, "none", ["Approve", "Send back"]],
    [
      ...(["to look at the pull request of one that needs a new yes", secret, "open_pr"] as const),
      ["[Open pull request]", "Try again", "Send back"],
    ],
    [
      ...(["to change its ticket, which comes first", stopped, "change"] as const),
      ["[Say what to change]", "Try again", "Review again", "Open pull request"],
    ],
    [
      ...(["for another review", stopped, "review_again"] as const),
      ["Try again", "[Review again]", "Open pull request"],
    ],
    [
      ...(["to look at its pull request", stopped, "open_pr"] as const),
      ["Try again", "Review again", "[Open pull request]"],
    ],
    [
      ...(["to resume the reviews", inReview(1, "working"), "resume"] as const),
      ["[Resume reviews]", "Open pull request"],
    ],
    ["what there is, if it can't be tried", inReview(1, "ready"), "try", ["[Open pull request]"]],
  ])("is %s", (_, one, press, buttons) => {
    expect(pressed(one, press)).toEqual(buttons);
  });

  it("is still Undo's alone, right after a yes", () => {
    const start = { state: "undo", at: new Date(NOW + 5_000).toISOString(), why: null };
    expect(pressed(ticket(1, "approved", { start }), "change")).toEqual(["[Undo]"]);
  });
});

describe("the list", () => {
  /** A window on 1, 2 and 3, which the engine now has as `next`, with a new one first. */
  function moved(more: Partial<State>) {
    const all = [1, 2, 3].map((n) => ticket(n, "awaiting_approval"));
    const state = stateOf(boardOf(all));
    takeOrder(state, NOW - MINUTE);
    const waiting = [ticket(9, "awaiting_approval"), ...all.reverse()].map((one) => waits(one));
    state.board = boardOf([...all, ticket(9, "awaiting_approval")], { waiting });
    Object.assign(state, more);
    takeOrder(state, NOW);
    return state;
  }

  it("holds still while the user is at the window, and what is new goes last", () => {
    expect(numbers(moved({ touched: NOW - MINUTE + 1 }))).toEqual([1, 2, 3, 9]);
  });

  it("is put in the engine's order once they have left it alone for a minute", () => {
    expect(numbers(moved({ touched: NOW - MINUTE }))).toEqual([9, 3, 2, 1]);
  });

  it("is put in order at once by what they do to a ticket, and only then", () => {
    const state = moved({ touched: NOW, acted: true });
    expect(numbers(state)).toEqual([9, 3, 2, 1]);
    expect(state.acted).toBe(false);
  });

  it("is put in order while the first check of GitHub still brings tickets in", () => {
    const sync = { at: null, running: true, error: null };
    expect(numbers(moved({ touched: NOW, sync }))).toEqual([9, 3, 2, 1]);
  });

  it("puts a ticket that changes parts last in its new one", () => {
    const all = [ticket(1, "awaiting_approval"), ticket(2, "running"), ticket(3, "running")];
    const state = stateOf(boardOf(all), { touched: NOW });
    takeOrder(state, NOW);
    state.board = boardOf([ticket(1, "running"), ...all.slice(1)]);
    takeOrder(state, NOW);
    expect(numbers(state)).toEqual([2, 3, 1]);
  });
});
