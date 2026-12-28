// A daily limit for today alone, which the user types beside the limit's switch: all that starts, goes on or is
// shown goes by it at once, whatever the usual one is, and from the next day the usual one counts again.
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alfredWorld, question } from "../../test-support/alfred-world.ts";
import { bothGoing, SOON } from "../../test-support/both-repos-world.ts";
import { working } from "../../test-support/limit-world.ts";
import { mergeWorld } from "../../test-support/merge-world.ts";
import { closeWorlds, part, ranWorld, WHOLE } from "../../test-support/piece-world.ts";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { OWN, SECOND } from "../../test-support/repo-pair.ts";
import { answer, openedWorld } from "../../test-support/review-world.ts";
import { roughWorld } from "../../test-support/rough-world.ts";
import { docsWorld, type StartsWorld } from "../../test-support/starts-world.ts";
import { type DailyLimitSetting, ROUTES, UNDO_MS } from "../src/api.ts";
import { pressFor } from "../src/conductor/catch-up-picks.ts";
import { dateOf } from "../src/conductor/day-spend.ts";
import { moneyWords } from "../src/conductor/dispatch.ts";
import type { ReviewInput } from "../src/review/port.ts";
import { writeLimitOfDay } from "../src/settings.ts";

// As it is in every copy of iStack that is being checked (clone.ts): nothing here may need the real list.
vi.mock("../src/review/planted-changes.ts", () => ({ PLANTED_CHANGES: [] }));

const REPO = "owner/repo";
const FLOW = { timeout: 60_000 };
const DAY = 24 * 3_600_000;
const LIFT = "raise today's limit or switch the limit off in the settings";

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});
async function open<T extends { close(): Promise<unknown> }>(opening: Promise<T>): Promise<T> {
  const world = await opening;
  close = () => world.close();
  return world;
}

/** What the user made the limit for the day `now` is in, as the window's box saves it. */
const forToday = (w: { file(name: string): string }, usd: number | null, now = new Date()) =>
  writeLimitOfDay(w.file("settings"), dateOf(now), usd);

