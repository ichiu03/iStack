// The group of fresh agents on a ticket, in every look: why several looked and one line for each, as
// plain text, in whatever part of the page the ticket is; nothing on a ticket that got one.
import { describe, expect, it } from "vitest";
import { LOOKS, type TicketState } from "../../engine/src/api.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const checkers = {
  title: "3 fresh agents checked it, each by itself, because its ticket says it is high risk.",
  lines: [
    "What the ticket asks: passed.",
    "Trying to break it: found a problem: <b>Lost</b>.",
    "What else it touches: gave no answer, though it was asked twice: it took too long.",
  ],
};

describe.each(LOOKS)("what a group came to, in %s", (look) => {
  it.each(["in_review", "needs_user", "awaiting_approval"] as TicketState[])(
    "shows a line for each on a ticket that is %s",
    (state) => {
      const { text } = drawnTicket(look, NOW, state, { checkers });
      expect(text(IDS.checker)).toEqual(checkers.lines);
      expect(text(IDS.checkers)[0]).toContain(checkers.title);
    },
  );

  it("shows nothing on a ticket that got one", () => {
    expect(drawnTicket(look, NOW, "in_review", {}).text(IDS.checkers)).toEqual([]);
  });
});
