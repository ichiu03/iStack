// The existing tests a ticket or a draft changes, which the user's yes okays: every look shows them, with
// why each changes, on the ticket and on Alfred's drafts, or says that they can't be read.
import { describe, expect, it } from "vitest";
import {
  type AlfredState,
  type Board,
  type BoardTicket,
  LOOKS,
  type NamedTest,
} from "../../engine/src/api.ts";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { alfredView, type Now } from "../src/window/alfred-view.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS, type View } from "../src/window/view.ts";

const TESTS: NamedTest[] = [
  { path: "engine/test/a.test.ts", why: "it counts now" },
  { path: "e2e/b.spec.ts", why: "the button moved" },
];
const LINES = ["engine/test/a.test.ts: it counts now", "e2e/b.spec.ts: the button moved"];

type Tests = { tests?: NamedTest[] | null };

/** The ticket on show, and Alfred's panel with one draft, as the engine's answers make them. */
const shown = {
  ticket: (plain: View, more: Tests): View => {
    const brief = { goal: "G", reasoning: "R", done: [], text: null };
    const ticket = {
      ...{ repo: "o/r", number: 7, title: "T", state: "awaiting_approval", category: "needs_yes" },
      ...{ brief, route: null, model: null, reason: null, waiting: { version: "v", why: "w" } },
      ...{ start: null, run: null, pr: null, updated_at: "2026-12-24T00:00:00Z", ...more },
    } as unknown as BoardTicket;
    const board = { repo: "o/r", tickets: [ticket], shipped: 0, choices: [] } as unknown as Board;
    const state: State = { ...firstState(), status: null, board };
    const { ticket: view } = buildView(state, { bar: {}, alfred: {} } as never, 0);
    return { ...plain, ticket: view };
  },
  draft: (plain: View, more: Tests): View => {
    const state = {
      phase: "drafted",
      request: "r",
      messages: [],
      filed: [],
      drafts: [draft("T", more)],
    };
    const now = { text: "", state: state as unknown as AlfredState } as Now;
    return { ...plain, panel: "alfred", ticket: null, alfred: alfredView(now) };
  },
};

describe.each(LOOKS)("%s", (look) => {
  describe.each(["ticket", "draft"] as const)("a %s", (where) => {
    const drawn = (more: Tests) => {
      const { waiting } = lookViews(look);
      if (!waiting) throw new Error("no such view");
      const { by } = drawView(shown[where](waiting, more));
      const [whole] = by(where === "ticket" ? IDS.ticket : IDS.draft);
      return {
        all: words(whole ?? ""),
        tests: by(IDS.test).map(words),
        warning: by(IDS.testsWarning).map(words),
      };
    };

    it("lists each test it changes, with why", () => {
      const { all, tests, warning } = drawn({ tests: TESTS });
      expect(tests).toEqual(LINES);
      expect(all).toContain("Tests it changes");
      for (const line of LINES) expect(all).toContain(line);
      expect(warning).toEqual([]);
    });

    it("warns that a yes okays none when they can't be read", () => {
      const { all, tests, warning } = drawn({ tests: null });
      expect(tests).toEqual([]);
      expect(warning).toEqual([
        expect.stringMatching(/^iStack can't read which .* your yes okays none of them\./),
      ]);
      expect(all).toContain(warning[0]);
    });

    it("says nothing of tests when it names none", () => {
      const { all, tests, warning } = drawn({});
      expect([tests, warning]).toEqual([[], []]);
      expect(all).not.toContain("Tests it changes");
    });
  });
});
