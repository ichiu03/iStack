// What one repo has under way beside the other's looks and over a restart, with iStack on both
// (engine/src/repo-work.ts): a review, and a planted check.
import { afterEach, expect, it, vi } from "vitest";
import {
  type BothOptions,
  type BothRepos,
  bothRepos,
  looksOf,
  ON,
  OWN,
  SECOND,
} from "../../test-support/both-repos-world.ts";
import { TESTED } from "../../test-support/planted-world.ts";
import { answer, hanging, PR, TICKET } from "../../test-support/review-world.ts";
import { Plants } from "../src/conductor/planted.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import type { ReviewInput } from "../src/review/port.ts";

// iStack's own list is blank in a copy that is being checked (planted-world.ts), so these plant others.
vi.mock("../src/review/planted-changes.ts", async () => ({
  PLANTED_CHANGES: (await import("../../test-support/planted-world.ts")).OWN_CHANGES,
}));

const FLOW = { timeout: 60_000 };
const SOON = { timeout: 20_000 };

const closing: BothRepos[] = [];
afterEach(async () => {
  for (const one of closing.splice(0)) await one.close();
  vi.restoreAllMocks();
});

/** iStack on both, with a ticket of the second repo at work. */
async function atWork(options: BothOptions, main: Record<string, string> = {}) {
  const b = await bothRepos(options);
  closing.push(b);
  b.second.github.gain(main);
  await b.sync();
  await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
  expect(await b.approve(SECOND)).toMatchObject({ status: 200 });
  return b;
}
/** What a reviewer says of each look in turn, a function being called; ship after the last. */
const inTurn = (...answers: ((input: ReviewInput) => unknown)[]) => {
  let asked = 0;
  return (input: ReviewInput) => (answers[asked++] ?? (() => answer("ship")))(input);
};

it("a review goes on through the other repo's looks, and again after a restart", FLOW, async () => {
  const looks = looksOf(Reviews);
  const [first, again] = [hanging(), hanging()];
  const b = await atWork({ review: inTurn(first.hang, again.hang) });
  const open = () => b.inStore((s) => s.openReviews().map(({ repo, number }) => [repo, number]));
  await first.reviewing;
  await looks();
  expect([open(), b.seen.length]).toEqual([[[SECOND, TICKET]], 1]);

  await b.restart();
  await again.reviewing;
  await looks();
  expect([open(), b.seen.length]).toEqual([[[SECOND, TICKET]], 2]);

  // What the restarts cut off counts for nothing: the next one ships it, and it goes in.
  await b.restart();
  await expect.poll(() => b.state(SECOND), SOON).toBe("merged");
  expect(b.seen.map(({ pr }) => [pr.repo, pr.number])).toEqual(Array(3).fill([SECOND, PR]));
  expect(b.inStore((s) => s.failedTries(SECOND, TICKET))).toBe(0);
});

it(
  "a planted check goes on through the other repo's looks, and one a quit cut off is no miss",
  FLOW,
  async () => {
    const looks = looksOf(Plants);
    const plant = hanging();
    const review = inTurn(() => answer("ship"), plant.hang);
    const b = await atWork({ review, settings: `${ON}auto_merge=on\nplanted_every=1\n` }, TESTED);
    const open = () => b.inStore((s) => s.openPlants().map(({ repo }) => repo));
    const ends = (repo: string) => b.inStore((s) => s.plantOutcomes(repo, 10));
    await plant.reviewing;
    await looks();
    expect([open(), b.seen.length, ends(SECOND)]).toEqual([[SECOND], 2, []]);
    // As with iStack's own: it says nothing of the check, and the next one comes after the next real one.
    await b.restart();
    await looks();
    expect([open(), b.seen.length, ends(SECOND), ends(OWN)]).toEqual([[], 2, ["unknown"], []]);
  },
);
