// A run GitHub won't take goes on the Mac as if it had never been claimed: nothing it was for is left for
// the next run with its number, so a fix that needs a plan is planned, and never taken for a pick.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld, ghFails } from "../../test-support/cloud-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld, sqlOn } from "../../test-support/one-owner-world.ts";
import { answer, BRANCH } from "../../test-support/review-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { unapprove } from "../src/conductor/approval.ts";
import { pickTaste } from "../src/conductor/taste.ts";

const SLOW = 60_000;
const HIGH = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
let world: CloudWorld | OneOwnerWorld;
afterEach(() => world.close());

/** GitHub's machines are switched on, and their key isn't there. */
const noKey = (w: CloudWorld) => writeFileSync(w.file("settings"), "cloud=on\n");
const outcomes = () => world.attempts().map(({ outcome }) => outcome);
const pick = () =>
  world.read((store) =>
    pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, world.clock.now),
  );
/** An engine to which GitHub shows the pull request as its branch is, with one new page in it. */
function seesPr(w: CloudWorld) {
  const { gh } = w.runner.deps;
  return w.engine({
    gh: async (args, signal) => {
      const [noun, verb] = args;
      const path = args.at(-1) ?? "";
      if (path.includes("/pulls/107/files")) return '[[{"filename":"page.md","status":"added"}]]';
      if (path.includes("/issues/107/events")) return "[[]]";
      if (`${noun} ${verb}` !== "pr view" || args.includes("--jq")) return gh(args, signal);
      const headRefOid = execFileSync("git", ["-C", w.w.origin, "rev-parse", BRANCH], {
        encoding: "utf8",
      }).trim();
      return JSON.stringify({ state: "OPEN", headRefOid, baseRefName: "main", body: "" });
    },
  });
}
/** Its review asks for a fix of what turned out high risk. */
function asksForFix(w: CloudWorld) {
  const head = execFileSync("git", ["-C", w.w.origin, "rev-parse", BRANCH], {
    encoding: "utf8",
  }).trim();
  w.read((store) => {
    const at = w.clock.now.toISOString();
    const owner = { owner_pid: 1, owner_started: "then" };
    const review = {
      ...{ ...KEY, head, attempt: 1, pr: 107, adapter: "claude", ...owner, started_at: at },
    };
    store.startReview(review, 0);
    const result = { ...answer("fix", ["major"]), adapter: "claude", model: "m", costUsd: 0 };
    store.endReview(review, { result: result as never, comment: "", usd: 0, ended_at: at });
    store.raiseRisk(KEY, "It changes how people sign in.");
    store.setState(KEY.repo, KEY.number, "awaiting_approval", w.clock.now);
  });
}

describe("a run that never got to GitHub's machines", { timeout: SLOW }, () => {
  it("for a pick that is taken back leaves no trace of it: a high-risk fix is planned first", async () => {
    const w = await cloudWorld({ plan: ["asks", "plans", "pr"] });
    world = w;
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    noKey(w);
    const engine = seesPr(w);
    pick();
    await w.go(1, engine);
    expect(outcomes()).toEqual(["pr"]); // its claim was taken back
    w.read((store) => unapprove(store, KEY, w.clock.now));
    expect(w.state()).toBe("in_review");
    asksForFix(w);
    await w.approve();
    await w.go(3, engine);
    expect(outcomes()).toEqual(["pr", "planned"]);
    expect(w.state()).toBe("awaiting_approval");
  });

  it.each(["startPlan", "noteTasteRun"] as const)(
    "is dropped with what it was for (%s)",
    async (note) => {
      world = await oneOwnerWorld("nothing");
      await world.approve();
      await world.go();
      sqlOn(world.file("conductor.db"), "UPDATE attempts SET ended_at = NULL");
      const run = { ...KEY, attempt: 1 };
      const left = world.read((store) => {
        store[note](run);
        return [store.dropRun(run), store.isPlanRun(run), store.isTasteRun(run)];
      });
      expect(left).toEqual([true, false, false]);
      expect(outcomes()).toEqual([]);
    },
  );

  it("is planned first though a store says it was for a pick too", async () => {
    world = await oneOwnerWorld("plans", "pr");
    world.github.issue = issue(KEY.number, HIGH);
    await world.sync();
    world.read((store) => store.noteTasteRun({ ...KEY, attempt: 1 }));
    await world.approve();
    await world.go(3);
    expect(outcomes()).toEqual(["planned"]);
    expect(await world.shown()).toMatchObject({
      ...{ state: "awaiting_approval", plan: { step: "waits" } },
    });
  });
});

describe("a ticket GitHub refused once", { timeout: SLOW }, () => {
  /** GitHub refused it, so it goes on the Mac. */
  async function refused(...plan: ("nothing" | "asks" | "pr")[]) {
    const w = await cloudWorld({ plan });
    world = w;
    w.faults.before = async (args) => {
      if (args.some((arg) => arg.includes("/actions/"))) throw ghFails("gh: Not Found (HTTP 404)");
    };
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual([]);
    expect((await w.shown()).not_cloud).toBeTruthy();
    return w;
  }
  const answers = (w: CloudWorld) => {
    w.faults.before = async () => {};
  };

  it("is asked for there again after the user's next yes", async () => {
    const w = await refused("pr");
    w.read((store) => unapprove(store, KEY, w.clock.now));
    answers(w);
    await w.approve();
    expect((await w.shown()).not_cloud).toBeUndefined();
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    expect(w.place()).toMatchObject({ state: "finished" });
  });

  it("is asked for there again for an answer they pick", async () => {
    const w = await refused("asks", "pr");
    await w.go();
    expect(outcomes()).toEqual(["pr"]);
    expect(w.place()).toBeUndefined();
    answers(w);
    pick();
    await w.go(1, seesPr(w));
    expect(outcomes()).toEqual(["pr", "pr"]);
    expect(w.read((store) => store.cloudRun({ ...KEY, attempt: 2 }))).toBeDefined();
  });
});
