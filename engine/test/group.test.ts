// Which tickets get several fresh agents and what their answers come to together, over a pretend GitHub
// and scripted reviewers: one proven problem fails it, a checker without an answer never passes it, and a
// small fix is looked at by one. What a real model finds from its angle, no test here can say.
import { afterEach, describe, expect, it } from "vitest";
import {
  changed,
  crashes,
  type GroupWorld,
  groupWorld,
  MEDIUM,
  PLAIN,
  RISKY,
  signedOut,
} from "../../test-support/group-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, hanging, PR_BODY } from "../../test-support/review-world.ts";
import type { ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const ship = safely();
const small = answer("ship", ["minor"], { safety: ship.safety });
const fail = answer("fix", ["major"]);
const block = answer("block");

let g: GroupWorld;
afterEach(() => g?.close());

/** A pull request with these answers, reviewed once. */
async function judged(answers: unknown[], files?: Parameters<typeof groupWorld>[1]) {
  g = await groupWorld(answers, files);
  await g.review();
}
const verdict = () => g.last()?.verdict;
const raised = () => g.w.inStore((store) => store.raisedRisk(g.w.key.repo, g.w.key.number));
const reason = async () => (await g.shown())?.reason ?? "";
const attempts = () => g.w.ticket().attempts.length;

describe("who gets the group", FLOW, () => {
  it("gives a ticket whose files are high risk three, though its label says low, and notes the risk", async () => {
    await judged([ship, ship, ship]);
    expect(g.seen).toHaveLength(3);
    expect(verdict()).toBe("ship");
    expect(raised()).toContain("engine/src/registry.ts");
  });

  it("gives any other ticket one, until its files are high risk", async () => {
    await judged([ship, ship, ship, ship], PLAIN);
    expect(g.seen).toHaveLength(1);
    expect(raised()).toBeNull();
    expect((await g.shown())?.checkers).toBeUndefined();
    g.github.files = RISKY;
    await g.review();
    expect(g.seen).toHaveLength(4);
    expect((await g.shown())?.checkers?.lines).toHaveLength(3);
  });

  it("gives one whose files are medium risk one, told that it is, and calls it high nowhere", async () => {
    await judged([safely()], MEDIUM);
    expect(g.seen.map(({ ticket }) => ticket?.risk)).toEqual(["medium"]);
    expect(verdict()).toBe("ship");
    expect(raised()).toBeNull();
    expect((await g.shown())?.checkers).toBeUndefined();
    await g.close();

    // Nor when it gets the group for another reason.
    g = await groupWorld([fail, safely(), safely(), safely()], MEDIUM);
    await g.fixed();
    g.disputed("Problem 1. The page never said that.");
    await g.review();
    expect(g.seen).toHaveLength(4);
    const { checkers } = (await g.shown()) ?? {};
    expect(checkers?.title).toContain(
      "because its builder says that a problem a check found isn't one",
    );
  });

  it("tells each of the three that files are high risk, whatever the label, so none passes it unsafe", async () => {
    const silent = answer("ship"); // with not a word on what makes it safe
    const risks = () => g.seen.map(({ ticket }) => ticket?.risk);
    await judged([silent, ship, ship]);
    expect(risks()).toEqual(["high", "high", "high"]);
    expect(verdict()).toBe("block");
    await g.close();

    g = await groupWorld([ship, ship, ship]);
    g.rate("medium");
    await g.w.sync();
    await g.review();
    expect(risks()).toEqual(["high", "high", "high"]);
    expect(verdict()).toBe("ship");
    await g.close();

    // Nor when it was noted of an earlier commit.
    g = await groupWorld([ship, ship, ship], PLAIN);
    g.w.inStore((store) => store.raiseRisk(g.w.key, "it changed how people sign in"));
    await g.review();
    expect(risks()).toEqual(["high", "high", "high"]);
  });

  it("counts a risk noted before, whatever the files are now", async () => {
    g = await groupWorld([ship, ship, ship], PLAIN);
    g.w.inStore((store) => store.raiseRisk(g.w.key, "it changed how people sign in"));
    await g.review();
    expect(g.seen).toHaveLength(3);
  });

  it("gives one whose builder disputes a finding three, and one that disputes nothing one", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN);
    await g.fixed();
    g.disputed("Problem 1. The page never said that.");
    await g.review();
    expect(g.seen).toHaveLength(4);
    await g.close();

    g = await groupWorld([fail, ship], PLAIN);
    await g.fixed();
    g.w.github.pr.body = `${PR_BODY}\n**Disputed:** Problem 1. The page never said that.\n`;
    await g.review();
    expect(g.seen).toHaveLength(2);
  });

  it("gives a commit a check failed three when the user asks again, also after the engine stops midway", async () => {
    const { hang, reviewing } = hanging();
    g = await groupWorld([fail, hang, ship, ship, ship], PLAIN);
    await g.review();
    const head = g.w.github.head;
    await g.again();
    await g.w.reviews.poll();
    await reviewing;
    await g.w.reviews.stop();
    const next = g.w.watch();
    await next.poll();
    await next.idle();
    await next.stop();
    expect(g.w.github.head).toBe(head);
    expect(g.seen).toHaveLength(5);
    expect(g.last()?.result?.group?.why).toBe("a check failed this very code before");
  });

  it("gives a commit whose CI failed one, once CI passes on it", async () => {
    g = await groupWorld([ship], PLAIN);
    g.w.github.ci = "red";
    await g.review();
    expect(g.last()).toMatchObject({ verdict: "fix", adapter: "ci" });
    g.w.github.ci = "green";
    await g.review();
    await g.review();
    expect(g.seen).toHaveLength(1);
    expect(verdict()).toBe("ship");
  });

  it("gives one that only couldn't be proven one when the user asks again", async () => {
    await judged([block, ship], PLAIN);
    expect((await g.w.reviewAgain()).status).toBe(200);
    await g.review();
    expect(g.seen).toHaveLength(2);
  });
});

