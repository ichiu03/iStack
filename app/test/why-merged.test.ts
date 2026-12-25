// What the window says of a pull request that iStack merged by itself: on its ticket, in every look, and
// in the report. One the user merged says nothing of the kind.
import { describe, expect, it } from "vitest";
import { type Board, type BoardTicket, type CatchUp, LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { reportPanelView } from "../src/window/core-report-view.ts";
import { firstState } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const WHY = "iStack merged it by itself. It was medium risk, which needs no yes from you.";
const NOW = Date.parse("2026-12-24T12:00:00Z");

const viewOf = (more: object, reviews = "on") => {
  const ticket = {
    ...{ repo: "octo/demo", number: 9, title: "Ticket 9", state: "merged", github: "open" },
    ...{ category: "shipped", model: "Opus 5.6", start: null, run: null, waiting: null, pr: 109 },
    ...{ route: { agent: "a", model: "m", effort: "low" }, reason: "docs", updated_at: "" },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, ...more },
  } as unknown as BoardTicket;
  const board = {
    ...boardOf([ticket]),
    reviews: { state: reviews, why: null },
  } as unknown as Board;
  const state = { ...firstState(), status: null, board };
  return buildView(state, { bar: {}, alfred: {} } as never, NOW);
};

describe("a ticket whose pull request is merged", () => {
  it.each(LOOKS)(
    "says that iStack did it, how risky it was and why that was enough: %s",
    (look) => {
      const view = viewOf({ why_merged: WHY });
      expect(view.ticket).toMatchObject({ because: WHY, calm: true });
      const base = lookViews(look).waiting;
      if (!base) throw new Error("no view to draw it in");
      expect(
        drawView({ ...base, ticket: view.ticket })
          .by(IDS.because)
          .map(words),
      ).toEqual([WHY]);
      const unasked = "Merged on autopilot: you didn't okay this merge.";
      const night = viewOf({ why_merged: WHY, unasked });
      expect(night.ticket?.because).toBe(`${WHY} ${unasked}`);
      expect(viewOf({}).ticket?.because).toBeNull(); // the user merged that one
    },
  );
});

it.each([
  ["waits for that", null],
  ["is being checked", { verdict: null, head: "a", adapter: "fresh-agent", done: null, notes: [] }],
])("a ticket whose change got riskier says that it is checked again for it: it %s", (_, review) => {
  const merge_wait = "it is medium risk now, so iStack checks it again as that";
  const attempt = { attempt: 1, agent: "a", model: "m", outcome: "pr", started_at: "" };
  const run = { attempt, log_tail: [], review, review_wait: null, merge_wait, ci: null };
  const because = (reviews: string) =>
    viewOf({ state: "in_review", category: "working", run }, reviews).ticket?.because;
  expect(because("on")).toBe(`Not merged: ${merge_wait}.`);
  // Nothing is checked again without them.
  if (review) return;
  expect(because("off")).toMatch(/Automatic reviews are off\.$/);
  expect(because("paused")).toMatch(/Automatic reviews are paused\.$/);
});

it("the report says it too, by the risk the change really had", () => {
  const link = "https://github.com/octo/demo/pull/109";
  const about = { number: 9, title: "Ticket 9", link, pr: 109, pr_link: link };
  const review = { verdict: "ship", summary: "Fine.", findings: [] };
  const at = "2026-12-24T09:00:00Z";
  const merged = [{ ...about, at, risk: "medium", why_merged: WHY, done: [], review, notes: [] }];
  const none = { shipped: [], ready: [], stuck: [], sent_back: [], waiting: [], working: [] };
  const last = {
    ...{ id: "1", reason: "requested", since: at, made_at: at, seen: false, empty: false },
    ...{ summary: "1 merged by iStack.", stale: null, ...none, merged },
    auto_merge: { auto_merge: "on", held: null },
    spent: { usd: 1, by: { plan: 1, money: 0, unknown: 0 }, today_usd: 1, daily_limit_usd: null },
  } as unknown as CatchUp;
  const state = firstState();
  Object.assign(state.report, { last, read: true });
  const [group] = reportPanelView(state).report?.groups ?? [];
  expect(group?.entries).toMatchObject([
    { number: "#9", tag: expect.stringMatching(/, medium risk$/), why: WHY },
  ]);
});
