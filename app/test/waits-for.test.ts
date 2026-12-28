// What the window says of an approved ticket that waits for other tickets to merge.
import { expect, it } from "vitest";
import type { BoardTicket } from "../../engine/src/api.ts";
import { stand } from "../src/window/core-stand.ts";
import { firstState } from "../src/window/core-state.ts";

it("says what an approved ticket waits for, as a sentence, and offers Undo", () => {
  const why = "waiting for #12; it starts by itself once that has merged";
  const start = { state: "ticket", at: "2026-12-22T12:00:00Z", why };
  const ticket = { state: "approved", start } as unknown as BoardTicket;
  expect(stand(ticket, firstState(), Date.parse("2026-12-22T13:00:00Z"))).toMatchObject({
    tag: "Waiting for a ticket",
    because: "Waiting for #12; it starts by itself once that has merged",
    actions: ["undo"],
  });
});