describe("what the group's answers come to", FLOW, () => {
  it("fails on one problem a run proved, with every problem any of them found", async () => {
    const other = answer("fix", ["blocker"]);
    await judged([ship, fail, { ...other, findings: [{ ...other.findings[0], title: "Other" }] }]);
    expect(verdict()).toBe("fix");
    const titles = g.last()?.result?.findings.map(({ title }) => title);
    expect(titles).toEqual(["Other", "Problem 1"]);
    expect(g.w.ticket().state).not.toBe("needs_user");
  });

  it("isn't a pass when one of them couldn't prove a line", async () => {
    await judged([ship, block, ship]);
    expect(verdict()).toBe("block");
    expect(g.w.ticket().state).toBe("needs_user");
  });

  it.each([
    ["ran out", crashes],
    ["answered nothing iStack can read", { nothing: true }],
  ])("asks one that %s once more, and passes on its second answer", async (_, gone) => {
    await judged([ship, gone, ship, ship]);
    expect(g.seen).toHaveLength(4);
    expect(g.seen[1]?.angle).toEqual(g.seen[2]?.angle);
    expect(verdict()).toBe("ship");
  });

  it("tells the user which one gave no answer twice, and fails nothing", async () => {
    await judged([ship, crashes, crashes, ship]);
    expect(verdict()).toBe("error");
    expect(g.w.ticket().state).toBe("needs_user");
    expect(await reason()).toMatch(
      /Trying to break it.*no answer.*asked twice.*cost more than it may/,
    );
    expect(await reason()).not.toContain("error_max");
    expect(attempts()).toBe(1);
    expect(g.w.inStore((store) => store.fixRounds(g.w.key.repo, g.w.key.number))).toBe(0);
  });

  it("still fails when one proved a problem and another gave no answer", async () => {
    await judged([fail, crashes, crashes, ship]);
    expect(g.seen).toHaveLength(4);
    expect(verdict()).toBe("fix");
  });

  it("still fails on a problem one proved, when claude can't review at all after it", async () => {
    await judged([fail, signedOut, signedOut, ship]);
    expect(g.seen).toHaveLength(3);
    expect(verdict()).toBe("fix");
  });

  it("pauses reviews when claude can't review at all, asked twice, and fails nothing", async () => {
    await judged([ship, signedOut, signedOut, ship]);
    expect(g.seen).toHaveLength(3);
    expect(g.w.ticket().state).toBe("in_review");
    expect((await g.w.board()).reviews).toMatchObject({ state: "paused" });
  });

  it("gives each its own angle and none another's answer", async () => {
    await judged([small, small, small]);
    const angles = g.seen.map(({ angle }) => angle);
    expect(new Set(angles.map((one) => JSON.stringify(one))).size).toBe(3);
    const told = JSON.stringify(g.seen.map(({ signal: _, ...input }: ReviewInput) => input));
    expect(told).not.toContain("Problem 1");
    expect(told).not.toContain("The fake says");
  });
});

