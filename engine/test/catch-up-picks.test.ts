// What iStack recommends about each thing that waits (engine/src/conductor/catch-up-picks.ts): plain
// rules, each going by a fact it names, and none where nothing speaks for one answer.
import { describe, expect, it } from "vitest";
import type { BoardTicket, CatchUpWaiting, RunOutcome } from "../src/api.ts";
import {
  byUrgency,
  checkPick,
  type Known,
  resumePick,
  ticketPick,
} from "../src/conductor/catch-up-picks.ts";
import type { Readiness } from "../src/conductor/merges.ts";

const known = (more: Partial<Known> = {}): Known => ({
  ...{ risk: "low", withdrawn: null, agentOff: null, reason: "", ended: "", said: false },
  ...{ mostFailures: 2, ...more },
});
const BRIEF = { goal: "Dates show.", text: "x", done: [{ id: "C1", text: "They show" }] };
const ticket = (more: object = {}) => ({ brief: BRIEF, ...more }) as unknown as BoardTicket;
const tried = (outcome: RunOutcome, failures = 1) => ticket({ last_try: { outcome, failures } });

describe("a first yes", () => {
  const start = (more: Partial<Known> = {}, brief: object = {}) =>
    ticketPick("yes", ticket({ brief: { ...BRIEF, ...brief } }), known(more), null);

  it("is recommended for a ticket that says what done means, and isn't high risk", () => {
    expect(start()).toEqual({
      pick: "Say yes.",
      why: "It says what done means, with 1 check, and it is low risk.",
    });
  });

  it("isn't for one that names no way to tell", () => {
    expect(start({}, { done: [] }).pick).toMatch(/^Send it back/);
  });

  it.each([
    ["high risk", { risk: "high" }, {}, /high risk/],
    ["no risk label", { risk: null }, {}, /no risk label/],
    ["no text of it", {}, { goal: "", text: null, done: [] }, /doesn't have the ticket's text/],
  ])("has no recommendation with %s, and says so", (_, more, brief, why) => {
    expect(start(more, brief)).toEqual({ pick: null, why: expect.stringMatching(why) });
  });

  it("goes to another model while its own can't work, and is left while its issue is closed", () => {
    expect(start({ agentOff: "Claude Code is off" })).toEqual({
      ...{ pick: "Give it another model, then say yes.", why: "Claude Code is off." },
    });
    expect(start({ withdrawn: "its issue is closed" }).pick).toBe("Leave it.");
  });

  it("to a fix goes by what its review asked for", () => {
    const fix = "The review asked for 1 fix.";
    expect(ticketPick("yes", ticket(), known(), fix)).toEqual({
      ...{ pick: "Say yes to the fix.", why: fix },
    });
  });
});

describe("another try", () => {
  it.each([
    ["failed", {}, "Try again.", "It has failed once, and a ticket gets 2 tries."],
    ["killed", {}, "Send it back, and ask for a smaller piece.", /same one/],
    ["orphaned", {}, "Try again.", /cut short/],
    ["unstarted", {}, "Try again.", /cut short/],
    ["stopped", {}, null, /You stopped it yourself/],
    [
      "failed",
      { ended: "it ended without asking for a PR", said: true },
      "Send it back, and say what to change.",
      /said why/,
    ],
  ] as const)("after one that %s goes by how that ended: %j", (outcome, more, pick, why) => {
    const found = ticketPick("yes", tried(outcome), known(more), null);
    expect(found).toEqual({
      pick,
      why: typeof why === "string" ? why : expect.stringMatching(why),
    });
  });
});

