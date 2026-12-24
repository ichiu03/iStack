// A high-risk ticket's plan while autopilot is on, in every look: the page says that nothing waits for the
// user's okay, and never that they gave one; and it has no box or button to okay it.
import { describe, expect, it } from "vitest";
import { LOOKS, type PlanView, type StartView, type TicketState } from "../../engine/src/api.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const WORDS = { changes: ["Settings are locked."], breaks: ["Old files."], proof: ["You see it."] };
const attempt = { started_at: "2026-12-24T11:59:30Z", usd: 0.1, model: "m" };
const going = { run: { attempt, log_tail: [] } };
const start: StartView = { state: "starting", at: "2026-12-24T12:00:06Z", why: null };

describe.each(LOOKS)("a plan on autopilot, in %s", (look) => {
  const says = (state: TicketState, plan: PlanView, more: object) => {
    const { by, text } = drawnTicket(look, NOW, state, { plan, ...more });
    expect(by(IDS.planText)).toHaveLength(0);
    expect(text(IDS.action).join(" ")).not.toMatch(/okay/i);
    return [text(IDS.planSays).join(" "), text(IDS.ticket).join(" ")];
  };

  it("says while it is made that it won't wait", () => {
    const plan: PlanView = { step: "plans", skips: true, words: null, asked: null };
    const [plans, page] = says("running", plan, going);
    expect(plans).toBe(
      "This is high risk. Autopilot is on, so it is built without waiting for your okay to the plan.",
    );
    expect(page).toContain("Autopilot is on, so the work starts right after.");
    expect(page).not.toContain("You see the plan before any work starts");
  });

  it("says while its pull request waits that the user never okayed the plan", () => {
    const unasked = "Built on autopilot: you didn't okay its plan.";
    const { text } = drawnTicket(look, NOW, "in_review", { unasked });
    expect(text(IDS.because).join(" ")).toMatch(
      /\w\. Built on autopilot: you didn't okay its plan\.$/,
    );
  });

  it("says once it is merged that the user okayed neither", () => {
    const unasked = "Merged on autopilot: you okayed neither its plan nor this merge.";
    const { text } = drawnTicket(look, NOW, "merged", { unasked });
    expect(text(IDS.because).join(" ")).toContain(unasked);
  });

  it("says of one built without an okay, and stopped, what a yes does now", () => {
    const plan: PlanView = { step: "waits", skips: true, words: WORDS, asked: null };
    const { text } = drawnTicket(look, NOW, "awaiting_approval", { plan });
    expect(text(IDS.planSays).join(" ")).toBe(
      "This is high risk. Autopilot went on with this plan without your okay. Your yes okays it, and goes on.",
    );
    expect(text(IDS.card).join(" ")).not.toContain("Plan ready");
  });

  it.each<[TicketState, object]>([
    ["approved", { start }],
    ["running", going],
  ])("says of one that is built (%s) that the user's okay wasn't waited for", (state, more) => {
    const plan: PlanView = { step: "okayed", skips: true, words: WORDS, asked: null };
    expect(says(state, plan, more)[0]).toBe(
      "This is high risk. Autopilot went on with this plan without waiting for your okay.",
    );
  });
});
