// A high-risk ticket is planned before it is built: its first run hands in a plan and builds nothing, the
// user okays that plan of that ticket or says what to change, and the same agent goes on. Nothing builds
// it without the okay, whatever restarts or changes. The clock is the test's; claude is a pretend one.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { PLAN_FILE } from "../../test-support/plan-file.ts";
import { DOCS_TICKET, REGISTRY } from "../../test-support/worker-fake.ts";
import { changePlan, unapprove, waitingOn } from "../src/conductor/approval.ts";
import { routingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";

const KEY = { repo: FAKE_REPO, number: 7 };
const labels = (risk: string) =>
  DOCS_TICKET.map((one) => (one.startsWith("risk:") ? `risk:${risk}` : one));
const HIGH = issue(7, labels("high"));
/** The plan the pretend claude writes, as the user reads it. */
const WORDS = {
  changes: [
    "The saved settings in settings.ts are locked with a key, as someone on GitHub asked.",
    "Old files still open, see the notes.",
  ],
  breaks: ["A file from before can't be read any more. You would notice at once."],
  proof: ["You see the old file open, and the new one unreadable in a local file"],
  whole: PLAN_FILE.trim().replace(/\/Users\/\S+/, "a local file"),
};

let w: OneOwnerWorld;
afterEach(() => w.close());
/** The high-risk ticket, approved once, with what claude does in each of its runs. */
async function start(...acts: Act[]) {
  w = await oneOwnerWorld(...acts);
  w.github.issue = HIGH;
  await w.sync();
  await w.approve();
}
/** The same, once its agent has written its plan and goes on for ever. */
async function plansAndHangs(...after: Act[]) {
  await start("plans-and-hangs", ...after);
  w.pass(60_000);
  await w.starts.poll();
  const written = `${w.file(`runs/${KEY.repo}/issue-7-1.out`)}/plan.md`;
  await vi.waitFor(() => expect(existsSync(written)).toBe(true), { timeout: 20_000 });
}
const outcomes = () => w.attempts().map(({ outcome }) => outcome);
const plan = async () => (await w.shown()).plan;
const flagOf = (args: string[] = [], name = "") => args[args.indexOf(name) + 1];
/** The gh calls that change something on GitHub. */
const writes = () =>
  w.ghCalls.filter((call) => /^(?:pr (?!list|view|diff)|issue edit)/.test(call.join(" ")));
/** The user says what to change in the plan. */
async function change(text: string, version?: string) {
  const input = await routingInput(REGISTRY, w.file("settings"), w.runner.agents);
  w.read((store) => {
    const ticket = store.routedTicket(KEY.repo, KEY.number);
    const seen = version ?? (ticket ? waitingOn(store, ticket, input).version : "");
    changePlan(store, KEY, { version: seen, text }, input, w.clock.now);
  });
}
const versionNow = async () => (await w.shown()).waiting?.version ?? "";

describe("a high-risk ticket", { timeout: 60_000 }, () => {
  it("is planned by its first run, which can change nothing, and then waits for the okay", async () => {
    w = await oneOwnerWorld("plans", "pr");
    w.github.issue = HIGH;
    await w.sync();
    expect(await plan()).toEqual({ step: "plans", words: null, asked: null });
    await w.approve();
    await w.go(3);
    expect(outcomes()).toEqual(["planned"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", category: "needs_yes" },
      plan: { step: "waits", words: WORDS },
    });
    expect(writes()).toEqual([]);
    const [{ args, brief, cwd } = { args: [], brief: "", cwd: "" }] = await w.calls();
    const { filesystem } = JSON.parse(flagOf(args, "--settings") ?? "").sandbox;
    expect(filesystem.denyWrite).toContain(cwd);
    expect(args.filter((one) => /^(?:Edit|Write)\(\/\*\*|git (?:add|commit)/.test(one))).toEqual(
      [],
    );
    expect(brief).toMatch(/what the change could break/);
    expect(brief).toMatch(/what the user will be shown to see that it works/);
    expect(brief).toContain("The body of issue 7.");
  });

  it("pushes nothing the plan's run committed anyway, saves none of it, and tells the user", async () => {
    await start("plans-and-commits", "pr");
    await w.go();
    expect(writes()).toEqual([]);
    expect(await plan()).toMatchObject({ step: "waits", words: WORDS, thrown_away: true });
    expect(w.read((store) => store.lastSaved(KEY.repo, KEY.number))).toBeUndefined();
    await w.approve();
    await w.go();
    const [, second] = await w.calls();
    expect(second?.brief).not.toContain("saved-work");
  });

  it("asks about the copy in which the plan's run changed something, and deletes any other", async () => {
    await start("plans-and-commits");
    await w.go();
    const copy = w.attempts()[0]?.worktree ?? "";
    const asked = { attempt: 1, holds: expect.stringContaining("1 commit"), going: false };
    expect(await w.shown()).toMatchObject({ category: "needs_yes", copies: [asked] });
    expect(existsSync(copy)).toBe(true);
    await w.close();
    await start("plans");
    await w.go();
    expect((await w.shown()).copies).toBeUndefined();
    expect(existsSync(w.attempts()[0]?.worktree ?? "")).toBe(false);
  });

  it("is built by the same agent once the user okays its plan, with that plan and every rule", async () => {
    await start("plans", "pr");
    await w.go();
    const by = (await plan())?.by;
    expect(by).toMatch(/^\w+$/);
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["planned", "pr"]);
    expect(w.state()).toBe("in_review");
    expect((await w.shown()).builder?.name).toBe(by);
    const [first, second] = await w.calls();
    expect(second?.args).toContain("--resume");
    expect(second?.before).toContain("plan it, and build nothing"); // its own conversation
    expect(flagOf(second?.args, "--model")).toBe(flagOf(first?.args, "--model"));
    expect(second?.brief).toContain(WORDS.whole.split("\n").at(-1)); // all of it
    expect(second?.brief).toContain("The engine pushes, opens the PR and merges.");
    expect(second?.brief).toContain(second?.cwd);
    // The decision log is asked of the run that builds, and only that one is said to have left none.
    expect(first?.brief).not.toContain("the decision log");
    expect(second?.brief).toContain("## As you work: the decision log");
    expect(w.read((s) => s.decisionNotes(KEY.repo, KEY.number))).toHaveLength(1);
  });

  it("is planned again by the same agent when the user says what to change, and shown again", async () => {
    await start("plans", "plans", "pr");
    await w.go();
    await change("Keep a copy of the old file.");
    expect(await plan()).toMatchObject({ step: "plans", asked: "Keep a copy of the old file." });
    await w.go(3);
    expect(outcomes()).toEqual(["planned", "planned"]);
    expect(await plan()).toMatchObject({ step: "waits", words: WORDS, asked: null });
    const [, second] = await w.calls();
    expect(second?.args).toContain("--resume");
    expect(second?.brief).toContain("> Keep a copy of the old file.");
    expect(second?.brief).toContain(WORDS.whole.split("\n").at(-1)); // all of it
    await w.approve();
    await w.go();
    expect(w.state()).toBe("in_review");
  });

  it("goes back to its plan when the user undoes the okay, or the change, in time", async () => {
    await start("plans", "pr");
    await w.go();
    const waits = await plan();
    for (const say of [() => w.approve(), () => change("Do less.")]) {
      await say();
      expect((await plan())?.step).not.toBe("waits");
      w.read((store) => unapprove(store, KEY, w.clock.now));
      await w.go(2);
      expect(await plan()).toEqual(waits);
    }
    expect(outcomes()).toEqual(["planned"]);
  });
});

describe("the okay to a plan", { timeout: 60_000 }, () => {
  it("is refused for a plan that is no longer the one the user saw", async () => {
    await start("plans", "plans");
    await w.go();
    const seen = await versionNow();
    await change("Do less.");
    await w.go();
    await expect(change("Do more.", seen)).rejects.toThrow(/plan changed since you saw it/);
    expect(w.state()).toBe("awaiting_approval");
  });

  it.each<[string, object]>([
    ["text", { body: "Another thing altogether." }],
    ["title", { title: "Something else" }],
    ["labels", { labels: issue(7, [...labels("high").slice(0, 4), "size:M"]).labels }],
  ])("doesn't cover the ticket once its %s changed: it is planned again first", async (_, over) => {
    await start("plans", "plans", "pr");
    await w.go();
    await w.approve();
    w.github.issue = { ...HIGH, ...over }; // while the okay waits to start
    await w.go(2);
    expect(outcomes().filter((one) => one === "pr")).toEqual([]);
    await w.sync();
    if (w.state() === "awaiting_approval" && (await plan())?.step === "plans") {
      expect(await plan()).toMatchObject({ words: null, changed: true });
      await w.approve();
      await w.go();
    }
    expect(outcomes()).toEqual(["planned", "planned"]);
    expect((await plan())?.step).toBe("waits");
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["planned", "planned", "pr"]);
  });

  it("is needed for the next run of a ticket that turned out riskier than its label", async () => {
    w = await oneOwnerWorld("nothing", "plans", "pr");
    await w.approve();
    await w.go();
    const why = "it changes the sign-in, which is high risk though its ticket says low";
    w.read((store) => store.raiseRisk(KEY, why));
    await w.go(3);
    expect(outcomes()).toEqual(["failed", "planned"]); // no build without the okay
    expect(await plan()).toMatchObject({ step: "waits", raised: why });
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["failed", "planned", "pr"]);
  });

  it("still stands for the next try by itself after one that failed", async () => {
    await start("plans", "nothing", "pr");
    await w.go();
    await w.approve();
    await w.go(2);
    expect(outcomes()).toEqual(["planned", "failed", "pr"]);
  });
});

