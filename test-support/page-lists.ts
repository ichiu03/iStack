// What of a made-up board waits for the user, as the engine sends it (api.ts, Board): every ticket
// that needs a yes, by number, with no recommendation, unless a test says otherwise.
import type { Board, BoardTicket, BoardWaiting } from "../engine/src/api.ts";

const none = { goal: null, risk: null, at: null, why: null, said: null, reviewer_said: null };

export const waits = (
  { number, title, pr }: Pick<BoardTicket, "number" | "title" | "pr">,
  more: Partial<BoardWaiting> = {},
): BoardWaiting => ({
  ...{ number, title, pr, link: "", pr_link: null, ...none, notes: [], not_merged: null },
  ...{ for: "yes", what: "It needs your yes.", todo: "Say yes.", press: null },
  ...{ recommended: { pick: null, why: "Nobody knows." }, ...more },
});

/** The finished PRs a made-up board says nothing waits on: iStack merges them. */
const passed = ({ number, title, pr }: BoardTicket) => ({
  ...{ number, title, pr, link: "", pr_link: null, risk: "low" },
  ...{ why: "Its checks and its review passed.", next: "iStack merges it next." },
});

export const pageLists = (tickets: BoardTicket[]): Pick<Board, "waiting" | "ready"> => ({
  waiting: tickets.filter(({ category }) => category === "needs_yes").map((one) => waits(one)),
  ready: tickets.filter(({ category }) => category === "ready").map(passed),
});

/** A made-up board of `tickets`, with reviews on. */
export const boardOf = (tickets: BoardTicket[], more: Partial<Board> = {}): Board => ({
  ...{ repo: "octo/demo", tickets, ...pageLists(tickets), shipped: 0, choices: [] },
  ...{ reviews: { state: "on", why: null }, ...more },
});
