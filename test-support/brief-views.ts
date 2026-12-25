// The window with one ticket or one of Alfred's drafts on show, as the engine's answers make it, for a
// test of what a ticket's own words come to in a look.
import { alfredView, type Now } from "../app/src/window/alfred-view.ts";
import { firstState } from "../app/src/window/core-state.ts";
import { buildView } from "../app/src/window/core-view.ts";
import type { View } from "../app/src/window/view.ts";
import type { AlfredDraft, BoardTicket, TicketBrief } from "../engine/src/api.ts";
import { draft } from "./alfred-bridge-fake.ts";
import { boardOf } from "./page-lists.ts";

/** `plain` with a ticket whose brief says `more` too. */
export function withTicket(plain: View, more: Partial<TicketBrief>): View {
  const ticket = {
    ...{ repo: "o/r", number: 7, title: "T", state: "awaiting_approval", category: "needs_yes" },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null, ...more } },
    waiting: { version: "v", why: "w" },
  };
  const board = boardOf([ticket as unknown as BoardTicket]);
  const view = buildView({ ...firstState(), board }, { bar: {}, alfred: {} } as never, 0);
  return { ...plain, ticket: view.ticket };
}

/** `plain` with Alfred's panel open on a draft that says `more` too. */
export function withDraft(plain: View, more: Partial<AlfredDraft>): View {
  const drafts = [draft("T", more)];
  const state = { phase: "drafted", request: "r", messages: [], filed: [], drafts };
  const alfred = alfredView({ text: "", state } as unknown as Now);
  return { ...plain, panel: "alfred", ticket: null, alfred };
}
