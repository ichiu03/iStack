// What "What you missed" says of a question of taste an agent answered itself: in that agent's words, on
// its ticket's one entry, and no more once the user has picked another answer.
import { expect, it } from "vitest";
import type { BoardTicket, CatchUp, TasteView } from "../../engine/src/api.ts";
import { reportPanelView } from "../src/window/core-report-view.ts";
import { firstState, type State } from "../src/window/core-state.ts";

const AT = "2026-12-21T12:00:00Z";
const ASKED: TasteView = {
  ...{ attempt: 1, place: 0, question: "Which color?", options: ["Blue", "Green", "Red"] },
  ...{ current: 0, by: "Molly" },
};

/** The notes on the ticket the user merged, by where the board has its question now; null when it hasn't it. */
function notes(now: Partial<TasteView> | null, then: Partial<TasteView> = {}) {
  const taste = [{ ...ASKED, ...then }];
  const about = { number: 1, title: "Save", link: "", at: AT, pr: 2, pr_link: "", taste };
  const none = { waiting: [], merged: [], ready: [], stuck: [], sent_back: [], working: [] };
  const money = { usd: 0, by: { plan: 0, money: 0, unknown: 0 }, today_usd: 0 };
  const last = {
    ...{ id: "r", since: AT, made_at: AT, seen: false, empty: false, summary: "", stale: null },
    ...{ ...none, shipped: [about], spent: { ...money, daily_limit_usd: null } },
  } as unknown as CatchUp;
  const ticket = { repo: "o/r", number: 1, state: "merged", taste: [{ ...ASKED, ...now }] };
  const board = { tickets: now ? [ticket as BoardTicket] : [], reviews: { state: "on" } };
  const state = { ...firstState(), board } as unknown as State;
  Object.assign(state.report, { last, read: true });
  const entries = reportPanelView(state).report?.groups.flatMap((group) => group.entries) ?? [];
  expect(entries).toHaveLength(1);
  return entries[0]?.notes;
}

it("says an agent's question of taste once, as that agent's words, and that nothing waits", () => {
  const said =
    "A question of taste, in Molly's own words: “Which color?” Its pick: “Blue”. The others: “Green”, “Red”. Nothing waits for you here.";
  expect(notes({})).toEqual([said]);
  expect(notes(null)).toEqual([said]); // its ticket shipped too long ago to be on the board
});

it("doesn't say that nothing waits for one the user was asked", () => {
  expect(notes({}, { asked: true })?.[0]).toMatch(
    /You were asked it: merge the work to keep that pick\.$/,
  );
});

it.each<[string, Partial<TasteView>]>([
  ["is on its way", { picked: 1, went: "queued" }],
  ["is what the work has", { current: 1 }],
])("leaves it out once another answer the user picked %s", (_, now) => {
  expect(notes({})).toHaveLength(1);
  expect(notes(now)).toEqual([]);
});