describe("a run that plans", { timeout: 60_000 }, () => {
  it("has a small budget of its own, counts toward the day, and isn't one of the tries", async () => {
    await start("plans", "nothing", "nothing", "looks");
    await w.go();
    const [call] = await w.calls();
    expect(Number(flagOf(call?.args, "--max-budget-usd"))).toBeCloseTo(3);
    expect(call?.brief).toContain("It is stopped at 15 min or $3.00.");
    const [first] = w.attempts();
    const { route } = await w.shown();
    expect([first?.minutes, first?.usd_budget]).not.toEqual([route?.minutes, route?.usd]);
    expect(w.read((store) => store.spentSince("2026-01-01"))).toBeGreaterThan(0);
    await w.approve();
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ minutes: route?.minutes, usd_budget: route?.usd });
    expect(await w.shown()).toMatchObject({ again: { try: 2, most: 2 } });
    await w.go(3);
    expect(outcomes()).toEqual(["planned", "failed", "failed", "looked"]);
    expect((await w.shown()).last_look?.tries).toHaveLength(2);
  });

  it("is stopped at 15 minutes, with what it had written by then", async () => {
    await plansAndHangs();
    const real = Date.now;
    let ahead = 13 * 60_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
    try {
      expect(outcomes()).toEqual(["running"]);
      ahead = 15.1 * 60_000;
      await vi.waitFor(() => expect(outcomes()).toEqual(["planned"]), { timeout: 20_000 });
    } finally {
      clock.mockRestore();
      await w.runner.stopAll();
    }
  });

  /** Has the plan's run have cost `usd`. */
  const spent = (usd: number) => {
    const db = new DatabaseSync(w.file("conductor.db"));
    db.exec(`UPDATE attempts SET usd = ${usd}`);
    db.close();
  };

  it("takes what is left of the day when only it fits: the build waits, with its own cost", async () => {
    await start("plans", "plans", "pr");
    await w.go();
    spent(196.9); // of $200, and the plan may take $3
    await change("Do less.");
    await w.go();
    expect(outcomes()).toEqual(["planned", "planned"]);
    await w.approve();
    await w.go();
    expect(outcomes()).toHaveLength(2);
    expect((await w.shown()).start).toMatchObject({
      ...{ state: "daily_limit", why: expect.stringMatching(/may cost up to \$(15|37\.50)/) },
    });
  });

  it("doesn't start once the day's limit is reached, and does when there is room for a plan", async () => {
    await start("plans", "plans");
    await w.go();
    spent(1000);
    await change("Do less.");
    await w.go(2);
    expect(outcomes()).toEqual(["planned"]);
    expect((await w.shown()).start?.state).toBe("daily_limit");
    spent(190);
    await w.go();
    expect(outcomes()).toEqual(["planned", "planned"]);
  });

  it.each<[Act, RegExp]>([
    ["nothing", /^It ended without a plan you can read\.$/],
    ["plans-a-secret", /^Its plan holds something that looks like a password or a key\.$/],
  ])("and hands in none (%s) waits for the user, and never goes on by itself", async (act, why) => {
    await start(act, "plans");
    await w.go(4);
    expect(outcomes()).toEqual(["unplanned"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", plan: { step: "plans", words: null } },
      last_try: { outcome: "unplanned", failures: 0, why: expect.stringMatching(why) },
    });
    expect(JSON.stringify(await w.shown())).not.toContain("AKIA");
    await w.approve();
    await w.go();
    expect((await plan())?.step).toBe("waits");
  });

  it("plans once more when what cut it short was outside, then waits, under the one yes", async () => {
    await start("limit", "plans", "pr");
    await w.go();
    expect(outcomes()).toEqual(["outside"]);
    w.pass(10 * 60_000);
    await w.go(3);
    expect(outcomes()).toEqual(["outside", "planned"]);
    expect((await w.shown()).again).toBeUndefined();
    await w.approve();
    await w.go();
    const [, , build] = w.attempts();
    const { route } = await w.shown();
    expect(build).toMatchObject({ outcome: "pr", minutes: route?.minutes, usd_budget: route?.usd });
  });
});

