// Autopilot and a high-risk ticket's plan (engine/src/conductor/plan.ts): while it covers the ticket, the
// plan is made as ever and then built by the same agent without the user's okay, which the user was told
// first and the page says after; and never once autopilot is off. The clock is the test's; claude is a pretend one.
import { afterEach, describe, expect, it } from "vitest";
import { type OwnedWorld, ownedWorld } from "../../test-support/autopilot-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { PLAN_FILE } from "../../test-support/plan-file.ts";
import { autopilotView, turnOff } from "../src/conductor/autopilot.ts";

describe("a high-risk ticket's plan on autopilot", { timeout: 60_000 }, () => {
  let w: OwnedWorld;
  afterEach(() => w.close());

  /** #7, approved, with autopilot on for it; what the user was told first. */
  async function covered(risk: "low" | "high", ...acts: Act[]) {
    w = await ownedWorld(risk, ...acts);
    return w.told;
  }
  const outcomes = () => w.attempts().map(({ outcome }) => outcome);
  const plan = async () => (await w.shown()).plan;
  const off = () => w.read((store) => turnOff(store, FAKE_REPO, "user", w.clock.now));
  const on = () =>
    w.read((store) =>
      autopilotView(store, FAKE_REPO, { auto_merge: "off", held: null }, () => null),
    ).on;

  it("doesn't wait for the okay: the same agent builds it, told that nobody read it", async () => {
    const told = await covered("high", "plans", "pr");
    expect(told).toContain("#7 is built without waiting for your okay to the plan");
    expect(told).toContain("#7 (high risk) waits for you to merge");
    expect(await plan()).toMatchObject({ step: "plans", skips: true });
    await w.go();
    expect(await w.shown()).toMatchObject({
      ...{ state: "approved", plan: { step: "okayed", skips: true } },
      start: { state: "starting" },
    });
    expect(on()?.says).toContain("without waiting for your okay to the plan");
    const planner = (await plan())?.by;
    await w.go();
    expect(await w.shown()).toMatchObject({ state: "in_review", builder: { name: planner } });
    expect(outcomes()).toEqual(["planned", "pr"]);
    const build = (await w.calls())[1];
    expect(build?.brief).toContain("goes on overnight by a plan the user hasn't read");
    expect(build?.brief).toContain(PLAN_FILE.split("\n")[2]);
    expect(build?.brief).not.toContain("okayed it");
    expect(on()?.tickets).toMatchObject([{ number: 7, over: null, waits: "high risk" }]);
    expect(on()?.says).not.toContain("okay to the plan");
  });

  it("waits after all once autopilot is off, also when its build was about to start", async () => {
    await covered("high", "plans", "pr");
    await w.go();
    off();
    expect((await plan())?.step).toBe("waits");
    await w.go(2);
    expect(outcomes()).toEqual(["planned"]);
    expect(await w.shown()).toMatchObject({ state: "awaiting_approval", plan: { step: "waits" } });
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["planned", "pr"]);
  });

  it("waits too when autopilot goes off just as its build is being started", async () => {
    await covered("high", "plans", "pr");
    await w.go();
    w.runner.deps.gh = async (args) => {
      off(); // as the build starts, which asks GitHub first
      return w.github.gh(args);
    };
    await w.go(3);
    expect(outcomes()).toEqual(["planned"]);
    expect((await plan())?.step).toBe("waits");
  });

  it("still goes on once its build has begun, and is never said to be okayed", async () => {
    await covered("high", "plans", "pr");
    await w.go();
    const shown: unknown[] = [];
    w.runner.deps.gh = async (args) => {
      if (w.state() === "running" && off()) shown.push(await plan());
      return w.github.gh(args);
    };
    await w.go();
    expect(shown).toMatchObject([{ step: "okayed", skips: true }]);
    expect(outcomes()).toEqual(["planned", "pr"]);
  });

  it("is needed for a next try once autopilot is off", async () => {
    await covered("high", "plans", "nothing", "pr");
    await w.go(2);
    expect(await plan()).toMatchObject({ step: "okayed", skips: true }); // its next try is queued
    off();
    await w.go(2);
    expect(outcomes()).toEqual(["planned", "failed"]);
    expect(await w.shown()).toMatchObject({ state: "awaiting_approval", plan: { step: "waits" } });
  });

  it("is made for a ticket that turned out riskier than its label, and built too", async () => {
    await covered("low", "nothing", "plans", "pr");
    await w.go();
    w.read((store) => store.raiseRisk({ repo: FAKE_REPO, number: 7 }, "it changes the sign-in"));
    expect(on()?.tickets).toMatchObject([{ waits: "high risk", plans: true }]);
    await w.go(2);
    expect(outcomes()).toEqual(["failed", "planned", "pr"]);
  });

  it("that its agent didn't hand in leaves the ticket with the user, no longer covered", async () => {
    await covered("high", "nothing", "plans");
    await w.go(3);
    expect(outcomes()).toEqual(["unplanned"]);
    expect(w.state()).toBe("awaiting_approval");
    expect(on()?.tickets).toMatchObject([{ number: 7, over: "It needs your yes again" }]);
    await w.approve();
    await w.go(2);
    expect(outcomes()).toEqual(["unplanned", "planned"]);
    expect((await plan())?.step).toBe("waits");
  });
});