describe("after a fix", FLOW, () => {
  /** A group that failed the change, whose fix GitHub says is `fix`, then `answers`. */
  async function after(fix: unknown, ...answers: unknown[]) {
    g = await groupWorld([ship, fail, ship, ...answers]);
    const before = g.w.github.head;
    await g.fixed();
    g.since.set(before, fix);
    await g.review();
    return before;
  }

  it("has one look again after a small one, told what was found, and not the whole group", async () => {
    const before = await after(changed(20, "a.ts", "a.test.ts"), ship);
    expect(g.w.github.head).not.toBe(before);
    expect(g.seen).toHaveLength(4);
    expect(JSON.stringify(g.seen[3]?.angle)).toContain("Problem 1");
    expect(g.last()?.result?.group?.after).toBe(before);
    expect(verdict()).toBe("ship");
  });

  it.each([
    ["more than 3 files", changed(1, "a.ts", "b.ts", "c.ts", "d.ts")],
    ["more than 50 lines", changed(17, "a.ts", "b.ts", "c.ts")],
    ["a history that was rewritten", { ...changed(1, "a.ts"), status: "diverged" }],
    [
      "a file GitHub doesn't show",
      { status: "ahead", files: [{ filename: "a.ts", status: "modified", changes: 5 }] },
    ],
    ["what GitHub can't say", { message: "Not Found" }],
  ])("asks the whole group again after %s", async (_, fix) => {
    await after(fix, ship, ship, ship);
    expect(g.seen).toHaveLength(6);
  });

  it("asks the whole group again once the branch is brought up to date, whatever that brings", async () => {
    const page = { filename: "page-1.md", status: "added" };
    g = await groupWorld([ship, fail, ship, ...Array(4).fill(ship)], [...RISKY, page]);
    await g.review();
    const { head } = g.w.github;
    g.w.github.commit({ "page-1.md": "The page.\nFixed.\n" });
    await g.w.reviews.poll(); // sees that it was fixed
    await g.review();
    expect(g.last()?.result?.group?.after).toBe(head);
    expect(g.seen).toHaveLength(4);
    g.w.github.gain({}); // a commit that leaves every file as it was
    g.w.github.update();
    await g.review();
    expect(g.seen).toHaveLength(7);
    expect(g.last()?.result?.group?.after).toBeUndefined();
  });

  it("measures small fixes together, from the last commit the whole group looked at", async () => {
    const before = await after(changed(30, "a.ts"), fail, ship, ship, ship);
    expect(g.seen).toHaveLength(4);
    g.since.set(before, changed(60, "a.ts"));
    g.since.set(g.w.github.head, changed(30, "a.ts"));
    await g.fixed("again.md");
    await g.review();
    expect(g.seen).toHaveLength(7);
  });

  it("has its done check run on the new commit too, once the one passes it", async () => {
    await after(changed(5, "a.ts"), ship);
    await g.w.reviews.poll();
    const last = g.last();
    expect(last?.head).toBe(g.w.github.head);
    expect(last?.checked_at).toEqual(expect.any(String));
  });

  it("asks nobody about the new commit while CI fails on it", async () => {
    g = await groupWorld([ship, fail, ship, ship]);
    const before = g.w.github.head;
    await g.fixed();
    g.since.set(before, changed(1, "a.ts"));
    g.w.github.ci = "red";
    await g.review();
    expect(g.seen).toHaveLength(3);
    expect(g.last()).toMatchObject({ verdict: "fix", adapter: "ci" });
    expect(g.last()?.result?.group).toBeUndefined();
  });

  it("asks the whole group again, small or not, once it goes into another branch", async () => {
    g = await groupWorld([ship, fail, ship, ship, ship, ship]);
    const before = g.w.github.head;
    await g.fixed();
    g.since.set(before, changed(1, "a.ts"));
    Object.assign(g.w.github.pr, { baseRefName: "next" });
    g.w.github.git("update-ref", "refs/heads/next", "refs/heads/main");
    await g.review();
    expect(g.last()?.base).toBe("next");
    expect(g.seen).toHaveLength(6);
  });
});

