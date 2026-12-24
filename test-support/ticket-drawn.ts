// One ticket as a look draws it from the board's answer: its page, its card and its buttons, without a
// browser. `more` is what the test is about; the rest is a ticket on which nothing stands out.

import { firstState, idOf, type State } from "../app/src/window/core-state.ts";
import { buildView } from "../app/src/window/core-view.ts";
import type { BoardTicket, LOOKS, TicketState } from "../engine/src/api.ts";
import { lookViews } from "./look-views.ts";
import { drawView, words } from "./markup.ts";

type Look = (typeof LOOKS)[number];
const PLAIN = {
  ...{ repo: "octo/demo", number: 9, title: "Nine", github: "open", pr: null, run: null },
  ...{ category: "needs_yes", model: "Opus 5.5", start: null, reason: "docs" },
  route: { agent: "a", model: "m", effort: "low" },
  waiting: { version: "v", why: "" },
  brief: { goal: "G", reasoning: "R", done: [], text: null },
};

/** #9 at `now`, with what the window knows besides the board in `knows`. */
export function drawnTicket(
  ...[look, now, state, more, knows = {}]: [Look, number, TicketState, object, Partial<State>?]
) {
  const ticket = { ...PLAIN, state, ...more } as unknown as BoardTicket;
  const { repo } = ticket;
  const all = { ...firstState(), ...knows, status: null, selected: idOf(ticket) };
  all.board = {
    repo,
    tickets: [ticket],
    shipped: 0,
    choices: [],
    reviews: { state: "on", why: null },
    waiting: [],
    ready: ticket.category === "ready" ? ([ticket] as never) : [],
  };
  const { waiting: base } = lookViews(look);
  if (!base) throw new Error("no view to draw it in");
  const shown = buildView(all, { bar: {}, alfred: {} } as never, now);
  const { by, press } = drawView({ ...base, ticket: shown.ticket, groups: shown.groups });
  const text = (id: string) => by(id).map(words);
  return { by, press, text };
}
