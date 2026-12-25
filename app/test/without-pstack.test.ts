// Finished work that went without pstack says so with its agent's reason, in every look and in the report;
// work that was made with it says nothing of the kind.
import { describe, expect, it } from "vitest";
import { type CatchUp, LOOKS, type TicketState } from "../../engine/src/api.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { reportPanelView } from "../src/window/core-report-view.ts";
import { firstState } from "../src/window/core-state.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const without_pstack = "It went without pstack. The agent's reason: “<b>One word</b>.”";

describe.each(LOOKS)("work made without pstack, in %s", (look) => {
  it.each(["in_review", "needs_user", "merged"] as TicketState[])(
    "is said to be when %s",
    (state) => {
      const { text } = drawnTicket(look, NOW, state, { without_pstack });
      expect(text(IDS.withoutPstack)).toEqual([without_pstack]);
    },
  );

  it("isn't when it was made with it", () => {
    expect(drawnTicket(look, NOW, "in_review", {}).text(IDS.withoutPstack)).toEqual([]);
  });
});

it("the report says it on the ticket's entry, and on no other", () => {
  const at = "2026-12-24T09:00:00Z";
  const one = (number: number, more: object) => ({
    ...{ number, title: `Ticket ${number}`, link: "", at, pr: 100, pr_link: "", ...more },
  });
  const none = { waiting: [], merged: [], ready: [], stuck: [], sent_back: [], working: [] };
  const by = { plan: 0, money: 0, unknown: 0 };
  const last = {
    ...{ id: "r", since: at, made_at: at, seen: false, empty: false, summary: "", stale: null },
    ...{ ...none, shipped: [one(1, { without_pstack }), one(2, {})] },
    spent: { usd: 0, by, today_usd: 0, daily_limit_usd: null },
  } as unknown as CatchUp;
  const first = firstState();
  const report = { ...first.report, last, read: true };
  const [group] = reportPanelView({ ...first, report }).report?.groups ?? [];
  expect(group?.entries.map(({ notes }) => notes)).toEqual([[without_pstack], []]);
});
