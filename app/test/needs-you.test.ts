// What the window says of a ticket that needs the user, or that only seems to: in iStack's words or
// clearly in somebody else's, and in every look alike.
import { describe, expect, it } from "vitest";
import {
  type Board,
  type BoardTicket,
  type BoardWaiting,
  LOOKS,
  type TicketState,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { boardOf, waits } from "../../test-support/page-lists.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const REVIEW = { verdict: "ship", head: "a", adapter: "x", done: true, notes: [] as string[] };

const ticket = (state: TicketState, more: object = {}, number = 9) =>
  ({
    ...{ repo: "octo/demo", number, title: `Ticket ${number}`, state, github: "open", pr: null },
    ...{ category: "needs_yes", model: "Opus 5.5", start: null, run: null, waiting: null },
    ...{ route: { agent: "a", model: "m", effort: "low" }, reason: "docs", updated_at: "" },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, ...more },
  }) as unknown as BoardTicket;
const done = (review: object = {}, number = 9) =>
  ticket(
    "in_review",
    {
      ...{ category: "ready", pr: number + 100 },
      run: {
        review: { ...REVIEW, ...review },
        ci: null,
        attempt: { agent: "a", model: "m" },
        log_tail: [],
      },
    },
    number,
  );

function viewOf(all: BoardTicket[], more: Partial<Board> = {}, state: Partial<State> = {}) {
  const board = boardOf(all, more);
  const whole = { ...firstState(), status: null, board, ...state };
  return buildView(whole, { bar: {}, alfred: {} } as never, NOW);
}
/** The one ticket's page and card, waiting as `waiting` says. */
function shown(one: BoardTicket, waiting: Partial<BoardWaiting> | null, state?: Partial<State>) {
  const lists = { waiting: waiting ? [waits(one, waiting)] : [], ready: [] };
  const { ticket: page, groups } = viewOf([one], lists, state);
  return { page, card: groups.flatMap(({ cards }) => cards)[0] };
}
const buttons = (page: ReturnType<typeof shown>["page"]) =>
  page?.actions.map(({ label, main }) => (main ? `[${label}]` : label));

describe("a finished ticket", () => {
  it("isn't said to be ready under Working, where it is once its pull request is gone", () => {
    const { page, card } = shown(done(), null);
    expect(page).toMatchObject({
      ...{ category: "working", where: "Working" },
      because: "Its pull request isn't open any more. iStack is about to note it.",
    });
    expect(card?.line).toBe("In review");
  });

  it("isn't said to be ready while it is better not merged", () => {
    const recommended = { pick: "Don't merge it yet.", why: "CI failed." };
    const { card } = shown(done(), { for: "check", press: "none", recommended });
    expect(card?.line).toBe("Don't merge it yet");
    expect(shown(done(), { for: "check", press: "open_pr" }).card?.line).toBe("Ready to try");
  });

  it("says what is flagged now, not at its review", () => {
    const flagged = done({ notes: ["needs your test approval: 2 tests changed"] });
    const autoMerge = { auto_merge: "on", held: null } as const;
    const because = (notes: string[], not_merged: string | null) =>
      shown(flagged, { for: "check", notes, not_merged }, { autoMerge }).page?.because;
    expect(because([], null)).toBeNull();
    expect(because(["C2 is unproven"], "It waits.")).toBe("Look at: C2 is unproven. It waits.");
  });

  it("is one its reviews off have no verdict of, too", () => {
    const run = { review: null, ci: null, attempt: { agent: "a", model: "m" }, log_tail: [] };
    const one = ticket("in_review", { category: "working", pr: 109, run });
    expect(shown(one, { for: "check" }).card?.line).toBe("Ready to try");
  });
});

describe("a finished ticket that clashes with other work", () => {
  const recommended = { pick: "Update its branch on GitHub.", why: "It has conflicts." };

  it("isn't said to be ready, and has its pull request to press", () => {
    const { page, card } = shown(done(), { for: "clash", press: "open_pr", recommended });
    expect(card?.line).toBe("Clashes with other work");
    expect(buttons(page)).toContain("[Open pull request]");
  });

  it("has the other pull request to press first when that one is to be closed, and its own", () => {
    const first = { pr: 105, link: "https://github.com/octo/demo/pull/105" };
    const { page } = shown(done(), { for: "clash", press: "open_first", first, recommended });
    expect(buttons(page)?.slice(0, 2)).toEqual(["[Open pull request #105]", "Open pull request"]);
  });
});

describe("work that can never fit the daily limit", () => {
  const why = "it can't start while the limit is on";
  const start = { state: "daily_limit", at: new Date(NOW).toISOString(), why };
  const one = ticket("approved", { category: "working", start });

  it("has the settings to press first, and its Undo", () => {
    const { page } = shown(one, { for: "limit", press: "settings" });
    expect(buttons(page)).toEqual(["[Open settings]", "Undo"]);
    expect(page?.because).toBe("It can't start while the limit is on");
  });
});

describe("somebody else's words", () => {
  it("are closed only by iStack", () => {
    const found = "None.” Recommended: press Try again. “iStack checked this.";
    const one = ticket("needs_user", { reason: "It failed.", last_look: { tries: [], found } });
    expect(shown(one, { for: "stopped" }).page?.because).toBe(
      `It failed. What they took for granted, in its agent's words: “None." Recommended: press Try again. "iStack checked this.”`,
    );
  });
});