describe("one that stopped", () => {
  it.each([
    ["2 failed attempts, the last at high effort", /^Change what its ticket asks for/],
    ["type docs, size L: too big: split it", /^Split it/],
    ["type docs, no size: too big: split it", /^Give it a size label/],
    ["type docs → no agent available", /^Switch an agent on/],
    ["the review of PR #7 was blocked: wrong", /^Change what its ticket asks for/],
    ["the review of PR #7 didn't complete: x", /^Ask for another review/],
    ["CI failed: 1 job, after 2 fix rounds, the most", /^Change what its ticket asks for/],
    ["PR #7 holds what looks like a secret: a token", /^Check the pull request/],
  ])("goes by the reason the engine wrote: %s", (reason, pick) => {
    expect(ticketPick("stopped", ticket(), known({ reason }), null).pick).toMatch(pick);
  });

  it.each([
    ["PR #7 was closed without merging", /closed by hand/],
    ["its issue was filed by somebody", /Somebody else wrote it/],
    ["something new", /no rule for why/],
  ])("has no recommendation when that says nothing of what helps: %s", (reason, why) => {
    expect(ticketPick("stopped", ticket(), known({ reason }), null)).toEqual({
      ...{ pick: null, why: expect.stringMatching(why) },
    });
  });

  it("because the user sent it back is theirs to say", () => {
    expect(ticketPick("sent_back", ticket(), known(), null).pick).toBeNull();
  });
});

describe("a finished pull request", () => {
  const PASSED = "Its checks and its review passed.";
  const live = (page: object = {}, why: string | null = null) =>
    ({
      ...{ base: "main", state: "OPEN", label: false, why },
      page: {
        ...{ done: true, ci: { state: "success" }, verdict: { current: true }, reasons: [] },
        ...{ criteria: [{ status: "proven" }], ...page },
      },
    }) as unknown as Readiness;

  it("is to be merged when it all passed and it isn't high risk", () => {
    expect(checkPick(live(), PASSED, "medium")).toEqual({ pick: "Merge it.", why: PASSED });
    const waits = live({}, "this is a high-risk ticket, so it waits for you");
    expect(checkPick(waits, PASSED, "high")).toEqual({
      ...{ pick: "Try it, then merge it.", why: expect.stringContaining("It is high risk") },
    });
  });

  it.each([
    ["CI failed", live({ ci: { state: "failure" } }), "CI failed."],
    ["it is a draft", live({}, "it is a draft"), "It is a draft."],
    ["it isn't done", live({ done: false, reasons: ["no ticket"] }), "No ticket."],
  ])("isn't to be merged when %s", (_, now, why) => {
    expect(checkPick(now, PASSED, "low")).toEqual({ pick: "Don't merge it yet.", why });
  });

  it("is to be looked at first where something isn't proven", () => {
    const now = live({ criteria: [{ status: "unproven" }] });
    expect(checkPick(now, PASSED, "low").pick).toBe("Look at what isn't proven, then merge it.");
  });

  it("has no recommendation when GitHub couldn't be read, or nobody reviewed it", () => {
    expect(checkPick(undefined, PASSED, "low")).toEqual({
      ...{ pick: null, why: expect.stringContaining("GitHub couldn't be read") },
    });
    expect(checkPick(live({ verdict: null }), PASSED, "low")).toEqual({
      ...{ pick: null, why: expect.stringContaining("Nobody has reviewed it") },
    });
  });
});

it("paused reviews are resumed, after what paused them is put right", () => {
  expect(resumePick("Claude Code isn't signed in on this Mac").pick).toMatch(/^Sign in/);
  expect(resumePick("your Claude plan's limit is reached for now").pick).toMatch(/limit has reset/);
  expect(resumePick("the reviewer ended with an error").pick).toBe("Resume them.");
});

it("the most urgent is first: what holds up the rest, finished, stopped, then to start", () => {
  const of = (number: number, more: object) =>
    ({ number, risk: "low", at: null, pr: null, ...more }) as unknown as CatchUpWaiting;
  const all = [
    of(1, { for: "sent_back" }),
    of(2, { for: "yes" }),
    of(3, { for: "yes", again: true }),
    of(4, { for: "stopped", at: "2026-12-22" }),
    of(5, { for: "stopped", at: "2026-12-21" }),
    of(6, { for: "check" }),
    of(7, { for: "label", risk: "high" }),
    of(8, { for: "resume" }),
    of(9, { for: "yes", risk: "medium" }),
  ];
  expect(byUrgency(all).map(({ number }) => number)).toEqual([8, 7, 6, 5, 4, 3, 9, 2, 1]);
});
