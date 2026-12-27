// Whoever checks the big pull request next is told what its last failed check found, and has to answer that.
import { afterEach, expect, it } from "vitest";
import {
  changed,
  type GroupWorld,
  groupWorld,
  PLAIN,
  RISKY,
} from "../../test-support/group-world.ts";
import { look, safely } from "../../test-support/proven-change.ts";
import { answer } from "../../test-support/review-world.ts";
import type { ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const [ship, fail] = [answer("ship"), answer("fix", ["blocker"])];

let g: GroupWorld;
afterEach(() => g?.close());

/** What a check was told that the one before it found, and the lines it has to answer of that. */
const told = (input: ReviewInput | undefined) => ({
  found: input?.ticket?.found ?? null,
  asked: (input?.ticket?.criteria ?? []).filter(({ own }) => own).map(({ text }) => text),
});
const nothing = { found: null, asked: [] };
const wasFound = (head: string) => {
  const at = `this pull request at ${head.slice(0, 7)}`;
  return {
    found: expect.stringMatching(
      new RegExp(`^In ${at}:\n\n> [^]*The fake says fix\\.[^]*Problem 1\n> What is wrong, 1\\.$`),
    ),
    asked: [
      `Everything an earlier check found in ${at}, quoted under "Found before", is put right, or isn't in this work.`,
    ],
  };
};

it("tells the next check of a new commit, whose silence on it is no pass", FLOW, async () => {
  const silent = () => ship;
  g = await groupWorld([fail, silent], PLAIN);
  await g.set("on");
  const { head } = g.w.github;
  await g.fixed();
  await g.review();
  expect(g.seen.map(told)).toEqual([nothing, wasFound(head)]);
  expect(g.last()?.verdict).toBe("block");
  await look(g);
  expect(g.asked()).toEqual([]);
});

it(
  "tells the ones after it until one passes it, also once CI failed in between",
  FLOW,
  async () => {
    g = await groupWorld([fail, ship, ship], PLAIN);
    const { head } = g.w.github;
    await g.fixed();
    await g.redThenGreen();
    expect(g.seen.map(told)).toEqual([nothing, wasFound(head)]);
    expect(g.last()?.verdict).toBe("ship");
    await g.w.push({ "more.md": "More.\n" });
    await g.review();
    await g.review();
    expect(told(g.seen[2])).toEqual(nothing);
  },
);

it(
  "tells those who look at the very same commit again, as the user asked for that",
  FLOW,
  async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN);
    const { head } = g.w.github;
    await g.review();
    await g.again();
    await g.review();
    expect(g.seen.slice(1).map(told)).toEqual([wasFound(head), wasFound(head), wasFound(head)]);
  },
);

it("leaves what the builder disputes to the group, which is told both sides", FLOW, async () => {
  g = await groupWorld([fail, fail, ship, ship, ship], PLAIN);
  const { head } = g.w.github;
  await g.fixed();
  await g.review();
  g.disputed("Problem 1. The page never said that.");
  await g.w.push({ "more.md": "More.\n" });
  await g.review();
  await g.review();
  expect(g.seen.map(told)).toEqual([nothing, wasFound(head), nothing, nothing, nothing]);
  for (const { angle } of g.seen.slice(2))
    expect(angle?.earlier).toContain("> Problem 1. The page");
});

it(
  "tells a whole group again, and only once the one that looks after a small fix",
  FLOW,
  async () => {
    const safe = safely(); // as each of them has to say of a high-risk change
    for (const isSmall of [false, true]) {
      g = await groupWorld([safe, fail, safe, safe, safe, safe], RISKY);
      const { head } = g.w.github;
      if (isSmall) g.since.set(head, changed(2, "a.ts"));
      await g.fixed();
      await g.review();
      const after = g.seen.slice(3);
      const asked = isSmall ? [nothing] : [wasFound(head), wasFound(head), wasFound(head)];
      expect(after.map(told)).toEqual(asked);
      if (isSmall) expect(after[0]?.angle?.earlier).toContain("Problem 1");
      await g.close();
    }
  },
);
