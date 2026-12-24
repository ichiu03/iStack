// The proof the user wants to see: every look shows it on the ticket and on Alfred's drafts, in a part of
// its own, and nothing of it when the ticket doesn't say.
import { describe, expect, it } from "vitest";
import { type AlfredState, type BoardTicket, LOOKS } from "../../engine/src/api.ts";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { alfredView, type Now } from "../src/window/alfred-view.ts";
import { firstState } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS, type View } from "../src/window/view.ts";

const VIDEO = "A video of the list as one is deleted.";

/** The window with a ticket, or a draft, of which the engine says `more`. */
const shown = {
  ticket: (plain: View, more: object): View => {
    const brief = { goal: "G", reasoning: "R", done: [], text: null, ...more };
    const waiting = { version: "v", why: "w" };
    const one = { repo: "o/r", number: 7, title: "T", category: "needs_yes", brief, waiting };
    const board = boardOf([{ ...one, state: "awaiting_approval" } as unknown as BoardTicket]);
    const { ticket } = buildView({ ...firstState(), board }, { bar: {}, alfred: {} } as never, 0);
    return { ...plain, ticket };
  },
  draft: (plain: View, more: object): View => {
    const state = { phase: "drafted", request: "r", messages: [], drafts: [draft("T", more)] };
    const now = { text: "", state: { ...state, filed: [] } as unknown as AlfredState };
    return { ...plain, panel: "alfred", ticket: null, alfred: alfredView(now as Now) };
  },
};

describe.each(LOOKS)("%s", (look) => {
  it.each(["ticket", "draft"] as const)("shows it on a %s that says it, alone", (where) => {
    const { waiting } = lookViews(look);
    if (!waiting) throw new Error("no such view");
    const drawn = (more: object) => {
      const { by } = drawView(shown[where](waiting, more));
      const [whole] = by(where === "ticket" ? IDS.ticket : IDS.draft);
      return { all: words(whole ?? ""), wanted: by(IDS.wanted).map(words) };
    };
    const said = drawn({ proof_wanted: VIDEO });
    expect(said.wanted).toEqual([VIDEO]);
    expect(said.all).toContain("Proof you want");
    const silent = drawn({});
    expect(silent.wanted).toEqual([]);
    expect(silent.all).not.toContain("Proof you want");
  });
});