describe("typed in the window", () => {
  let w: StartsWorld;
  const put = (today: unknown) => w.send("PUT", ROUTES.dailyLimit, { today });
  const setting = () => w.get<DailyLimitSetting>(ROUTES.dailyLimit);
  const saved = () => readFile(w.file("settings"), "utf8").catch(() => "");
  const startedRuns = () => w.runs.map(({ context }) => context.attempt.number);

  /** Today has cost `usd`, in the run of #7, and #8 has its yes. */
  async function spent(usd: number) {
    w = await open(docsWorld(7, 8, 9));
    await w.start(7);
    await w.end(7);
    w.inStore((s) => s.setAttemptUsd({ repo: REPO, number: 7, attempt: 1 }, usd));
    await w.approve(8);
    w.pass(UNDO_MS);
    await w.poll();
  }

  it("a higher one starts what waits by itself, and new work goes by it", async () => {
    await spent(250);
    expect(startedRuns()).toEqual([7]);
    const { status, body } = await put(" $300 ");
    expect(status).toBe(200);
    expect(body).toMatchObject({ daily_limit: "on", limit_usd: 300, usual_usd: 200 });
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
    expect((await w.board()).daily_limit).toMatchObject({ limit_usd: 300, today_usd: 250 });
    w.inStore((s) => s.setAttemptUsd({ repo: REPO, number: 8, attempt: 1 }, 50));
    await w.approve(9);
    w.pass(UNDO_MS);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
    expect((await w.shown(9)).start?.why).toBe(
      "$300.00 is spent today and the daily limit is $300; it starts tomorrow",
    );
    expect((await w.run(9)).body.error).toContain("the daily cap is $300");
  });

  it("holds after a restart the same day, and the next day the usual one counts again", async () => {
    await spent(250);
    await put("300");
    await w.poll(w.newEngine().starts);
    expect(startedRuns()).toEqual([7, 8]);
    w.pass(DAY);
    expect(await setting()).not.toHaveProperty("usual_usd");
    expect(await setting()).toMatchObject({ limit_usd: 200 });
  });

  it("is taken back the same day, by the user's press or by typing the usual one", async () => {
    await spent(150);
    for (const usual of [null, "200"]) {
      expect((await put("100")).body).toMatchObject({ limit_usd: 100, usual_usd: 200 });
      const { body } = await put(usual);
      expect(body.limit_usd).toBe(200);
      expect(body).not.toHaveProperty("usual_usd");
    }
  });

  it("a lower one than is spent stops new work until tomorrow, and says so", async () => {
    w = await open(docsWorld(7));
    w.inStore((s) => s.startAlfredRun("other", 150, w.clock.now.toISOString()));
    expect((await put("100")).status).toBe(200);
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.poll();
    expect(startedRuns()).toEqual([]);
    expect((await w.shown(7)).start).toMatchObject({
      state: "daily_limit",
      why: "$150.00 is spent today and the daily limit is $100; it starts tomorrow",
    });
  });

  it("of $0 is one too: nothing may run today, and it starts tomorrow", async () => {
    w = await open(docsWorld(7));
    await put("0");
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.poll();
    expect((await w.shown(7)).start?.why).toBe(
      "the daily limit is $0, so nothing may run; it starts tomorrow",
    );
    w.pass(DAY);
    await w.poll();
    expect(startedRuns()).toEqual([7]);
  });

  it.each(["", "a lot", "-5", "1001", "30,5", "1e2", {}, true])(
    "is refused in plain words, and changes nothing: %j",
    async (typed) => {
      w = await open(docsWorld(7));
      await put("250");
      const before = await saved();
      expect(await put(typed)).toEqual({
        status: 400,
        body: {
          error: "today's limit has to be a whole number of dollars from 0 to 1000, such as 300",
        },
      });
      expect(await saved()).toBe(before);
    },
  );

  it("leaves the switch and every other line as they were, and a line that says nothing is no limit", async () => {
    w = await open(docsWorld(7));
    await writeFile(w.file("settings"), "daily_limit=off\nvoice=on\n");
    expect((await put("300")).body).toMatchObject({ daily_limit: "off", limit_usd: 300 });
    expect(await saved()).toMatch(/^daily_limit=off\nvoice=on\nlimit_today=2026-12-21 300\n$/);
    for (const line of ["300", `${dateOf(w.clock.now)} lots`, "2020-01-01 300", "lots 300", ""]) {
      await writeFile(w.file("settings"), `limit_today=${line}\n`);
      expect(await setting()).toMatchObject({ daily_limit: "on", limit_usd: 200 });
    }
  });
});

describe("while this Mac's time zone changes", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  /** An engine with `today` given to the day it was `set`, in New York, and what the limit is `later`, in Los Angeles. */
  async function west(set: string, today = "0") {
    process.env.TZ = "America/New_York";
    const w = await open(docsWorld(7));
    w.clock.now = new Date(set);
    await w.send("PUT", ROUTES.dailyLimit, { today });
    process.env.TZ = "America/Los_Angeles";
    return async (later: string) => {
      w.clock.now = new Date(later);
      return (await w.get<DailyLimitSetting>(ROUTES.dailyLimit)).limit_usd;
    };
  }

  it("it holds for that date, to its end where the Mac is then", async () => {
    const limit = await west("2026-12-21T15:00:00Z");
    expect(await limit("2026-12-21T15:01:00Z")).toBe(0);
    expect(await limit("2026-12-22T07:59:00Z")).toBe(0);
    expect(await limit("2026-12-22T08:00:00Z")).toBe(200);
  });

  it("isn't lost when the clock goes back to the day before", async () => {
    const limit = await west("2026-12-22T05:30:00Z");
    expect(await limit("2026-12-22T05:31:00Z")).toBe(0);
    expect(await limit("2026-12-23T07:59:00Z")).toBe(0);
    expect(await limit("2026-12-23T08:00:00Z")).toBe(200);
  });

  it("a higher one counts on no day but its own, and one set for a day far ahead never before it", async () => {
    const higher = await west("2026-12-22T05:30:00Z", "1000");
    expect(await higher("2026-12-22T05:31:00Z")).toBe(200);
    expect(await higher("2026-12-22T15:00:00Z")).toBe(1000);
    // As with a clock that was two months ahead.
    const lower = await west("2027-02-20T15:00:00Z");
    expect(await lower("2026-12-22T15:00:00Z")).toBe(200);
  });
});