describe("what the group may spend", FLOW, () => {
  const charge = () => g.w.spent();

  it("counts what each is seen to cost as it goes", async () => {
    const { hang, reviewing } = hanging();
    const seen = (input: ReviewInput) => {
      input.spent?.(0.5);
      return hang(input);
    };
    g = await groupWorld([ship, seen]);
    const before = charge();
    await g.w.reviews.poll();
    await reviewing;
    expect(charge() - before).toBe(1 + 0.5);
    await g.w.reviews.stop();
  });

  it("counts what it cost once it ends, a second answer too", async () => {
    g = await groupWorld([ship, crashes, ship, ship]);
    const before = charge();
    await g.review();
    expect(charge() - before).toBe(1 + 2 + 1 + 1);
    expect(g.last()?.result?.costUsd).toBe(5);
  });

  it("counts one that never said what it cost at what was seen of it", async () => {
    const lost = ({ spent }: ReviewInput) => {
      spent?.(0.5);
      throw new Error("the connection closed");
    };
    g = await groupWorld([ship, lost, ship, ship]);
    const before = charge();
    await g.review();
    expect(charge() - before).toBe(1 + 0.5 + 1 + 1);
  });

  it("waits, and starts none, once the daily limit is reached", async () => {
    const registry = (text: string) => text.replace(/daily_cap_usd: \d+/, "daily_cap_usd: 2"); // what the run cost
    g = await groupWorld([ship, ship, ship], undefined, { registry });
    await g.review();
    expect(g.seen).toHaveLength(0);
    const waits = (await g.shown())?.run?.review_wait;
    expect(waits).toContain("the daily limit of $2 is reached");
  });

  it("asks one at a time", async () => {
    let [now, most] = [0, 0];
    const slow = async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setImmediate(resolve));
      now -= 1;
      return ship;
    };
    await judged([slow, slow, slow]);
    expect(g.seen).toHaveLength(3);
    expect(most).toBe(1);
  });
});

describe("what the ticket says of it", FLOW, () => {
  it("has a line for each, and why there are three", async () => {
    await judged([ship, fail, block]);
    const { title = "", lines = [] } = (await g.shown())?.checkers ?? {};
    expect(title).toMatch(/^3 fresh agents checked it.*high risk/);
    expect(lines).toEqual([
      "What the ticket asks: passed.",
      "Trying to break it: found a problem: Problem 1.",
      "What else it touches: not a pass: The fake says block.",
    ]);
    const [comment] = g.w.github.comments;
    expect(comment?.body).toContain("Trying to break it");
  });

  it("asks for the user's own merge while high risk passed, and merges nothing", async () => {
    await judged([ship, ship, ship]);
    expect(g.seen).toHaveLength(3);
    await g.set("on");
    await g.merges.poll();
    expect(g.asked()).toEqual([]);
    expect(g.row()?.why).toContain("so it waits for you");
  });
});