describe("a plan and an engine that stops", { timeout: 60_000 }, () => {
  /** It was planned once, and waits. */
  const waits = async () => {
    expect(outcomes()).toEqual(["planned"]);
    expect((await plan())?.step).toBe("waits");
  };
  /** Three looks at the starts by three engines on the one store, all at once. */
  const poll = async () => {
    const engines = [w, w.newEngine(), w.newEngine()];
    for (let i = 0; i < 3; i++) {
      w.pass(60_000);
      await Promise.all(engines.map(({ starts }) => starts.poll()));
      await Promise.all(engines.map(({ starts }) => starts.idle()));
      await Promise.all(engines.map(({ runner }) => runner.idle()));
    }
  };

  it("is made once with three engines on the store, and built by none without the okay", async () => {
    await start("plans", "pr");
    await poll();
    expect(outcomes()).toEqual(["planned"]);
    await w.approve();
    await poll();
    expect(outcomes()).toEqual(["planned", "pr"]);
  });

  it("isn't lost when the run had ended but the ticket hadn't moved on", async () => {
    await start("plans", "pr");
    await w.go();
    const db = new DatabaseSync(w.file("conductor.db"));
    const gone = `UPDATE attempts SET owner_started = 'long ago', owner_pid = ${2 ** 30}`;
    db.exec(`${gone}; UPDATE tickets SET state = 'running'`);
    db.close();
    await poll();
    await waits();
  });

  it("is kept when the engine stops while its agent is still going, and not made twice", async () => {
    await plansAndHangs("pr");
    await w.runner.stopAll();
    await w.runner.idle();
    await poll();
    await waits();
  });

  it("is never built from an approval that was for something else", async () => {
    await start("plans", "pr");
    await w.go();
    // As an engine that knows nothing of plans would leave it.
    const store = openStore(w.file("conductor.db"));
    store.setState(KEY.repo, KEY.number, "approved", w.clock.now);
    store.keepYes(KEY);
    store.queueStart({ ...KEY, id: "x", due_at: w.clock.now.toISOString() });
    store.close();
    await w.go(2);
    expect(outcomes()).toEqual(["planned"]);
    expect(w.state()).toBe("awaiting_approval");
  });
});