/** A check that `lower` stops, as the user makes the limit less while it goes. */
const stoppedBy =
  (lower: () => Promise<void>) =>
  async ({ signal, spent }: ReviewInput) => {
    spent?.(0.5);
    await lower();
    await once(signal, "abort");
    throw new Error("stopped");
  };

describe(
  "a check the user's own lower limit stopped two days in a row isn't his for that",
  FLOW,
  () => {
    const clock = { now: new Date(2026, 11, 21, 12) };

    it("a review", async () => {
      const amounts = [1, 0];
      const lowers = stoppedBy(() => forToday(w, amounts.shift() ?? 0, clock.now));
      const now = () => clock.now;
      const { w, seen } = await openedWorld([lowers, lowers, answer("ship")], { now });
      close = () => w.close();
      for (const day of [1, 2]) {
        await w.review();
        expect([seen.length, w.ticket().state]).toEqual([day, "in_review"]);
        if (day === 1) clock.now = new Date(clock.now.getTime() + DAY);
      }
      await forToday(w, 500, clock.now);
      await w.review();
      expect((await w.inReview())?.review).toMatchObject({ verdict: "ship" });
    });

    it("the check of a small pull request", async () => {
      close = closeWorlds;
      const w = await ranWorld([`${part(1)}${WHOLE}`]);
      const as = w.reviewer.review;
      await w.look();
      const lowers = stoppedBy(() => forToday(w, 0, w.clock.now));
      let stops = 0;
      w.reviewer.review = async (input) => {
        stops++;
        return lowers(input);
      };
      for (const day of [1, 2]) {
        await w.look();
        expect([stops, w.state()]).toEqual([day, "approved"]);
        w.pass(DAY);
      }
      w.reviewer.review = as;
      await w.look();
      expect(w.pieces()).toEqual(["1 landed"]);
    });
  },
);

