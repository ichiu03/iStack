// What iStack recommends about each thing that waits (engine/src/conductor/catch-up-picks.ts): plain
// rules, each going by a fact it names, and none where nothing speaks for one answer.
import { describe, expect, it } from "vitest";
import {
  type BoardTicket,
  type CatchUpWaiting,
  type GithubStatus,
  type LastTry,
  RUN_OUTCOMES,
  type RunOutcome,
} from "../src/api.ts";
import {
  byUrgency,
  checkPick,
  type Finished,
  type Known,
  labelPick,
  pressFor,
  resumePick,
  ticketPick,
  todoFor,
  waitsBehind,
} from "../src/conductor/catch-up-picks.ts";
import { causeOf } from "../src/conductor/last-try.ts";
import type { Readiness } from "../src/conductor/merges.ts";

const known = (more: Partial<Known> = {}): Known => ({
  ...{ risk: "low", withdrawn: null, agentOff: null, reason: "", cause: null, said: false },
  ...{ mostFailures: 2, one_way: null, ...more },
});
const BRIEF = { goal: "Dates show.", text: "x", done: [{ id: "C1", text: "They show" }] };
const ticket = (more: object = {}) => ({ brief: BRIEF, ...more }) as unknown as BoardTicket;
/** A ticket whose last run ended so, and what is known of it, as the report reads both. */
function tried(outcome: RunOutcome, reason: string, last: object = {}) {
  const cause = causeOf({ outcome, reason });
  const waits = ticket({ last_try: { outcome, failures: 1, ...last } });
  return (more: Partial<Known> = {}) => ticketPick("yes", waits, known({ cause, ...more }), null);
}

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
  const SMALLER = "Send it back, and ask for a smaller piece.";
  const CUT = "It was cut short: nothing was wrong with the work itself.";
  const FAILED = "It has failed once, and a ticket gets 2 tries.";
  const SAVED = " What it had done is saved, so another try can go on from it.";
  const LIMIT = "cut short by a usage limit: Claude AI usage limit reached";

  it.each([
    ["failed", "claude exited with 1", "Try again.", FAILED],
    ["failed", "words of a later engine", "Try again.", FAILED],
    ["killed", "past its time budget (45 min)", SMALLER, /nothing to go on from/],
    ["killed", "past its dollar budget, by Claude Code's count", SMALLER, /ran into its limit/],
    ["killed", "claude crashed (SIGSEGV)", "Try again.", CUT],
    ["orphaned", "the engine stopped or restarted mid-run", "Try again.", CUT],
    ["unstarted", "couldn't start: no clone", "Try again.", CUT],
    ["outside", "couldn't open its PR: no route to host", "Try again.", CUT],
    ["outside", "cut short by an API outage: Overloaded", "Try again.", CUT],
    ["outside", LIMIT, /^Try again once your Claude plan's limit has reset\.$/, /cut short again/],
    ["outside", "cut short by a refused login: 401", /^Sign in to Claude Code, then/, /cut short/],
    [
      ...(["outside", "cut short on GitHub by a refused login: 401"] as const),
      ...[/^Renew Claude's login on GitHub, then try again\.$/, /cut short/],
    ],
    ["stopped", "you stopped it", null, /You stopped it yourself/],
    ["ticket_problem", "No such page.", /^Answer it on the ticket, then/, /can't do it as it is/],
  ] as const)("after one that %s goes by what ended it: %s", (outcome, reason, pick, why) => {
    // An `outside` or cut-short run isn't a failed try, so there is no count to tell.
    const failures = outcome === "failed" || outcome === "killed" ? 1 : 0;
    const found = tried(outcome, reason, { failures })();
    if (pick === null) expect(found.pick).toBeNull();
    else expect(found.pick).toMatch(pick);
    expect(found.why).toMatch(why);
  });

  it.each(RUN_OUTCOMES)(
    "after any run, %s too, never says less than a whole sentence",
    (outcome) => {
      for (const reason of ["", "words of a later engine", "past its time budget"]) {
        for (const last of [{ failures: 0 }, { failures: 0, saved: true }, { failures: 3 }]) {
          const { pick, why } = tried(outcome, reason, last)();
          expect([pick, why].filter(Boolean).join(" ")).toMatch(/^[A-Z].*\.$/);
          expect(why).not.toMatch(/ ,|undefined|null|failed\s*[,.] and| {2}/);
        }
      }
    },
  );

  it("goes on from what the last one had done, when that is saved", () => {
    const saved = { failures: 0, saved: true };
    const killed = (reason: string) => tried("killed", reason, saved)();
    expect(killed("past its time budget")).toEqual({
      ...{ pick: "Try again.", why: `It ran into its limit.${SAVED}` },
    });
    expect(killed("claude crashed (SIGSEGV)").why).toBe(`${CUT}${SAVED}`);
    expect(tried("outside", LIMIT, saved)().why).toContain(SAVED);
    expect(tried("failed", "claude exited with 1", { saved: true })().why).toBe(
      `${FAILED}${SAVED}`,
    );
  });

  it("isn't asked for as it is when the agent stopped by itself and said why", () => {
    const silent = tried("failed", "it ended without asking for a PR");
    expect(silent({ said: true })).toEqual({
      ...{ pick: "Send it back, and say what to change.", why: expect.stringMatching(/said why/) },
    });
    expect(silent()).toEqual({ pick: "Try again.", why: FAILED });
  });

  it("is for one whose agent said what was wrong only once its ticket has changed", () => {
    expect(tried("ticket_problem", "No such page.", { changed: true })()).toEqual({
      ...{ pick: "Try again.", why: expect.stringMatching(/^Its ticket has changed since/) },
    });
  });
});

describe("one that stopped", () => {
  it.each([
    ["2 failed attempts, the last at high effort", /^Change what its ticket asks for/],
    ["type docs → no agent available", /^Switch an agent on/],
    ["type docs, size L: too big: split it", /^Try again\.$/], // as an older iStack stored it
    ["no size: too big: split it", /^Try again\.$/],
    [
      "the review of PR #7 was blocked: It waits for you, as not all of it is proven. C1 is",
      /^Look at what isn't proven first\.$/, // never to merge it: it may be one that can't be undone
    ],
    ["the review of PR #7 was blocked: wrong", /^Change what its ticket asks for/],
    ["the review of PR #7 didn't complete: x", /^Ask for another review/],
    [
      "the check of PR #7 doesn't fit in a day: it was",
      /^Raise today's limit or switch the limit off in the settings, /,
    ],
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
    ["something new", /no rule for why/],
  ])("has no recommendation when that says nothing of what helps: %s", (reason, why) => {
    expect(ticketPick("stopped", ticket(), known({ reason }), null)).toEqual({
      ...{ pick: null, why: expect.stringMatching(why) },
    });
  });

  it("is to be filed again when somebody else wrote its issue, as no try can work", () => {
    const reason = "its issue was filed by somebody, not you, so no run starts from it";
    const recommended = ticketPick("stopped", ticket(), known({ reason }), null);
    expect(recommended.pick).toBe("File it again yourself.");
    expect(pressFor({ recommended } as CatchUpWaiting)).toBe("none");
  });

  it("is Alfred's corrected ticket once he has one, which its page has a button for", () => {
    const last_try = { outcome: "ticket_problem", changed: false } as unknown as LastTry;
    const by = known({ cause: "problem", corrected: true });
    const recommended = ticketPick("stopped", ticket({ last_try }), by, null);
    expect(recommended.pick).toMatch(/^Read Alfred's corrected ticket/);
    expect(pressFor({ recommended } as CatchUpWaiting)).toBe("draft");
  });

  it("because the user sent it back is theirs to say", () => {
    expect(ticketPick("sent_back", ticket(), known(), null).pick).toBeNull();
  });
});

describe("a finished pull request", () => {
  const PASSED = "Its checks and its review passed.";
  const live = (page: object = {}, why: string | null = null, more: object = {}) =>
    ({
      ...{ base: "main", state: "OPEN", label: false, why, alone: why, recheck: false },
      ...{ risk: { level: "low", raised: null }, one_way: null, ...more },
      page: {
        ...{ done: true, ci: { state: "success" }, verdict: { current: true }, reasons: [] },
        ...page,
      },
    }) as unknown as Readiness;
  const pickOf = (now: Readiness | undefined, more: Partial<Finished> = {}) =>
    checkPick({
      now,
      passed: PASSED,
      one_way: now?.one_way ?? null,
      merges: false,
      first: false,
      ...more,
    });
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

  it("waits for one opened first, which is named as the one to merge only when it is", () => {
    const what = "PR #105 (ticket #5) was opened first and changes a.md too";
    const behind = live({}, `${what}, so it waits for that one to merge`);
    const waits = (then: string) => ({ pick: "Don't merge it yet.", why: `${what}. ${then}` });
    expect(pickOf(behind)).toEqual(waits("#105 goes first, once it is ready."));
    expect(pickOf(behind, { first: true })).toEqual(waits("Merge that one first."));
    expect([waitsBehind(behind.why), waitsBehind("it is a draft"), waitsBehind(null)]).toEqual([
      ...[5, null, null],
    ]);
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

  it("is put away by itself, whether it waits for a yes or stopped", () => {
    for (const what of ["yes", "stopped"] as const) {
      const { pick, why } = gone(what, "closed");
      expect(pick).toBe("Leave it.");
      expect(why).toBe("Its ticket was closed. iStack puts it away at its next look at GitHub.");
    }
  });

  it("says what the user can do, which isn't to try it again as it is", () => {
    expect(gone("stopped", "closed").todo).toMatch(/^Leave it, or reopen its issue on GitHub/);
    expect(gone("stopped", "unlabelled").todo).toMatch(/put its status:triage label back/);
    expect(gone("stopped", "gone").todo).toBe("Leave it.");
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
