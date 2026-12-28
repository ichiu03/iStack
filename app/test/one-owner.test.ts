// A ticket its own agent goes on with: that every look says, in plain words, that the same agent is
// fixing it, which try it is and why; why it didn't go on by itself; and what the last look found.
import { describe, expect, it } from "vitest";
import {
  type AgainView,
  type BoardTicket,
  LOOKS,
  type StartView,
  type TicketState,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const WHY = "CI failed: 1 failing job (pull request #109).";

/** #9 as a look draws it: what its page says of where it stands, its card, and its buttons. */
function drawn(look: (typeof LOOKS)[number], state: TicketState, more: object, left?: number[]) {
  const ticket = {
    ...{ repo: "octo/demo", number: 9, title: "Nine", state, github: "open", pr: 109, run: null },
    ...{ category: "working", model: "Opus 5.5", start: null },
    ...{ route: { agent: "a", model: "m", effort: "low" }, reason: "docs", waiting: null },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, ...more },
  } as unknown as BoardTicket;
  const reviews = { state: "on" as const, why: null };
  const board = boardOf([ticket], { reviews, ...(left && { left_conversations: left }) });
  const all: State = { ...firstState(), status: null, board };
  const base = lookViews(look).waiting;
  if (!base) throw new Error("no view to draw it in");
  const { ticket: page, groups, notice } = buildView(all, { bar: {}, alfred: {} } as never, NOW);
  const view = { ...base, ticket: page, groups, notice };
  const { by, all: nodes } = drawView(view);
  return {
    because: by(IDS.because).map(words).join(" "),
    everything: nodes[0] ? words(nodes[0]) : "",
    actions: by(IDS.action).map(words).join(" "),
  };
}

const again = (more: Partial<AgainView>): AgainView => ({
  ...{ try: 2, most: 2, why: WHY, same: true, ...more },
});
const run = { attempt: { started_at: "2026-12-22T11:55:30Z", usd: 0.8, model: "m" }, log_tail: [] };
const start = (state: StartView["state"], why: string | null = null): StartView => ({
  ...{ state, at: "2026-12-22T12:00:00Z", why },
});

describe.each(LOOKS)("a ticket its agent goes on with, in %s", (look) => {
  it("says that the same agent is fixing it, which try it is, and why", () => {
    const { because, everything, actions } = drawn(look, "running", { run, again: again({}) });
    expect(because).toBe(`Try 2 of 2. The same agent is fixing its own work. ${WHY}`);
    expect(everything.split("Try 2 of 2").length).toBeGreaterThan(2); // on its card too
    expect(actions).toContain("Stop");
  });

  it("says when its agent couldn't pick up where it left off", () => {
    const { because } = drawn(look, "running", { run, again: again({ same: false }) });
    expect(because).toBe(
      `Try 2 of 2. Its agent is on it again, starting over: it couldn't pick up where it left off. ${WHY}`,
    );
  });

  it("says that it goes on by itself while that waits, what for, and can be stopped", () => {
    const starts = start("retrying", "it starts again at 2:05 PM");
    const { because, everything, actions } = drawn(look, "approved", {
      ...{ start: starts, again: again({ same: null }) },
    });
    expect(because).toBe(
      `Try 2 of 2. It goes on by itself: the same agent fixes its own work. ${WHY} It starts again at 2:05 PM.`,
    );
    expect(everything).toContain("Trying again");
    expect(actions).toContain("Stop");
  });

  it("says which of its small pull requests it waits for, and that it can be stopped", () => {
    const why = "1 of its 3 small parts are in; small pull request #12 is in its checks on GitHub";
    const { because, everything, actions } = drawn(look, "approved", {
      start: start("piece", why),
    });
    expect(because).toContain(`${why}.`);
    expect(everything).toContain("Checking its small parts");
    expect(actions).toContain("Stop");
  });

  it("says that the last look changes nothing", () => {
    const { because } = drawn(look, "running", { run, again: again({ look: true }) });
    expect(because).toContain("takes one last look at what they took for granted");
    expect(because).toContain("It changes nothing, and then the ticket comes to you.");
  });

  it("says why it needs a new yes when it didn't go on by itself", () => {
    const yes_again = "the ticket or its labels changed since you said yes";
    const { because } = drawn(look, "awaiting_approval", { category: "needs_yes", yes_again });
    expect(because).toBe(`It didn't go on by itself: ${yes_again}.`);
  });

  it("says that a private conversation couldn't be deleted, whatever ticket is on show", () => {
    expect(drawn(look, "running", { run }, [3, 4]).everything).toContain(
      "iStack couldn't delete the saved conversation of #3, #4, which is private and no longer needed.",
    );
    expect(drawn(look, "running", { run }).everything).not.toContain("saved conversation");
  });

  it("says what was tried, what the tries took for granted, and what was found", () => {
    const last_look = { tries: ["It ended with an error.", WHY], found: "The page isn't “made”." };
    const reason = "It failed twice, so it came back to you.";
    const { because } = drawn(look, "needs_user", { category: "needs_yes", reason, last_look });
    expect(because).toBe(
      `${reason} Try 1: It ended with an error. Try 2: ${WHY} What they took for granted, in its agent's words: “The page isn't "made".”`,
    );
  });
});

it("never shows a log line about the conversation as the agent's own words", () => {
  const lines = (log_tail: string[]) =>
    drawn("midnight", "running", { run: { ...run, log_tail }, again: again({}) }).everything;
  expect(lines(["goes on with the conversation of attempt 1"])).toContain("Getting started");
  expect(lines(["working on it", "kept its conversation for the ticket's next run"])).toContain(
    "Finishing up",
  );
});
