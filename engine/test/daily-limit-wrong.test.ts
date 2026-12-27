// While iStack can't tell what work costs, or its limit in agents.yaml can't be read, no run goes past the
// daily limit unseen: nothing new starts, what is going goes by the last limit that could be read or pauses,
// and the user is told what to put right.
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  type LimitWorld,
  limitWorld,
  message,
  wait,
  working,
} from "../../test-support/limit-world.ts";
import { answer, openedWorld } from "../../test-support/review-world.ts";
import { isReached } from "../src/conductor/check-limit.ts";
import { limitTrouble } from "../src/conductor/dispatch.ts";
import { keptPrices, loadPrices, parsePrices } from "../src/ledger/prices.ts";
import { parseRunLimits } from "../src/registry.ts";

const RUNS = { timeout: 60_000 };
const PRICES = join(import.meta.dirname, "../../.istack/prices.yaml");
let close = async () => {};
let logged: ReturnType<typeof vi.spyOn>;
afterEach(async () => {
  await close();
  logged?.mockRestore();
});

async function world(making: Promise<LimitWorld>) {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const w = await making;
  close = () => w.close();
  return w;
}
const waits = async (w: LimitWorld) => (await w.shown()).start;

describe("while the price table can't be read", RUNS, () => {
  /** That world, whose price table is in a file, which isn't there yet. */
  async function unpriced(w: LimitWorld) {
    const file = w.file("prices.yaml");
    Object.assign(w.runner.deps, { prices: keptPrices(() => loadPrices(file)) });
    return () => copyFile(PRICES, file);
  }

  it("nothing starts, and the ticket says why; it starts once that is put right", async () => {
    const w = await world(limitWorld("hangs"));
    const putRight = await unpriced(w);
    await w.look();
    expect(w.attempts()).toEqual([]);
    expect(await waits(w)).toMatchObject({
      state: "daily_limit",
      why: expect.stringMatching(
        /^iStack can't tell what work costs: ENOENT.*; it starts once that is put right$/,
      ),
    });
    expect(await limitTrouble(w.runner.deps)).toMatch(/^iStack can't tell what work costs: /);
    await putRight();
    await w.look();
    expect(await w.goesOn(1)).toBeDefined();
    expect(await limitTrouble(w.runner.deps)).toBeUndefined();
  });

  it("a run that is going pauses, and once it can be read goes on and is counted", async () => {
    const w = await world(working("hangs", "hangs"));
    const putRight = await unpriced(w);
    await w.ended("paused");
    await w.runner.idle();
    expect(w.last().reason).toMatch(/^iStack can't tell what work costs: /);
    expect([w.state(), w.failures()]).toEqual(["approved", 0]);
    await w.look();
    expect((await waits(w))?.why).toMatch(
      /^it is paused: iStack can't tell what work costs: .*; it goes on from there once that is put right$/,
    );
    await putRight();
    await w.look();
    await w.goesOn(2);
    await writeFile(await w.helper("one"), message("h1", 1_000_000));
    await expect.poll(() => w.last().usd, wait).toBeGreaterThan(20);
  });

  it("a review waits too, and says why", async () => {
    const { w, seen } = await openedWorld([answer("ship")]);
    close = () => w.close();
    Object.assign(w.runner.deps, { prices: () => Promise.reject(new Error("no table")) });
    expect(await isReached(w.runner.deps)).toBe(true); // which stops one that is going
    await w.review();
    expect(seen).toEqual([]);
    expect((await w.inReview())?.review_wait).toBe(
      "iStack can't tell what work costs: no table; it starts once that is put right",
    );
  });

  it("nothing waits for it while the limit is off", async () => {
    const w = await world(limitWorld("hangs"));
    await unpriced(w);
    await w.setLimit("off");
    await w.look();
    expect(await w.goesOn(1)).toBeDefined();
  });

  it("no table without a model in it is taken for one", () => {
    expect(() =>
      parsePrices("source: https://example.com\nchecked: 2026-12-01\nmodels:\n"),
    ).toThrow("names no model");
  });
});

describe("while agents.yaml is wrong", RUNS, () => {
  it.each([["lots"], [""], ["-5"]])("a run goes by the last limit there was: %j", async (text) => {
    const w = await world(working("hangs", "pr"));
    await w.limitIs("200"); // a file of its own, read as the run is looked at
    w.others(100);
    await expect.poll(() => limitTrouble(w.runner.deps)).toBeUndefined();
    const { registryFile } = w.runner.deps;
    await w.limitIs(text);
    expect(w.runner.deps.registryFile).toBe(registryFile);
    await expect.poll(() => w.log(1), wait).toContain("iStack can't read its limits: ");
    expect(w.last().outcome).toBe("running");
    w.others(100);
    await w.ended("paused");
    await w.runner.idle();
    expect(w.last().reason).toMatch(/^the daily limit is reached: /);
    await w.look();
    expect((await waits(w))?.state).toBe("retrying");
    expect(w.attempts()).toHaveLength(1);
    await w.limitIs("900");
    await w.look();
    await w.goesOn(2);
  });

  it("a run pauses when no limit was ever read, and its ticket goes on once one can be", async () => {
    const w = await world(working("hangs", "pr"));
    await w.limitIs("lots", "never-read.yaml");
    await w.ended("paused");
    await w.runner.idle();
    expect(w.last().reason).toMatch(/^iStack can't read its limits: .*daily_cap_usd/);
    expect(await limitTrouble(w.runner.deps)).toMatch(/^iStack can't read its limits: /);
    await w.limitIs("900", "never-read.yaml");
    await w.look(); // the ticket moves on now, as nothing said before how many tries it has
    await expect.poll(() => w.state()).toBe("approved");
    await w.look();
    await w.goesOn(2);
  });

  it("a run that went quiet is still stopped", async () => {
    const w = await world(limitWorld("hangs"));
    const engine = w.another(25);
    await w.look(engine.starts);
    await w.limitIs("lots");
    Object.assign(engine.runner.deps, { registryFile: w.runner.deps.registryFile });
    await w.setLimit("off");
    await w.ended("quiet");
  });

  it("one whose usage can't be counted is still stopped at the limit", async () => {
    const w = await world(limitWorld("hangs"));
    const { deps } = w.runner;
    const [own] = (await import("../src/conductor/workers.ts")).WORKERS;
    if (!own) throw new Error("no adapter");
    const run: typeof own.run = (context) =>
      Object.assign(own.run(context), { look: () => Promise.reject(new Error("no transcript")) });
    Object.assign(deps, { adapters: [{ ...own, run }] });
    await w.look();
    await w.goesOn(1);
    w.others(200);
    await w.ended("paused");
  });
});

describe("a limit of 0", RUNS, () => {
  it("is one: nothing may run", async () => {
    const budgets = "budgets:\n  daily_cap_usd: 0\n  max_failed_attempts: 2\n";
    expect(parseRunLimits(`${budgets}agents:\n  a:\n    concurrency: 1\n`).daily_cap_usd).toBe(0);
    const w = await world(limitWorld("hangs"));
    await w.limitIs("0");
    await w.look();
    expect(w.attempts()).toEqual([]);
    expect(await waits(w)).toMatchObject({
      why: "the daily limit is $0, so nothing may run; it can't start before you raise today's limit or switch the limit off in the settings",
    });
  });

  it("pauses what is going until the limit is raised", async () => {
    const w = await world(working("hangs", "hangs"));
    await w.limitIs("0");
    await w.ended("paused");
    await w.runner.idle();
    expect(w.last().reason).toBe("the daily limit is $0, so nothing may run");
    for (let day = 0; day < 8; day++) {
      w.pass(24 * 3_600_000);
      await w.look();
    }
    expect(w.attempts()).toHaveLength(1);
    expect((await waits(w))?.why).toMatch(
      /^it is paused: the daily limit is \$0, so nothing may run; .*; it goes on from there as soon as you raise today's limit or switch the limit off in the settings$/,
    );
    await w.limitIs("200");
    await w.look();
    await w.goesOn(2);
    expect(w.read((store) => store.failedAttempts(KEY.repo, KEY.number))).toBe(0);
  });
});
