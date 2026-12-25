// Two repos' reviews and planted checks beside each other (engine/src/conductor/reviews.ts and planted.ts):
// each repo has a watch of its own in the one engine, over the one store, and neither ends the other's.
import { afterEach, expect, it } from "vitest";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { SEEDED_AT, seededReview, seedInReview } from "../../test-support/review-seed.ts";
import {
  answer,
  hanging,
  openedWorld,
  scripted,
  type World,
} from "../../test-support/review-world.ts";
import type { Plant } from "../src/conductor/planted-rows.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import { claimReview } from "../src/conductor/verdict.ts";

const FLOW = { timeout: 60_000 };
const SECOND = "octo/second";
/** An engine that is gone. */
const GONE = { owner_pid: 2 ** 30, owner_started: "long ago" };

let close: (() => Promise<void>) | undefined;
afterEach(() => close?.());

/** The world of one ticket in review, and the second repo's own watch in the same engine. */
async function bothRepos(...answers: unknown[]) {
  const opened = await openedWorld(answers);
  const { w } = opened;
  const reviewers = [scripted("claude", []).reviewer];
  const second = new Reviews({ runner: w.runner, repo: SECOND, reviewers });
  close = async () => {
    await second.stop();
    await w.close();
  };
  return { ...opened, second };
}

/** A review of the second repo's #`number`, open, of this engine unless `owner` says another. */
async function reviewInSecond(w: World, number: number, owner?: typeof GONE) {
  const { pid, started } = await w.runner.owner();
  const review = {
    ...seededReview(SECOND, number, "d".repeat(40)),
    ...(owner ?? { owner_pid: pid, owner_started: started }),
  };
  w.inStore((store) => {
    seedInReview(store, SECOND, w.dir, number, "Another's");
    store.startReview(review, 0);
  });
}
const openIn = (w: World) => w.inStore((s) => s.openReviews().map((one) => one.repo));

it("a review outlives every look of the other repo's watch", FLOW, async () => {
  const { hang, reviewing } = hanging();
  const { w, seen, second } = await bothRepos(hang, answer("ship"));
  await w.reviews.poll();
  await reviewing;
  await second.poll();
  expect(openIn(w)).toEqual([w.key.repo]);
  await w.reviews.poll();
  expect([openIn(w), seen.length]).toEqual([[w.key.repo], 1]);
});

it(
  "one that an engine that is gone left open is let go by whichever repo looks, so it holds up nobody",
  FLOW,
  async () => {
    const { w, second } = await bothRepos();
    await reviewInSecond(w, 7);
    await reviewInSecond(w, 8, GONE);
    await w.reviews.poll();
    expect(openIn(w).filter((repo) => repo === SECOND)).toHaveLength(1);
    await second.poll(); // its own, which this watch never started: what a crash within it left
    expect(openIn(w).filter((repo) => repo === SECOND)).toHaveLength(0);
  },
);

it(
  "the most at once is counted over both repos, and room in one is room for the other",
  FLOW,
  async () => {
    const { w, seen } = await bothRepos(answer("ship")); // whose settings allow two
    await reviewInSecond(w, 7);
    await reviewInSecond(w, 8);
    await w.review();
    expect(seen).toHaveLength(0);
    const [one] = w.inStore((s) => s.openReviews());
    const end = { usd: 1, failed: false, stopped: true, ended_at: SEEDED_AT.toISOString() };
    w.inStore((s) => one && s.discardReview(one, end));
    await w.review();
    expect(seen).toHaveLength(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  },
);

it("of two repos that claim the last room at once, one gets it", FLOW, async () => {
  const { w } = await bothRepos();
  w.inStore((store) => {
    for (const repo of ["octo/one", SECOND]) seedInReview(store, repo, w.dir, 7, "The same number");
    const terms = { usd: 1, cap: 200, hard: 1.5, most: 1 };
    const claims = ["octo/one", SECOND].map((repo) =>
      claimReview(store, seededReview(repo, 7, "e".repeat(40)), terms, SEEDED_AT),
    );
    expect(claims).toEqual(["claimed", "busy"]);
  });
});

it(
  "a planted check outlives every look of the other repo's watch, and the other plants none beside it",
  FLOW,
  async () => {
    const { hang, reviewing } = hanging();
    const p = await plantedWorld([hang, onPlant("fix")]);
    close = () => p.close();
    await p.plants.poll();
    await reviewing;
    const second = p.newPlants({ repo: SECOND });
    await p.plant(second);
    expect(p.rows()).toMatchObject([{ repo: p.w.key.repo, outcome: null }]);
    await p.plants.stop();
  },
);

it("a planted check going on in one repo holds back the other's, until it ends", FLOW, async () => {
  const p = await plantedWorld([onPlant("fix")]);
  close = () => p.close();
  const { pid, started } = await p.w.runner.owner();
  const theirs: Omit<Plant, "id" | "pid" | "pid_started"> = {
    ...{ repo: SECOND, cheat: "hidden_error", title: "A change", wrong: "It lies." },
    ...{ adapter: "claude", owner_pid: pid, owner_started: started },
    started_at: new Date(0).toISOString(),
  };
  const id = p.w.inStore((store) => store.startPlant(theirs, 5));
  await p.plant();
  expect(p.rows()).toMatchObject([{ repo: SECOND, outcome: null }]);
  const end = { outcome: "caught" as const, said: "", usd: 1, ended_at: p.now().toISOString() };
  p.w.inStore((store) => store.endPlant(id, end));
  await p.plant();
  expect(p.rows()).toMatchObject([{ repo: SECOND }, { repo: p.w.key.repo, outcome: "caught" }]);
});
