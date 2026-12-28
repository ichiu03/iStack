// A check that is going when the daily limit is reached can't be paused halfway: it is stopped, what it cost
// counts, and it is done again from its start when there is room, with no round of fixes, failure or stop used.
import { writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { onPlant, type PlantedWorld, plantedWorld } from "../../test-support/planted-world.ts";
import { answer, openedWorld, type World } from "../../test-support/review-world.ts";
import { isReached } from "../src/conductor/check-limit.ts";
import type { ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
let close = async () => {};
afterEach(() => close());

/** Other work of now costs `usd`. */
const others = (w: World, usd: number, now = new Date()) =>
  w.inStore((store) => {
    const at = now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
  });

/** A check that has cost $0.50, then goes on until it is stopped; `then` is what happens meanwhile. */
const goesOn = (then: () => void) => {
  const signals: AbortSignal[] = [];
  const check = ({ spent, signal }: ReviewInput) => {
    signals.push(signal);
    spent?.(0.5);
    then();
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")));
    });
  };
  return { check, signals };
};

describe("at the daily limit", FLOW, () => {
  it("a review is stopped and done again once there is room, with nothing used up", async () => {
    let w: World | undefined;
    const { check, signals } = goesOn(() => w && others(w, 200));
    const opened = await openedWorld([check, answer("ship")]);
    w = opened.w;
    close = () => opened.w.close();
    await opened.w.review(); // it ends by itself, stopped
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    const review = { ...w.key, head: w.github.head };
    expect(w.inStore((store) => store.review(review))).toMatchObject({
      ...{ verdict: null, failures: 0, stops: 0, usd: 0.5 },
    });
    expect(w.ticket().state).toBe("in_review");
    expect(w.github.comments).toEqual([]);
    await w.review();
    expect(opened.seen).toHaveLength(1);
    expect((await w.inReview())?.review_wait).toContain("the daily limit of $200 is reached");
    await writeFile(w.file("settings"), "daily_limit=off\n");
    await w.review();
    expect(opened.seen).toHaveLength(2);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship" });
    expect(w.spent()).toBeCloseTo(2 + 200 + 0.5 + 1);
  });

  it("one stopped two days in a row is the user's, and isn't started again each day", async () => {
    let w: World | undefined;
    const clock = { now: new Date(2026, 11, 21, 12) };
    const { check, signals } = goesOn(() => w && others(w, 200, clock.now));
    const opened = await openedWorld([check, check, check, answer("ship")], {
      now: () => clock.now,
    });
    w = opened.w;
    close = () => opened.w.close();
    const day = async (days: number) => {
      clock.now = new Date(clock.now.getTime() + days * 24 * 3_600_000);
      await opened.w.review();
      return w?.ticket().state;
    };
    expect(await day(0)).toBe("in_review");
    expect(await day(2)).toBe("in_review"); // not the day after, so it was only a dear day
    expect(await day(1)).toBe("needs_user");
    const why =
      /^the check of PR #\d+ doesn't fit in a day: .* switch the limit off in the settings/;
    expect(w.ticket().route?.reason).toMatch(why);
    await day(1);
    expect(signals).toHaveLength(3);
    // The user's Review again starts it once more, and begins the count anew.
    await writeFile(w.file("settings"), "daily_limit=off\n");
    await w.reviewAgain();
    await w.review();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship" });
  });

  it("what red CI says goes to its agent all the same, as that costs nothing", async () => {
    const { w } = await openedWorld([]);
    close = () => w.close();
    w.github.ci = "red";
    others(w, 200);
    await w.review();
    const review = { ...w.key, head: w.github.head };
    expect(w.inStore((store) => store.review(review))).toMatchObject({ verdict: "fix", usd: 0 });
    expect(w.ticket().state).toBe("approved");
  });

  it("none is stopped while the limit is switched off", async () => {
    const { w } = await openedWorld([]);
    close = () => w.close();
    expect(await isReached(w.runner.deps)).toBe(false);
    others(w, 198); // beside the run's $2
    expect(await isReached(w.runner.deps)).toBe(true);
    await writeFile(w.file("settings"), "daily_limit=off\n");
    expect(await isReached(w.runner.deps)).toBe(false);
  });

  it("none is stopped either when it is switched off as a look has just read it", async () => {
    const { w } = await openedWorld([]);
    close = () => w.close();
    others(w, 900);
    const now = () => {
      writeFileSync(w.file("settings"), "daily_limit=off\n");
      return new Date();
    };
    expect(await isReached({ ...w.runner.deps, now })).toBe(false);
  });

  it("a planted check is stopped too, and counts at what was seen of it", async () => {
    let p: PlantedWorld | undefined;
    const { check, signals } = goesOn(() => p && others(p.w, 200, p.now()));
    p = await plantedWorld([check, onPlant("fix")]);
    const world = p;
    close = () => world.close();
    await p.plant();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(p.rows()).toMatchObject([
      { outcome: "unknown", usd: 0.5, said: expect.stringContaining("the daily limit") },
    ]);
  });
});
