// What iStack recommends about each thing that waits (engine/src/conductor/catch-up-picks.ts): plain
// rules, each going by a fact it names, and none where nothing speaks for one answer.
import { describe, expect, it } from "vitest";
import type { BoardTicket, CatchUpWaiting, GithubStatus, RunOutcome } from "../src/api.ts";
import {
  byUrgency,
  checkPick,
  type Finished,
  type Known,
  labelPick,
  resumePick,
  ticketPick,
  todoFor,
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
    [
      "the review of PR #7 was blocked: It waits for you, as not all of it is proven. C1 is",
      /^Look at what isn't proven first\.$/, // never to merge it: it may be one that can't be undone
    ],
    ["the review of PR #7 was blocked: wrong", /^Change what its ticket asks for/],
    ["the review of PR #7 didn't complete: x", /^Ask for another review/],
    ["CI failed: 1 job, after 2 fix rounds, the most", /^Change what its ticket asks for/],
    ["PR #7 holds what looks like a secret: a token", /^Check the pull request/],
    [
      "it waits for itself; correct that on its issue, then try again",
      /^Correct what its issue says it waits for, then try again\.$/,
    ],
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
  const live = (page: object = {}, why: string | null = null, more: object = {}) =>
    ({
      ...{ base: "main", state: "OPEN", label: false, why, recheck: false },
      ...{ risk: { level: "low", raised: null }, one_way: null, ...more },
      page: {
        ...{ done: true, ci: { state: "success" }, verdict: { current: true }, reasons: [] },
        ...page,
      },
    }) as unknown as Readiness;
  const pickOf = (now: Readiness | undefined, more: Partial<Finished> = {}) =>
    checkPick({ now, passed: PASSED, one_way: now?.one_way ?? null, merges: false, ...more });
  const risk = (level: string | null, raised: string | null = null) => ({
    risk: { level, raised },
  });

  it("is to be merged when it all passed and it isn't high risk", () => {
    expect(pickOf(live({}, null, risk("medium")))).toEqual({ pick: "Merge it.", why: PASSED });
    const raised = "it changes AGENTS.md, which is medium risk though its ticket says low";
    expect(pickOf(live({}, null, risk("medium", raised)))).toEqual({
      ...{ pick: "Merge it.", why: `${PASSED} I${raised.slice(1)}.` },
    });
  });

  it.each([
    [risk("high"), "it is high risk", "It is high risk, so see it work first."],
    [risk("high", "it changes ci.yml"), "it changes ci.yml", "It changes ci.yml, so see it work"],
    [risk(null), "its ticket has no risk label iStack knows", "It is of unknown risk, so see it"],
  ])("is to be tried first with a risk that is the user's to take: %j", (more, call, why) => {
    expect(pickOf(live({}, `${call}, so it waits for you`, more))).toEqual({
      ...{ pick: "Try it, then merge it.", why: expect.stringContaining(why) },
    });
  });

  it("is never to be merged when that can't be undone, whatever else speaks for it", () => {
    const one_way = "its pull request says so";
    const call = `it can't be undone (${one_way}), so it waits for you`;
    expect(pickOf(live({}, call, { one_way }))).toEqual({
      ...{ pick: null, why: expect.stringContaining(`it can't be undone (${one_way})`) },
    });
    expect(pickOf(undefined, { one_way }).why).toContain(`It can't be undone (${one_way}).`);
    expect(labelPick(one_way)).toEqual({ pick: null, why: expect.stringContaining(one_way) });
  });

  it.each([
    "it changes more files than GitHub lists, so it waits for you",
    "its review is from before iStack kept which branch a review was for, so it waits for you",
  ])("has no recommendation when it waits for something no rule weighs: %s", (why) => {
    expect(pickOf(live({}, why))).toEqual({ pick: null, why: `I${why.slice(1)}.` });
  });

  it.each([
    ["CI failed", live({ ci: { state: "failure" } }), "CI failed."],
    ["it is a draft", live({}, "it is a draft"), "It is a draft."],
    ["it isn't done", live({ done: false, reasons: ["no ticket"] }), "No ticket."],
  ])("isn't to be merged when %s", (_, now, why) => {
    expect(pickOf(now)).toEqual({ pick: "Don't merge it yet.", why });
  });

  it("has no recommendation when GitHub couldn't be read, or nobody reviewed it", () => {
    expect(pickOf(undefined)).toEqual({
      ...{ pick: null, why: expect.stringContaining("GitHub couldn't be read") },
    });
    expect(pickOf(live({ verdict: null }))).toEqual({
      ...{ pick: null, why: expect.stringContaining("Nobody has reviewed it") },
    });
  });
});

describe("a ticket that is no longer open work on GitHub", () => {
  const gone = (what: "yes" | "stopped", github: GithubStatus) => ({
    ...ticketPick(what, ticket({ github }), known({ withdrawn: "its ticket was closed" }), null),
    todo: todoFor(what, github),
  });

  it("is put away by itself only while it waits for a yes", () => {
    expect(gone("yes", "closed").why).toMatch(/iStack puts it away at its next look/);
    const stopped = gone("stopped", "closed");
    expect(stopped.pick).toBe("Leave it.");
    expect(stopped.why).not.toMatch(/puts it away/);
    expect(stopped.why).toMatch(
      /stays in this list\. To go on with it, reopen its issue on GitHub/,
    );
  });

  it("says what the user can do, which isn't to try it again as it is", () => {
    expect(gone("stopped", "closed").todo).toMatch(/^Leave it, or reopen its issue on GitHub/);
    expect(gone("stopped", "unlabelled").todo).toMatch(/put its status:triage label back/);
    expect(gone("stopped", "gone")).toMatchObject({
      ...{ todo: "Leave it.", why: expect.stringMatching(/stays in this list\.$/) },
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
