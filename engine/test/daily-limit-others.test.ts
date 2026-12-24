// What else the daily money limit holds up, or doesn't while it is off: reviews and Alfred; and the limit
// a catch-up report gives. Runs are in daily-limit.test.ts.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld, REPO } from "../../test-support/alfred-world.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { answer, openedWorld } from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import { claimReview } from "../src/conductor/verdict.ts";

const FLOW = { timeout: 60_000 };
const OFF = "daily_limit=off\n";
const isoNow = () => new Date().toISOString();

let close = async () => {};
afterEach(() => close());

/** A ticket in review, whose run cost $2, on a day that may cost `cap`. */
async function reviewing(cap: number) {
  const { w, seen } = await openedWorld([answer("ship")]);
  close = () => w.close();
  const registry = await readFile(w.file("agents.yaml"), "utf8");
  await writeFile(
    w.file("agents.yaml"),
    registry.replace("daily_cap_usd: 200", `daily_cap_usd: ${cap}`),
  );
  const wait = async () => (await w.shown()).in_review.at(-1)?.review_wait;
  return { w, seen, wait };
}

describe("a review", FLOW, () => {
  it("waits at the limit, saying what for and until when, and goes once the limit is off", async () => {
    const { w, seen, wait } = await reviewing(6);
    await w.review();
    expect(seen).toHaveLength(0);
    expect(await wait()).toBe(
      "its $5 budget would pass today's money limit: the daily cap is $6; it starts when there is room, or tomorrow",
    );
    await writeFile(w.file("settings"), OFF);
    await w.review();
    expect(seen).toHaveLength(1);
    expect(await wait()).toBeNull();
    expect(w.ticket().state).toBe("in_review");
  });

  it("isn't told of tomorrow when its budget is more than a whole day", async () => {
    const { w, wait } = await reviewing(4);
    await w.review();
    expect(await wait()).toContain("it can't start while the limit is on");
  });
});

describe("Alfred", FLOW, () => {
  let a: AlfredWorld;
  const ask = async (settings: string, spend: () => void) => {
    spend();
    await writeFile(a.file("settings"), settings);
    return a.call(ROUTES.alfredSend, { text: "a thing" });
  };

  it("answers with the limit off, whatever today has cost", async () => {
    a = await alfredWorld([{ answer: { question: { text: "Which?", choices: [] } } }]);
    close = () => a.close();
    const spend = () => a.store((store) => void store.startAlfredRun("earlier", 500, isoNow()));
    expect((await ask("", spend)).status).toBe(409);
    expect((await ask(OFF, () => {})).status).toBe(200);
  });

  it("is told what is only set aside for work going on", async () => {
    a = await alfredWorld([]);
    close = () => a.close();
    const spend = () =>
      a.store((store) => {
        seedInReview(store, REPO, a.w.dir, 7, "One");
        const review = { ...seededReview(REPO, 7, "a".repeat(40)), started_at: isoNow() };
        claimReview(store, review, { usd: 199, cap: null }, new Date());
      });
    expect((await ask("", spend)).body.error).toBe(
      "$199.00 of today's $200.00 limit is spent or set aside for work going on, and Alfred may need $3.00: try again once some of it ends, or tomorrow",
    );
  });
});

describe("the catch-up report", FLOW, () => {
  it("names no daily limit while it is off", async () => {
    const m: MergeWorld = await mergeWorld();
    close = () => m.close();
    expect((await m.catchUp()).spent.daily_limit_usd).toBe(200);
    await writeFile(m.w.file("settings"), OFF);
    expect(await m.catchUp()).toMatchObject({ spent: { daily_limit_usd: null }, stale: null });
  });
});
