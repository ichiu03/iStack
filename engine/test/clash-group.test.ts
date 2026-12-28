// Where settling a clash (clash.test.ts) meets the group of fresh agents and its disputes (group*.test.ts):
// a settled clash is never a small fix, a run that settles one has nothing to dispute, and a change in
// dispute has its clash settled but doesn't go in by that.
import { afterEach, describe, expect, it } from "vitest";
import { ends } from "../../test-support/cant-do-world.ts";
import {
  CHANGES,
  type ClashWorld,
  clashWorld,
  LEAVES_IT,
  SETTLES,
  SHARED,
} from "../../test-support/clash-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { seededReview } from "../../test-support/review-seed.ts";
import { answer } from "../../test-support/review-world.ts";
import { GROUP } from "../src/review/group.ts";

const FLOW = { timeout: 60_000 };
const ship = answer("ship");
const fail = answer("fix", ["major"]);
const WORDS = "The page never said that.";
/** Shell that writes a dispute, before what comes after it. */
const DISPUTES = `echo '${WORDS}' > "$box/disputed.md"\n`;

let w: ClashWorld;
afterEach(() => w?.close());

const KEY = { repo: FAKE_REPO, number: 7 };
const disputes = () => w.read((store) => store.disputes(FAKE_REPO, 7));
/** How each fresh agent that looked at #107 so far was asked; one that looks at a small fix is one in a group. */
const asked = () =>
  w.seen.filter(({ pr }) => pr.number === 107).map(({ angle }) => (angle ? "in a group" : "alone"));
const group = GROUP.map(() => "in a group");
/** Someone else's change of the line that the ticket changes, merged. */
const clash = (what = "someone") =>
  w.push(SHARED, `one\ntwo of ${what}\nthree\n`, "Say it better (#55)");
/** One agent passed #107 at `head`, as an engine that asks no group of it has it: the pass that #108 got. */
const onePassed = (head: string) =>
  w.read((store) => {
    const passed = store.latestReview(FAKE_REPO, 8)?.result;
    if (!passed) throw new Error("#108 has no pass");
    const result = { ...passed, reviewedHead: head };
    const started_at = w.clock.now.toISOString();
    const review = { ...seededReview(FAKE_REPO, 7, head), base: "main", started_at };
    store.startReview(review, 0);
    store.endReview(review, { result, comment: "", usd: 0, ended_at: started_at });
  });

describe("a clash that its agent settled", FLOW, () => {
  it("has the whole group look again, though it and a fix before it changed little", async () => {
    const risky = `mkdir -p engine/src && echo x > engine/src/settings.ts\n${CHANGES}`;
    w = await clashWorld({ "7/1": risky, "7/2": SETTLES }, [7], {}, [fail, ship, ship]);
    await w.finish(7);
    await w.checks();
    expect(asked()).toEqual(group);
    // A fix of one line, which by itself one of them would look at.
    const { branch } = w.github.of(7);
    await w.push(SHARED, "one\ntwo of 7\nthree.\n", "Fix it", branch);
    const small = w.github.of(7).head;
    w.read((store) => store.keepOwnCommit(KEY, small, null));
    await clash();
    await w.checks(); // it has new commits, so it is in review again
    await w.checks();
    expect(w.state(7)).toBe("awaiting_approval");
    await w.finish(7); // the user says yes
    expect(w.runs(7)).toHaveLength(2);
    expect(w.github.of(7).git("merge-base", small, w.github.of(7).head)).toBe(small);
    await w.checks();
    expect(asked()).toEqual([...group, ...group]);
  });
});

describe("a dispute by a run that only settles a clash", FLOW, () => {
  it("counts for nothing, and leaves the ticket its one dispute", async () => {
    const only = `${DISPUTES}${ends()}`;
    w = await clashWorld({ "7/2": DISPUTES + SETTLES, "7/3": only }, [7], {}, [ship, fail]);
    await w.finish(7);
    await w.checks();
    await clash();
    await w.checks();
    await w.run();
    expect(w.brief(7, 2)).not.toContain("disputed.md");
    expect([w.state(7), w.runs(7).at(-1), disputes()]).toEqual(["in_review", ["pr", 107], []]);
    await w.checks();
    expect(asked()).toEqual(["alone", "alone"]);
    // What that one found is the first there is to dispute, so the group settles it, not the user.
    await w.run();
    expect(w.brief(7, 3)).toContain("disputed.md");
    expect(disputes()).toMatchObject([{ attempt: 3, words: WORDS }]);
    expect(w.state(7)).toBe("in_review");
    await w.checks();
    expect(asked()).toEqual(["alone", "alone", ...group]);
  });

  it("doesn't stand in for the work", async () => {
    w = await clashWorld({ "7/2": `${DISPUTES}${ends()}` }, [7]);
    await w.finish(7);
    await clash();
    await w.checks();
    await w.run();
    expect(w.runs(7).at(-1)).toEqual(["failed", 107]);
    expect([w.tries(7), disputes()]).toEqual([1, []]);
  });
});

describe("a change in dispute that clashes", FLOW, () => {
  it("has its clash settled while others go in, and goes in only by the group's pass", async () => {
    const acts = {
      "7/2": `${DISPUTES}${ends()}`,
      "7/3": SETTLES,
      "8/1": `echo eight > eight.md\n${LEAVES_IT}`,
    };
    const answers = (input: { pr: { number: number } }) =>
      input.pr.number === 107 && asked().length === 1 ? fail : ship;
    w = await clashWorld(acts, [7, 8], {}, Array(3).fill(answers));
    await w.finish(7, 8);
    await w.checks();
    await w.run();
    expect(disputes()).toHaveLength(1);
    await clash();
    await w.checks(); // it clashes before the group could look
    expect([w.state(7), asked()]).toEqual(["approved", ["alone"]]);
    await w.run();
    expect([w.state(7), w.runs(7).at(-1)]).toEqual(["in_review", ["pr", 107]]);
    onePassed(w.github.of(7).head);
    w.clock.now = new Date(w.clock.now.getTime() + 11 * 60_000);
    await w.merges.poll();
    const row = w.read((store) => store.merge(FAKE_REPO, 107));
    expect(row).toMatchObject({ held: true, ready: false, why: expect.stringMatching(/dispute/) });
    expect([w.state(7), w.updates()]).toEqual(["in_review", [108]]);
    await w.looks(6);
    expect(asked().slice(1, 4)).toEqual(group);
    expect(w.seen.find(({ angle }) => angle)?.angle?.earlier).toContain(WORDS);
    expect([w.state(7), w.state(8)]).toEqual(["merged", "merged"]);
    expect(disputes()).toHaveLength(1);
  });
});
