// The page of a finished ticket as it is read before the user's yes, in every look, and the line on their
// yes among the results.
import { describe, expect, it } from "vitest";
import {
  type Approvals,
  type BoardTicket,
  type BoardWaiting,
  LOOKS,
  type Results,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { boardOf, waits } from "../../test-support/page-lists.ts";
import { resultsView } from "../src/window/core-panels.ts";
import { firstState } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS, type TicketView, type View } from "../src/window/view.ts";

const NOTE = "it changes files that can't be undone";
const TESTS = [{ path: "e2e/a.spec.ts", why: "the title is new" }];

/** Finished #7 as the window has it, waiting for what `waiting` says. */
function view(waiting: Partial<BoardWaiting> = {}, more: Partial<BoardTicket> = {}): View {
  const own = {
    ...{ number: 7, repo: "octo/demo", pr: 70, title: "Remember the list", state: "in_review" },
    ...{ model: "Opus", category: "needs_yes", github: "open", updated_at: "" },
    ...{ start: null, waiting: null, route: null, reason: null },
    run: { ci: { passed: true, head: "a" }, attempt: {}, review: { verdict: "ship", notes: [] } },
    brief: { reasoning: "R", goal: "G", done: [{ id: "C1", text: "It opens", check: null }] },
  };
  const ticket = Object.assign(own, more) as unknown as BoardTicket;
  const state = firstState();
  state.status = null;
  state.board = boardOf([ticket], { waiting: [waits(ticket, { for: "check", ...waiting })] });
  const { alfred, bar } = lookViews("midnight").waiting as View;
  return buildView(state, { alfred, bar }, 0);
}

const SEE: TicketView["see"] = {
  ...{ lead: "Try it.", stepsBy: null, steps: [], runs: [], checks: [], missing: null },
  ...{ risk: null, trying: null },
};
/** What the window reads of its pull request. */
const READ = { see: SEE, finished: "The list is remembered." };
const drawn = (look: View["look"], shown: View, more: Partial<TicketView> = {}) =>
  drawView({ ...shown, look, ticket: shown.ticket && { ...shown.ticket, ...READ, ...more } });