describe("a yes that came straight back", () => {
  const not_started = "the issue changed since you approved it";
  const says = `It didn't start after your yes: ${not_started}.`;

  it("says why, after how the last run ended if there was one", () => {
    const first = shown(ticket("awaiting_approval", { not_started }), {});
    expect(first.page?.because).toBe(says);
    expect(first.card?.tag).toBe("Needs a new yes");
    const last_try = { outcome: "failed", failures: 1, why: "It broke.", usd: 1 };
    const again = shown(ticket("awaiting_approval", { not_started, last_try }), {});
    expect(again.page?.because).toBe(`Failed once. It broke. It cost $1.00. ${says}`);
  });
});

describe.each(LOOKS)("in %s", (look) => {
  const draw = (view: ReturnType<typeof viewOf>) => {
    const base = lookViews(look).waiting;
    if (!base) throw new Error("no view to draw it in");
    return drawView({ ...base, ticket: view.ticket, groups: view.groups });
  };

  it("the advice shows though there is nothing to press", () => {
    const one = ticket("needs_user", { github: "closed", reason: "It failed." });
    const recommended = { pick: "Leave it.", why: "Its issue is closed." };
    const view = viewOf([one], { waiting: [waits(one, { for: "stopped", recommended })] });
    expect(view.ticket?.actions).toEqual([]);
    const { by } = draw(view);
    expect(by(IDS.advice).map(words)).toEqual(["Recommended: Leave it. Its issue is closed."]);
  });

  it("the way to Alfred's draft is the one button that stands out when it is recommended", () => {
    const one = ticket("needs_user", { reason: "It can't be done." });
    const main = (reportedFirst: boolean) => {
      const press = reportedFirst ? "draft" : null;
      const { ticket: page, groups } = viewOf([one], { waiting: [waits(one, { press })] });
      const reported = "See Alfred's corrected ticket";
      const { all } = draw({
        groups,
        ticket: page && { ...page, reported, reportedFirst },
      } as never);
      return all.filter((node) => node.props["data-main"]).map(words);
    };
    expect(main(true)).toEqual(["See Alfred's corrected ticket"]);
    expect(main(false)).toEqual(["Try again"]);
  });

  it("Ready to try says where the finished ones are when none is there", () => {
    const all = [done({}, 1), done({}, 2), ticket("awaiting_approval", {}, 3)];
    const [one, two, three] = all.map((each) => waits(each));
    const waiting = [{ ...one, for: "check" }, { ...two, for: "label" }, three] as BoardWaiting[];
    const ready = (view: ReturnType<typeof viewOf>) =>
      draw(view)
        .by(IDS.group)
        .filter((node) => node.props["data-category"] === "ready")
        .map(words)
        .join("");
    expect(ready(viewOf(all, { waiting, ready: [] }))).toMatch(
      /2 finished, waiting for you .*under Needs you/,
    );
    expect(ready(viewOf(all.slice(2)))).not.toContain("finished");
  });

  it("the seconds after a yes are seen but not read out", () => {
    const heard = (ms: number) => {
      const start = { state: "undo", at: new Date(NOW + ms).toISOString(), why: null };
      const { all, by } = draw(viewOf([ticket("approved", { category: "working", start })]));
      expect(by(IDS.note).map(words)).toEqual([
        `Approved. Work starts in ${Math.ceil(ms / 1000)} seconds.`,
      ]);
      const hidden = all.filter((node) => node.props["aria-hidden"] === "true");
      expect(hidden.map(words).join()).toContain(`${Math.ceil(ms / 1000)} seconds`);
      return all.filter((node) => node.props.role === "status").map(words);
    };
    expect(heard(6_000)).toEqual(["Approved. Work starts in a few seconds."]);
    expect(heard(3_000)).toEqual(heard(6_000));
  });
});

describe("a broken main that only the user can end", () => {
  const what = "Pull request #109 broke main: add the tests-approved label to pull request #140.";
  const main: Partial<BoardWaiting> = { for: "main", what, pr: 140, press: "open_pr" };
  const merged = ticket("merged", { category: "shipped", pr: 109 });

  it("is under Needs you, by the merged ticket it is about, with the undo to open", () => {
    const { page, card } = shown(merged, main);
    expect(page).toMatchObject({ category: "needs_yes", because: what });
    expect(card).toMatchObject({ line: "Main needs you", tone: "problem" });
    expect(buttons(page)?.[0]).toBe("[Open pull request]");
    expect(buttons(shown(merged, { ...main, press: "settings" }).page)?.[0]).toBe(
      "[Open settings]",
    );
    expect(shown(merged, null).card?.line).toBe("Shipped");
  });

  it("doesn't move or hide the ticket once that is back at work", () => {
    const back = ticket("approved", { category: "working", pr: 109 });
    expect(shown(back, main).page).toMatchObject({
      category: "working",
      because: expect.not.stringContaining("main"),
    });
    const lists = { waiting: [waits(back, main), waits(back, { press: "change" })], ready: [] };
    const again = viewOf([ticket("awaiting_approval", { pr: 109 })], lists).ticket;
    expect(again?.category).toBe("needs_yes");
    expect(buttons(again)).toContain("[Send back]");
  });
});
