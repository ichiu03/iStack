// What a ticket keeps when its merge broke the default branch and was undone: its plan and the user's okay
// to it, and the answers they picked to its questions of taste. The real Claude Code adapter with real
// git, a pretend claude, and the merge and its undo as iStack's watch noted them.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld, sqlOn } from "../../test-support/one-owner-world.ts";
import { switchReviews } from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { DOCS_TICKET, REGISTRY } from "../../test-support/worker-fake.ts";
import { triesOf } from "../src/conductor/last-try.ts";
import { Runner } from "../src/conductor/run.ts";
import { draftedTaste, pickTaste } from "../src/conductor/taste.ts";
import { Undos } from "../src/conductor/undo.ts";

const FLOW = { timeout: 60_000 };
const HIGH = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));

let w: OneOwnerWorld;
afterEach(() => w.close());

async function start(labels: string[], ...acts: Parameters<typeof oneOwnerWorld>) {
  w = await oneOwnerWorld(...acts);
  w.github.issue = issue(7, labels);
  await w.sync();
  await w.approve();
  await w.go();
}
/** iStack merges the ticket's pull request as #90, since the pretend GitHub calls every one #107. */
function merge() {
  const pr = 90;
  sqlOn(w.file("conductor.db"), `UPDATE attempts SET pr = ${pr} WHERE pr IS NOT NULL`);
  const at = w.clock.now.toISOString();
  w.read((store) => {
    const row = { ...KEY, pr, head: "a".repeat(40), state: "merged" as const, why: null };
    store.putMerge({ ...row, tries: 0, next_at: at, claimed_at: at, proof: null });
    store.watchMerge(row, w.clock.now);
    store.setState(KEY.repo, KEY.number, "merged", w.clock.now);
  });
  return pr;
}
/** That merge broke main and is undone, and its ticket goes on; `issue` is how GitHub has it by then. */
async function undone(pr: number) {
  const registryFile = w.file("agents.yaml");
  await writeFile(registryFile, switchReviews(await readFile(REGISTRY, "utf8"), true));
  await writeFile(w.file("settings"), "auto_merge=on\n");
  const change = { undo_pr: 201, merge_commit: "b".repeat(40), broke: "expected 1 page" };
  w.read((store) => {
    const row = store.mainWatch(KEY.repo, pr);
    if (row) store.putWatch({ ...row, ...change, state: "undone" });
  });
  await new Undos({
    runner: new Runner({ ...w.runner.deps, registryFile }),
    repo: KEY.repo,
  }).poll();
}
const outcomes = () => w.attempts().map(({ outcome }) => outcome);
const briefOf = async (call: number) => (await w.calls())[call]?.brief ?? "";
const answers = async () =>
  (await w.shown()).taste?.map(({ options, current, went = null }) => [options[current], went]);

describe("a high-risk ticket whose merge was undone", FLOW, () => {
  it("is built again by the plan the user okayed, without asking them again", async () => {
    await start(HIGH, "plans", "pr", "refuses", "pr");
    await w.approve(); // the plan
    await w.go();
    await undone(merge());
    expect(w.state()).toBe("approved");
    await w.go();
    expect(outcomes()).toEqual(["planned", "pr", "pr"]);
    // Its conversation couldn't be gone on with, so the whole brief has both.
    const brief = await briefOf(3);
    expect(brief).toContain("## The plan you build");
    expect(brief).toContain("## What broke, and what this run does");
  });

  it("is planned again, never built, when the ticket changed since that okay", async () => {
    await start(HIGH, "plans", "pr", "plans", "pr");
    await w.approve();
    await w.go();
    const pr = merge();
    w.github.issue = { ...w.github.issue, title: "Another title" };
    await undone(pr);
    await w.go(2);
    expect(outcomes()).toEqual(["planned", "pr"]); // it waits for a yes, as any changed ticket
    await w.approve();
    await w.go(2);
    expect(outcomes()).toEqual(["planned", "pr", "planned"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", plan: { step: "waits" } },
    });
  });

  it("is planned first when only its pull request showed the risk, and told what broke", async () => {
    await start(DOCS_TICKET, "pr", "plans", "pr");
    w.read((store) => store.raiseRisk(KEY, "it changes how settings are kept"));
    await undone(merge());
    await w.go(3);
    expect(outcomes()).toEqual(["pr", "planned"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", plan: { step: "waits" } },
    });
    const brief = await briefOf(1);
    expect(brief).toContain("plan it, and build nothing");
    expect(brief).toContain("pull request #201 undid it");
    expect(brief).toContain("> expected 1 page");
    await w.approve();
    await w.go();
    expect(outcomes()).toEqual(["pr", "planned", "pr"]);
    expect(await briefOf(2)).toContain("## What broke, and what this run does");
  });
});

describe("a question of taste on a merge that was undone", FLOW, () => {
  const pick = { attempt: 1, place: 0, choice: 1 };

  it("keeps the answer picked while its pull request was open", async () => {
    await start(DOCS_TICKET, "asks", "pr", "asks");
    w.read((store) => pickTaste(store, KEY, pick, w.clock.now));
    await w.go();
    expect(await answers()).toEqual([["Green", null]]);
    await undone(merge());
    await w.go();
    expect(await briefOf(2)).toContain("It is: Green, as the user picked");
    expect(w.state()).toBe("in_review");
    expect(await answers()).toEqual([["Green", null]]); // though the agent asked it once more
  });

  it("keeps one picked once it had merged, which waited for a ticket of its own", async () => {
    await start(DOCS_TICKET, "asks", "pr");
    const pr = merge();
    w.read((store) => {
      const { one } = draftedTaste(store, KEY, pick);
      store.pickTaste(KEY, one, pick.choice, "drafted");
    });
    await undone(pr);
    await w.go();
    expect(await briefOf(1)).toContain("It is: Green, as the user picked");
    expect(await answers()).toEqual([["Green", null]]);
  });

  it("still asks it when the user hasn't answered, and takes an answer then", async () => {
    await start(DOCS_TICKET, "asks", "pr", "pr");
    await undone(merge());
    await w.go();
    expect((await w.shown()).taste).toMatchObject([{ ...TASTE, current: 0 }]);
    // The pretend GitHub knows its pull request by the first run's branch.
    const branch = "refs/heads/istack/7/claude-code";
    w.github.git("symbolic-ref", `${branch}/1`, `${branch}/2`);
    const tries = () => w.read((store) => [store.failedTries(KEY.repo, 7), triesOf(store, KEY)]);
    expect(tries()).toMatchObject([1, [expect.stringContaining("Main broke")]]);
    w.read((store) => pickTaste(store, KEY, pick, w.clock.now));
    await w.go();
    expect(tries()).toEqual([0, []]); // they start anew once a pick is made
    expect(w.attempts().map(({ pr, fix_pr }) => [pr, fix_pr])).toEqual([
      ...[
        [90, null],
        [107, null],
      ], // no fix of the undone one
      [107, 107],
    ]);
    expect(await answers()).toEqual([["Green", null]]);
  });
});
