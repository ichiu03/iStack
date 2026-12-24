// A high-risk ticket's plan in every look: its agent's words under their headings, what iStack says of it,
// one button to okay it and a box to say what to change.
import { describe, expect, it } from "vitest";
import {
  LOOKS,
  MOST_PLAN_CHANGE,
  type PlanView,
  type StartView,
  type TicketState,
} from "../../engine/src/api.ts";
import { words } from "../../test-support/markup.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS, MOST_PLAN_TEXT } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const WORDS = {
  changes: ["The saved settings are locked with a key.", "Old files still open."],
  breaks: ["A file from before can't be read any more."],
  proof: ["You see the old file open."],
};
const plan = (more: Partial<PlanView>): PlanView => ({
  ...{ step: "waits", words: WORDS, asked: null, by: "Molly", ...more },
});

/** #9 with `one` as its plan, as a look draws it. */
function drawn(look: (typeof LOOKS)[number], state: TicketState, one: PlanView, more = {}) {
  const { text, ...rest } = drawnTicket(look, NOW, state, { plan: one, ...more });
  return { ...rest, text, says: text(IDS.planSays).join(" "), card: text(IDS.card).join(" ") };
}
const run = { attempt: { started_at: "2026-12-24T11:59:30Z", usd: 0.1, model: "m" }, log_tail: [] };
const start: StartView = { state: "undo", at: "2026-12-24T12:00:06Z", why: null };
const agent = (working: boolean) => ({ builder: { name: "Molly", working } });

it("takes as long a change as the engine does", () => {
  expect(MOST_PLAN_TEXT).toBeGreaterThan(0);
  expect(MOST_PLAN_TEXT).toBe(MOST_PLAN_CHANGE);
});

describe.each(LOOKS)("a high-risk ticket, in %s", (look) => {
  it("shows its agent's plan as its own words, with one button to okay it and a box for a change", () => {
    const { by, text, says, press, card } = drawn(
      look,
      "awaiting_approval",
      plan({}),
      agent(false),
    );
    expect(words(by(IDS.plan)[0] ?? "")).toContain("Molly's plan, in its own words");
    expect(by(IDS.planPart).map((node) => [node.props["data-id"], words(node)])).toEqual([
      ["changes", `What will change${WORDS.changes.join("")}`],
      ["breaks", `What could break${WORDS.breaks[0]}`],
      ["proof", `How it will be proven${WORDS.proof[0]}`],
    ]);
    expect(says).toBe("This is high risk. Nothing is built until you okay this plan.");
    const okay = by(IDS.action).filter((node) => words(node).startsWith("Okay the plan"));
    expect(okay).toHaveLength(1);
    expect(press(okay[0])).toEqual([{ do: "ticket", action: "approve" }]);
    expect(by(IDS.planText)).toHaveLength(1);
    expect(by(IDS.planChange)[0]?.props.disabled).toBe(true); // nothing typed
    expect(card).toContain("Plan ready");
    expect(text(IDS.ticketAgent)).toEqual(["Planned by Molly"]);
  });

  it("says honestly what its agent left out, and that changes it made aren't used", () => {
    const one = plan({ words: { ...WORDS, breaks: [] }, thrown_away: true, by: undefined });
    const { by, text, says } = drawn(look, "awaiting_approval", one);
    expect(text(IDS.planPart)[1]).toBe("What could breakIts agent didn't say what could break.");
    expect(says).toContain(
      "changed files while it planned, too. iStack doesn't use those changes.",
    );
    expect(words(by(IDS.plan)[0] ?? "")).toContain("Its agent's plan, in its own words");
  });

  it("says when some of it isn't in its parts, and has the whole to open, as its agent wrote it", () => {
    const text = "## What will change\n```\nrm logins\n```";
    const { by, says } = drawn(
      look,
      "awaiting_approval",
      plan({ words: { ...WORDS, whole: text } }),
    );
    expect(says).toContain(
      "Some of it isn't shown here, such as code. Open the whole plan to read it.",
    );
    const [whole] = by(IDS.planWhole);
    expect([whole?.tag, words(whole ?? "")]).toEqual(["details", `The whole plan${text}`]);
    expect(drawn(look, "awaiting_approval", plan({})).by(IDS.planWhole)).toEqual([]);
  });

  it("keeps on show why the last try failed, when the user stopped the next one", () => {
    const last_try = {
      outcome: "failed",
      failures: 1,
      why: "Its tests failed.",
      usd: 1,
      log: "/l",
    };
    const { text } = drawn(look, "awaiting_approval", plan({}), { last_try });
    expect(text(IDS.because)[0]).toBe("Failed once. Its tests failed. It cost $1.00.");
    expect(text(IDS.action).some((one) => one.startsWith("Okay the plan"))).toBe(true);
  });

  it("says before the first yes that a plan comes first, and has no box yet", () => {
    const none = plan({ step: "plans", words: null });
    const { by, says, text } = drawn(look, "awaiting_approval", none);
    expect(says).toBe("This is high risk. Nothing is built before you okay a plan.");
    expect([by(IDS.planPart), by(IDS.planText)]).toEqual([[], []]);
    expect(text(IDS.action)[look === "arcade" ? 1 : 0]).toMatch(/^Approve/);
  });

  it("says why it asks again: the ticket changed, or it is riskier than its label", () => {
    const changed = drawn(
      ...([
        look,
        "awaiting_approval",
        plan({ step: "plans", words: null, changed: true }),
      ] as const),
    );
    expect(changed.says).toContain(
      "The ticket changed since its last plan, so it needs a new one.",
    );
    const raised = "it changes the sign-in, which is high risk though its ticket says low";
    const { says } = drawn(look, "awaiting_approval", plan({ raised }));
    expect(says).toMatch(/^It turned out riskier than its ticket says: it changes the sign-in/);
  });

  it("says that its agent plans, and nothing else, while it does", () => {
    const one = plan({ step: "plans", words: null });
    const { text, card } = drawn(look, "running", one, {
      run,
      category: "working",
      ...agent(true),
    });
    expect(text(IDS.because)[0]).toBe(
      "Its agent is planning it, and changes nothing yet. You see the plan before any work starts.",
    );
    expect(card).toContain("Planning");
    expect(text(IDS.ticketAgent)).toEqual(["Being planned by Molly"]);
  });

  it("shows what the user asked to change, with the plan it is about, until the new one is there", () => {
    const one = plan({ step: "plans", asked: "Keep a copy." });
    const { by, text } = drawn(look, "approved", one, { start, category: "working" });
    expect(text(IDS.planAsked)).toEqual(["You asked: Keep a copy."]);
    expect(words(by(IDS.plan)[0] ?? "")).toContain("Molly's plan, before your change");
    expect(text(IDS.note)).toEqual(["Your change is kept. A new plan starts in 6 seconds."]);
    expect(text(IDS.action)[0]).toContain("Undo");
    expect(by(IDS.planText)).toEqual([]);
  });

  it("says which plan its agent builds from once that is okayed", () => {
    const more = { run, category: "working", ...agent(true) };
    const { says, text } = drawn(look, "running", plan({ step: "okayed" }), more);
    expect(says).toBe("You okayed this plan.");
    expect(text(IDS.ticketAgent)).toEqual(["Being built by Molly"]);
  });
});
