// A small part of the work that got no answer by itself is said on its ticket, in every look.
import { describe, expect, it } from "vitest";
import { LOOKS, type TicketState } from "../../engine/src/api.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const unchecked_part = "Its small part “<b>One</b>” couldn't be checked by itself. Why: “None.”";

const NOW = Date.parse("2026-12-24T12:00:00Z");

describe.each(LOOKS)("a part that got no answer, in %s", (look) => {
  it.each(["in_review", "needs_user", "running"] as TicketState[])("is told when %s", (state) => {
    const { text } = drawnTicket(look, NOW, state, { unchecked_part });
    expect(text(IDS.uncheckedPart)).toEqual([unchecked_part]);
  });

  it("isn't where there is none", () => {
    expect(drawnTicket(look, NOW, "in_review", {}).text(IDS.uncheckedPart)).toEqual([]);
  });
});
