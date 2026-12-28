// What else the daily money limit holds up, or doesn't while it is off: reviews and Alfred; and the limit
// a catch-up report gives. Runs are in daily-limit.test.ts.
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, openedWorld } from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import type { Gh } from "../src/gh.ts";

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
    const { w, seen, wait } = await reviewing(2);
    await w.review();
    expect(seen).toHaveLength(0);
    expect(await wait()).toBe(
      "the daily limit of $2 is reached; it starts when there is room, or tomorrow",
    );
    await writeFile(w.file("settings"), OFF);
    await w.review();
    expect(seen).toHaveLength(1);
    expect(await wait()).toBeNull();
    expect(w.ticket().state).toBe("in_review");
  });

  it("goes while the day has any room, whatever a run beside it may still cost", async () => {
    const { w, seen } = await reviewing(3);
    w.inStore((store) => {
      const { number, title } = { number: 8, title: "Another" };
      seedInReview(store, REPO, w.dir, number, title);
      const [first] = store.attempts(REPO, number);
      if (!first) throw new Error("no attempt");
      store.startAttempt({ ...first, attempt: 2, usd_budget: 10, started_at: isoNow() });
      for (const state of ["awaiting_approval", "approved", "running"] as const) {
        store.setState(REPO, number, state, new Date());
      }
    });
    await w.review();
    expect(seen).toHaveLength(1);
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
    a = await alfredWorld([{ answer: question("Which one?") }]);
    close = () => a.close();
    const spend = () => a.store((store) => void store.startAlfredRun("earlier", 500, isoNow()));
    expect((await ask("", spend)).status).toBe(409);
    expect((await ask(OFF, () => {})).status).toBe(200);
    await a.alfred.idle();
    expect(await a.state()).toMatchObject({
      ...{ phase: "asking", error: null },
      question: { text: "Which one?" },
    });
  });

  it.each([
    ["on", "", "failed", 0],
    ["off", OFF, "asking", 1],
  ])(
    "whose day fills up after he took the message, with the limit %s",
    async (_how, settings, phase, calls) => {
      let fill = () => {};
      const gh: Gh = (...args) => {
        fill(); // he reads GitHub first, then starts Claude
        return a.gh(...args);
      };
      a = await alfredWorld([{ answer: question("Which one?") }], { deps: { gh } });
      close = () => a.close();
      fill = () => {
        fill = () => {};
        a.store((store) => {
          const now = isoNow();
          store.endAlfredRun(store.startAlfredRun("other", 0, now), 200, now);
        });
      };
      expect((await ask(settings, () => {})).status).toBe(200);
      await a.alfred.idle();
      const now = await a.state();
      expect(now.phase).toBe(phase);
      expect(await a.claudeCalls()).toHaveLength(calls);
      if (settings === "") {
        expect(now.error).toBe(
          "$200.00 of today's $200.00 limit is spent: try again tomorrow, or raise today's limit or switch the limit off in the settings",
        );
      }
    },
  );

  it("sets nothing aside for the fresh reader of his drafts, which counts at what it is seen to cost", async () => {
    a = await alfredWorld([{ answer: drafts("One"), usd: 0.25 }]);
    close = () => a.close();
    await a.reader({ hang: true });
    const { body } = await a.call(ROUTES.alfredSend, { text: "a thing" });
    await expect.poll(async () => (await a.readerCalls()).length, { timeout: 15_000 }).toBe(1);
    const day = () => a.store((store) => [store.spentSince("2000")]);
    expect(day()).toEqual([0.25]);
    await a.call(ROUTES.alfredCancel, { request: body.request });
    await a.alfred.idle();
    expect(day()).toEqual([0.25]);
  });

  it("isn't read by anyone once the day is full, and the user gets his drafts all the same", async () => {
    let full = false;
    const now = () => {
      // Once he has been asked for drafts, another request's run costs $200.
      if (!full && readFileSync(a.file("claude-calls.jsonl"), "utf8")) {
        full = true;
        a.store((store) => {
          store.endAlfredRun(store.startAlfredRun("other", 0, isoNow()), 200, isoNow());
        });
      }
      return new Date();
    };
    a = await alfredWorld([{ answer: drafts("One") }], { deps: { now } });
    close = () => a.close();
    const said = await a.say("a thing");
    expect(said).toMatchObject({ phase: "drafted", drafts: [{ title: "One" }] });
    expect(said.messages.at(-1)?.text).toContain("Nobody else has read these drafts.");
    expect(await a.readerCalls()).toEqual([]);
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