for (const look of LOOKS) {
  describe(look, () => {
    const placed = (shown: View, ids: string[], more?: Partial<TicketView>) => {
      const { all } = drawn(look, shown, more);
      return ids.map((id) => all.findIndex((node) => node.props["data-testid"] === id));
    };
    const rising = (places: number[]) => {
      expect(Math.min(...places)).toBeGreaterThan(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
    };

    it("reads from why it needs the user, what was built, how to try it, the proof and the risky parts to the buttons", () => {
      const shown = view({ notes: [NOTE], risky: ["It is high risk."] });
      const first = [IDS.because, IDS.finished, IDS.see, IDS.done, IDS.checkers, IDS.risky];
      const checkers = { title: "Two fresh agents checked it.", lines: ["Passed."] };
      const last = [IDS.goal, IDS.reasoning, IDS.advice, IDS.action];
      rising(placed(shown, [...first, ...last], { checkers }));
    });

    it("asks what becomes of a copy right after why it needs the user, before what was built", () => {
      const copies = [{ attempt: 1, path: "/copy", text: "Keep it?", buttons: [] }];
      const order = [IDS.because, IDS.copy, IDS.notDeleted, IDS.finished, IDS.see];
      rising(placed(view({ notes: [NOTE] }), order, { copies, notDeleted: "Not deleted." }));
    });

    it("has the proof the user wanted right after what done means, and where it was on any other ticket", () => {
      const more = {
        wanted: "A video of the list.",
        checkers: { title: "Two fresh agents checked it.", lines: ["Passed."] },
      };
      const parts = [IDS.done, IDS.wanted, IDS.checkers, IDS.risky, IDS.goal];
      const waiting = view({}, { tests: TESTS });
      rising(placed(waiting, parts, more));
      const other = view({}, { state: "awaiting_approval", tests: TESTS });
      rising(placed(other, [IDS.goal, IDS.done, IDS.checkers, IDS.wanted, IDS.test], more));
      for (const shown of [waiting, other])
        expect(drawn(look, shown, more).by(IDS.wanted).map(words)).toEqual([
          "A video of the list.",
        ]);
    });

    it("has all else that is risky in one place, once", () => {
      const shown = view({ notes: [NOTE], risky: ["It is high risk."] }, { tests: TESTS });
      const checks = { intro: "It asks about:", files: [], says: null, link: "" };
      const { by } = drawn(look, shown, { checks });
      const [risky, ...more] = by(IDS.risky);
      expect(more).toEqual([]);
      const text = words(risky ?? "");
      for (const one of ["It is high risk.", "e2e/a.spec.ts", checks.intro])
        expect(text).toContain(one);
      expect(text).not.toContain(NOTE);
      expect(by(IDS.because).map(words)).toEqual([`Look at: ${NOTE}`]);
      expect(by(IDS.test)).toHaveLength(1);
      expect(by(IDS.checks)).toHaveLength(1);
    });

    it("says so when nothing is, and has no such part on any other ticket", () => {
      expect(words(drawn(look, view()).by(IDS.risky)[0] ?? "")).toBe(
        "iStack found nothing risky in it.",
      );
      expect(words(drawn(look, view({ notes: [NOTE] })).by(IDS.risky)[0] ?? "")).toBe(
        "iStack found nothing else risky in it.",
      );
      const others = [
        view({ for: "yes", risky: undefined }, { state: "awaiting_approval" }),
        view({}, { state: "merged", category: "shipped" }),
      ];
      for (const other of others) {
        expect(drawn(look, other, { because: "Why.", tests: undefined }).by(IDS.risky)).toEqual([]);
        expect(drawn(look, other, { because: "Why." }).by(IDS.because)).toHaveLength(1);
      }
    });

    it("has the line on the user's yes in place of the bare minutes, and only once there was one", () => {
      const shown = { ...view(), look, panel: "results" as const };
      const panel = (approvals: string | null) => {
        const figures = [{ id: "shipped" as const, label: "Shipped", value: "3", compared: null }];
        return drawView({ ...shown, results: { ...shown.results, figures, approvals } });
      };
      expect(panel("You looked.").by(IDS.approvals).map(words)).toEqual(["You looked."]);
      expect(panel(null).by(IDS.approvals)).toEqual([]);
    });
  });
}

it("doesn't say twice what the notes say already", () => {
  const review = (risky: string[]) => view({ notes: [NOTE], risky }).ticket?.review;
  expect(review([`I${NOTE.slice(1)}.`, "It is high risk."])).toEqual({
    risks: ["It is high risk."],
  });
});

describe("the line on the user's yes", () => {
  const NUMBERS = { attempts: 4, shipped: 3, merged: 4, undone: 1, usd_per_shipped: 2 };
  const line = (approvals: Partial<Approvals>) => {
    const current = { ...NUMBERS, review_minutes: null } as unknown as Results["current"];
    const all = { approved: 4, looked: 4, minutes: 3.96, wrong: [], ...approvals };
    const read = { current, previous: null, approvals: all } as unknown as Results;
    const state = firstState();
    state.results = { window: "30d", read, error: null };
    const { approvals: said, figures } = resultsView(state);
    expect(figures?.map(({ id }) => id)).toEqual(["shipped", "cost", "undone"]);
    return said;
  };

  it("has both numbers, and which went wrong", () => {
    expect(
      line({
        wrong: [
          { number: 41, how: "undone", by: null },
          { number: 38, how: "fixed", by: 52 },
        ],
      }),
    ).toBe(
      "You looked for 4.0 min on average before your yes. 2 of the 4 changes you approved were later fixed or undone: #41 (undone), #38 (fixed by #52).",
    );
  });

  it("says what it doesn't know: whose time, or what the code's history would tell", () => {
    expect(line({ looked: 3 })).toBe(
      "You looked for 4.0 min on average before your yes, timed for 3 of 4. None of the 4 changes you approved was later fixed or undone.",
    );
    expect(line({ approved: 1, looked: 0, minutes: null, no_history: true })).toBe(
      "How long you look before your yes hasn't been timed yet. The 1 change you approved was not later fixed or undone. iStack couldn't read the code's history, so there may be more.",
    );
  });
});
