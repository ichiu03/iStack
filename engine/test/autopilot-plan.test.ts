// Autopilot and a high-risk ticket's plan (engine/src/conductor/plan.ts): while it covers the ticket, the
// plan is made as ever and then built by the same agent without the user's okay, which the user was told
// first and the page says after; and never once autopilot is off. The clock is the test's; claude is a pretend one.
import { afterEach, describe, expect, it } from "vitest";
import { type OwnedWorld, ownedWorld } from "../../test-support/autopilot-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { PLAN_FILE } from "../../test-support/plan-file.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import type { MergeProof } from "../src/api.ts";
import { nextTry } from "../src/conductor/again.ts";
import { autopilotView, turnOff, unasked, unaskedWords } from "../src/conductor/autopilot.ts";
import { planWaits } from "../src/conductor/catch-up-picks.ts";
import { routingInput } from "../src/conductor/route.ts";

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
  const rename = async (title: string) => {
    w.github.issue = { ...w.github.issue, title };
    await w.sync();
  };
  /** The next run to its end, with `act` done once as it runs; its plan as shown right after that. */
  async function asItRuns(act: () => Promise<void>) {
    let shown: Awaited<ReturnType<typeof plan>>;
    w.runner.deps.gh = async (args) => {
      if (w.state() === "running" && !shown) {
        await act();
        shown = await plan();
      }
      return w.github.gh(args);
    };
    await w.go();
    return shown;
  }
  const on = () =>
    w.read((store) =>
      autopilotView(store, FAKE_REPO, { auto_merge: "off", held: null }, () => null),
    ).on;

  it("doesn't wait for the okay: the same agent builds it, told that nobody read it", async () => {
    const told = await covered("high", "plans", "pr");
    expect(told).toContain("#7 is built without waiting for your okay to the plan");
    expect(told).toContain("#7 (high risk) merges without you once a whole group of fresh agents");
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
    expect(build?.brief).toContain("goes on by a plan the user hasn't okayed");
    expect(build?.brief).toContain(PLAN_FILE.split("\n")[2]);
    expect(build?.brief).not.toContain("okayed it");
    expect(on()?.tickets).toMatchObject([{ number: 7, over: null, waits: null, group: true }]);
    expect(on()?.says).not.toContain("okay to the plan");
    const unread = "Built on autopilot: you didn't okay its plan.";
    expect((await w.shown()).unasked).toBe(unread);
    const words = (by: "autopilot" | "setting") =>
      w.read((store) => {
        const kept = unasked(store, { repo: FAKE_REPO, number: 7 }, { by, autopilot: false });
        return unaskedWords(kept as MergeProof).unasked;
      });
    expect(words("autopilot")).toBe(
      "Merged on autopilot: you okayed neither its plan nor this merge.",
    );
    expect(words("setting")).toBe(unread);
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
    expect(await asItRuns(async () => void off())).toMatchObject({ step: "okayed", skips: true });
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

  it("is built after one yes when its builds were cut short too often", async () => {
    await covered("high", "plans", "crashes", "crashes", "crashes", "crashes", "pr");
    for (let i = 0; i < 12 && w.state() !== "awaiting_approval"; i++) {
      w.pass(6 * 3_600_000);
      await w.go();
    }
    expect(on()?.tickets).toMatchObject([{ over: "It needs your yes again" }]);
    expect(await plan()).toMatchObject({ step: "waits", skips: true });
    await w.approve();
    await w.go();
    expect(outcomes().at(-1)).toBe("pr");
  });

  it("is still said to be built when the ticket is changed meanwhile", async () => {
    await covered("high", "plans", "pr");
    await w.go();
    expect(await asItRuns(() => rename("Another title"))).toMatchObject({
      ...{ step: "okayed", skips: true },
    });
  });

  it("isn't said to have nothing built when its open pull request waits for a yes to a fix", async () => {
    await covered("high", "plans", "pr");
    await w.go(2);
    off();
    const input = await routingInput(REGISTRY, w.file("settings"), w.runner.agents);
    const held = "it is high risk, so it waits for you";
    w.read((store) => {
      const ticket = store.routedTicket(FAKE_REPO, 7);
      if (!ticket) throw new Error("no #7");
      const next = { what: "its review asked for fixes", most: 2, input, held, now: w.clock.now };
      store.transaction(() => nextTry(store, ticket, next));
    });
    const ticket = await w.shown();
    expect(ticket).toMatchObject({
      ...{ state: "awaiting_approval", plan: { step: "waits", skips: true } },
    });
    expect(planWaits(ticket)).toBe(false); // so the catch-up recommends the fix, not the plan
  });

  it("isn't said to be built for what was built before it", async () => {
    await covered("low", "nothing", "plans");
    await w.go();
    w.read((store) => store.raiseRisk({ repo: FAKE_REPO, number: 7 }, "it changes the sign-in"));
    await w.go();
    off();
    expect(outcomes()).toEqual(["failed", "planned"]);
    expect(await plan()).not.toHaveProperty("skips");
  });

  it("isn't said to be built when only another plan was tried after it", async () => {
    await covered("high", "plans", "nothing");
    await w.go();
    off();
    await w.go(); // which gives it back to the user
    const { title } = w.github.issue;
    await rename("Another title");
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["planned", "unplanned"]);
    await rename(title);
    expect((await plan())?.step).toBe("waits");
    expect(await plan()).not.toHaveProperty("skips");
  });

  it("is made for a ticket that turned out riskier than its label, and built too", async () => {
    await covered("low", "nothing", "plans", "pr");
    await w.go();
    w.read((store) => store.raiseRisk({ repo: FAKE_REPO, number: 7 }, "it changes the sign-in"));
    expect(on()?.tickets).toMatchObject([{ group: true, plans: true }]);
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
