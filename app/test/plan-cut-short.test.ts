// A plan whose run was stopped before it ended, in every look: the user reads that it may not be all of it,
// and why, before they okay it.
import { expect, it } from "vitest";
import { LOOKS, type PlanView } from "../../engine/src/api.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const plan: PlanView = {
  ...{ step: "waits", asked: null, cut_short: "It took longer than it may." },
  words: { changes: ["The page explains it."], breaks: [], proof: [] },
};

it.each(LOOKS)("says that it was stopped, and why, in %s", (look) => {
  const { text } = drawnTicket(look, Date.parse("2026-12-24T12:00:00Z"), "awaiting_approval", {
    plan,
  });
  expect(text(IDS.planSays).join(" ")).toContain(
    "Its agent was stopped before it was done, so this may not be all of its plan. It took longer than it may.",
  );
});