describe("goes for", FLOW, () => {
  it("a run that is paused: it goes on by itself once today's is raised, and is told it can", async () => {
    const w = await open(working("hangs", "hangs"));
    w.others(200);
    await w.ended("paused");
    await w.runner.idle();
    await w.look();
    expect((await w.shown()).start?.why).toContain(`after midnight, or as soon as you ${LIFT}`);
    await forToday(w, 300, w.clock.now);
    await w.look();
    await w.goesOn(2);
  });

  it("a run at work: a lower one pauses it, and so does $0 until the next day", async () => {
    const w = await open(working("hangs"));
    await forToday(w, 0, w.clock.now);
    await w.ended("paused");
    await w.runner.idle();
    expect(w.last().reason).toBe("the daily limit is $0, so nothing may run");
    expect((await w.shown()).start?.why).toContain(`after midnight, or as soon as you ${LIFT}`);
  });

  it("a check: it waits for today's, one that is going stops at it, and it is done once there is room", async () => {
    let lower = async () => {};
    const goes = stoppedBy(() => lower());
    const { w, seen } = await openedWorld([goes, answer("ship")]); // its run cost $2
    close = () => w.close();
    const wait = async () => (await w.inReview())?.review_wait;
    await forToday(w, 0);
    await w.review();
    expect(await wait()).toBe(
      `the daily limit is $0, so nothing may run; it starts tomorrow, or once you ${LIFT}`,
    );
    await forToday(w, 1);
    await w.review();
    expect(await wait()).toContain("the daily limit of $1 is reached");
    expect(seen).toHaveLength(0);
    await forToday(w, 3);
    lower = () => forToday(w, 1);
    await w.review(); // it ends by itself, stopped
    expect([seen.length, (await w.inReview())?.review?.verdict ?? null]).toEqual([1, null]);
    await forToday(w, 9);
    await w.review();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship" });
  });

  it("a planted check", async () => {
    const p = await open(plantedWorld([onPlant("fix")]));
    await forToday(p.w, 1, p.now());
    await p.plant();
    expect(p.rows()).toEqual([]);
    await forToday(p.w, null);
    await p.plant();
    expect(p.rows()).toMatchObject([{ outcome: "caught" }]);
  });

  it("Alfred's answer: he says what the user can do, and answers once today's is raised", async () => {
    const a = await open(alfredWorld([{ answer: question("Which one?") }]));
    a.store((s) => void s.startAlfredRun("earlier", 250, new Date().toISOString()));
    const ask = () => a.call(ROUTES.alfredSend, { text: "a thing" });
    expect((await ask()).body.error).toBe(
      `$250.00 of today's $200.00 limit is spent: try again tomorrow, or ${LIFT}`,
    );
    await forToday(a, 0);
    expect((await ask()).body.error).toBe(
      `the daily limit is $0, so nothing may run: try again tomorrow, or ${LIFT}`,
    );
    await forToday(a, 300);
    expect((await ask()).status).toBe(200);
    await a.alfred.idle();
    expect(await a.state()).toMatchObject({ phase: "asking", error: null });
  });

  it("what he makes by himself, by the day the engine is in", async () => {
    const x = await open(roughWorld());
    x.later(3 * DAY);
    x.spend(250);
    await x.ask();
    expect(await x.look()).toMatchObject([{ state: "waiting" }]);
    await forToday(x, 300, x.clock.now);
    expect(await x.look()).toMatchObject([{ state: "done" }]);
  });

  it("each repo there is, whichever it was set in", { timeout: 120_000 }, async () => {
    const b = await open(bothGoing({ held: true }));
    const states = () => [OWN, SECOND].map((repo) => b.state(repo));
    await expect.poll(states, SOON).toEqual(["awaiting_approval", "awaiting_approval"]);
    b.inStore((s) => s.startAlfredRun("earlier", 250, b.now().toISOString()));
    for (const repo of [OWN, SECOND]) await b.approve(repo);
    for (const repo of [OWN, SECOND])
      await expect.poll(async () => (await b.shown(repo))?.start?.state, SOON).toBe("daily_limit");
    const { body } = await b.ask("PUT", ROUTES.dailyLimit, { today: "300", repo: SECOND });
    expect(body).toMatchObject({ limit_usd: 300, usual_usd: 200 });
    await expect.poll(states, SOON).toEqual(["running", "running"]);
  });

  it("the report", async () => {
    const m = await open(mergeWorld());
    await forToday(m.w, 300, m.now());
    expect((await m.catchUp()).spent.daily_limit_usd).toBe(300);
  });
});

describe("what never fits", () => {
  it("is judged by tomorrow's limit, not by today's own", () => {
    const run = { usd: 37.5, spent: 0 };
    expect(moneyWords({ ...run, cap: 20, usual: 200 }).room).toBe("tomorrow");
    expect(moneyWords({ ...run, spent: 20, cap: 50, usual: 20 }).room).toBe("never");
  });

  it("has the settings to press, in a report from before too", () => {
    const press = (pick: string) =>
      pressFor({ for: "limit", what: "", recommended: { pick, why: "" } } as never);
    expect(press("Switch off the daily limit in the settings.")).toBe("settings");
    expect(press("Raise today's limit or switch the limit off in the settings.")).toBe("settings");
  });
});
