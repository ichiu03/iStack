// The daily money limit: a run sets its whole budget aside as it starts, so runs that start at once can't
// pass the limit between them; the user may switch the limit off; and what it holds up says so. In
// startsWorld the limit is $200, and a run of these tickets may cost $15: $10 × `hard_multiplier`.
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, REGISTRY } from "../../test-support/worker-fake.ts";
import { type Board, type DailyLimitSetting, ROUTES, UNDO_MS } from "../src/api.ts";
import { moneyWords } from "../src/conductor/dispatch.ts";
import { claimReview } from "../src/conductor/verdict.ts";
import { parseCostKind } from "../src/registry.ts";
import { readDailyLimit } from "../src/settings.ts";

const REPO = "owner/repo";
const MINUTE = 60_000;

let w: StartsWorld;
beforeEach(async () => {
  w = await startsWorld(...[7, 8, 9, 10].map((number) => issue(number, DOCS_TICKET)));
});
afterEach(async () => {
  vi.useRealTimers();
  await w.close();
});

const startedRuns = () => w.runs.map(({ context }) => context.attempt.number);
const costs = (number: number, usd: number) =>
  w.inStore((store) => store.setAttemptUsd({ repo: REPO, number, attempt: 1 }, usd));
const put = (daily_limit: unknown) => w.send("PUT", ROUTES.dailyLimit, { daily_limit });
const setting = () => w.get<DailyLimitSetting>(ROUTES.dailyLimit);

/** Approves the tickets, lets their undo time pass and looks at the starts once. */
async function start(...numbers: number[]) {
  for (const number of numbers) expect((await w.approve(number)).status).toBe(200);
  w.pass(UNDO_MS);
  await w.poll();
}

/** Today has cost `usd` already: #7's run, which has ended. */
async function spentAlready(usd: number) {
  await start(7);
  await w.end(7);
  costs(7, usd);
}

/** #8 waits for #9, as its issue says. GitHub's answers must be newer than the sync, by the real clock. */
async function eightWaitsForNine() {
  await w.close();
  const body = "### Goal\nDo it.\n\n### Waits for\n#9";
  const tickets = [7, 8, 9, 10].map((number) => issue(number, DOCS_TICKET));
  w = await startsWorld(...tickets.map((one) => (one.number === 8 ? { ...one, body } : one)));
  w.clock.now = new Date(2100, 0, 1, 12);
}

it("a ticket that waits for another sets nothing aside, and says that rather than the limit", async () => {
  const waits = "waiting for #9; it starts by itself once that has merged";
  await eightWaitsForNine();
  await spentAlready(175);
  await start(8);
  await w.poll();
  expect((await w.shown(8)).start).toMatchObject({ state: "ticket", why: waits });
  expect(await setting()).toMatchObject({ today_usd: 175, held_usd: 0 });
  await start(10); // so the $15 left are free for it
  await start(9);
  expect(startedRuns()).toEqual([7, 10]);
  expect((await w.shown(9)).start).toMatchObject({ state: "daily_limit" });
  expect((await w.shown(8)).start).toMatchObject({ state: "ticket", why: waits });
  const run = await w.run(8);
  expect(run.status).toBe(409);
  expect(run.body.error).toContain(waits);
  await w.end(10); // for $1
  await w.poll();
  await w.end(9);
  costs(9, 14);
  w.inStore((store) => store.setState(REPO, 9, "merged", w.clock.now));
  await w.poll();
  await w.poll();
  expect((await w.shown(8)).start).toMatchObject({ state: "daily_limit" }); // $190, and its $15
  expect(startedRuns()).toEqual([7, 10, 9]);
});

describe("with the limit on, a run sets its whole budget aside as it starts", () => {
  const NO_ROOM_YET =
    "$175.00 is spent today, $15.00 is set aside for work going on, and it may cost up to $15.00, which would pass the daily limit of $200; it starts when there is room, or tomorrow";

  it("so of two that start at once, the one that doesn't fit waits, saying so, until there is room", async () => {
    await spentAlready(175);
    await start(8, 9);
    expect(startedRuns()).toEqual([7, 8]);
    expect((await w.shown(9)).start).toMatchObject({ state: "daily_limit", why: NO_ROOM_YET });
    await w.end(8); // for $1, so the rest of its $15 is free again
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 9]);
  });

  it("also when two engines start them at the same moment", async () => {
    await spentAlready(175);
    for (const number of [8, 9]) await w.approve(number);
    w.pass(UNDO_MS);
    await Promise.all([w.poll(), w.poll(w.newEngine().starts)]);
    expect(startedRuns()).toHaveLength(2);
  });

  it("so of ten medium tickets, which may cost $37.50 each, five start at once and not ten", async () => {
    await w.close();
    const medium = DOCS_TICKET.map((label) => (label === "size:S" ? "size:M" : label));
    const numbers = Array.from({ length: 10 }, (_, i) => 11 + i);
    w = await startsWorld(...numbers.map((number) => issue(number, medium)));
    const registryFile = w.file("agents.yaml");
    const registry = await readFile(REGISTRY, "utf8");
    await writeFile(registryFile, registry.replace("concurrency: 2", "concurrency: 10")); // Claude Code's
    Object.assign(w.runner.deps, { registryFile });
    await start(...numbers);
    expect(startedRuns()).toHaveLength(5);
    const states = await Promise.all(numbers.map(async (n) => (await w.shown(n)).start?.state));
    expect(states.filter((state) => state === "daily_limit")).toHaveLength(5);
  });

  it("starts those that fit to the dollar, and the day is then full", async () => {
    await spentAlready(170);
    await start(8, 9);
    expect(startedRuns()).toEqual([7, 8, 9]);
    expect(await setting()).toMatchObject({ today_usd: 170, held_usd: 30, limit_usd: 200 });
  });

  it("counts a run past what it set aside at what it has spent", async () => {
    await spentAlready(169);
    await start(8);
    costs(8, 17);
    expect(await setting()).toMatchObject({ today_usd: 186, held_usd: 0 });
    await start(9);
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("waits for tomorrow, saying so, when what is spent leaves no room for it", async () => {
    await spentAlready(190);
    await start(8);
    expect(startedRuns()).toEqual([7]);
    expect((await w.shown(8)).start).toMatchObject({
      state: "daily_limit",
      why: "$190.00 is spent today and it may cost up to $15.00, which would pass the daily limit of $200; it starts tomorrow",
    });
  });

  it("tells the user's own Run why it can't start", async () => {
    await spentAlready(175);
    await start(8);
    await w.approve(9, {});
    const refused = await w.run(9);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      "$175.00 is spent today, $15.00 is set aside for work going on, and it may cost up to $15.00, which would pass the daily limit of $200: try again once some of it ends, or tomorrow",
    );
    expect(w.state(9)).toBe("approved");
  });

  it("waits only for Alfred to finish, saying so, when what he may cost is what leaves no room", async () => {
    await spentAlready(183);
    const alfred = w.inStore((store) =>
      store.startAlfredRun("a request", 3, w.clock.now.toISOString()),
    );
    expect(await setting()).toMatchObject({ today_usd: 183, held_usd: 3 });
    await start(8);
    expect((await w.shown(8)).start?.why).toBe(
      "$183.00 is spent today, $3.00 is set aside for work going on, and it may cost up to $15.00, which would pass the daily limit of $200; it starts when there is room, or tomorrow",
    );
    w.inStore((store) => store.endAlfredRun(alfred, 0.5, w.clock.now.toISOString()));
    expect(await setting()).toMatchObject({ today_usd: 183.5, held_usd: 0 });
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("never says tomorrow of a run that may cost more than a whole day", () => {
    const limit = { usd: 37.5, spent: 0, held: 0, cap: 20 };
    expect(moneyWords(limit)).toEqual({
      why: "it may cost up to $37.50 and the daily limit is $20",
      room: "never",
    });
  });

  it("and a review leaves room for it, as it does for a review", async () => {
    await spentAlready(175);
    await start(8);
    const claim = (usd: number, number: number) =>
      w.inStore((store) => {
        const key = { repo: REPO, number, head: "a".repeat(40), attempt: 1, pr: 1 };
        const owner = { owner_pid: process.pid, owner_started: "now" };
        const review = { ...key, ...owner, adapter: "claude" };
        const terms = { usd, cap: 200, hard: 1.5 };
        const at = w.clock.now;
        return claimReview(store, { ...review, started_at: at.toISOString() }, terms, at);
      });
    expect(w.state(7)).toBe("in_review");
    expect(claim(11, 7)).toBe("capped"); // $175 spent and #8's $15
    expect(claim(10, 7)).toBe("claimed");
    await w.end(8); // for $1: $176, and the review's $10
    await start(9);
    expect((await w.shown(9)).start?.why).toContain("$10.00 is set aside for work going on");
  });
});

describe("the switch", () => {
  it("off starts what waits, whatever today has cost; on again, new work waits", async () => {
    await spentAlready(500);
    await start(8);
    expect(startedRuns()).toEqual([7]);
    expect((await put("off")).body).toMatchObject({ daily_limit: "off", limit_usd: 200 });
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
    expect((await put("on")).body).toMatchObject({ daily_limit: "on" });
    await start(9);
    expect(startedRuns()).toEqual([7, 8]);
    expect((await w.shown(9)).start?.state).toBe("daily_limit");
  });

  it("switched on while a run is about to start holds that run", async () => {
    await spentAlready(500);
    await put("off");
    w.github.before = async (args) => {
      if (args[1] === "view") await put("on");
    };
    await start(8);
    expect(startedRuns()).toEqual([7]);
  });

  it("off leaves each ticket's own budget of time and money as it was", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    await put("off");
    expect((await setting()).daily_limit).toBe("off");
    await start(7, 8);
    const seven = w.runs.find(({ context }) => context.attempt.number === 7); // either may be first
    seven?.context.spent(15.01);
    vi.advanceTimersByTime(MINUTE);
    await vi.waitFor(() => expect(w.state(7)).not.toBe("running"));
    expect(w.state(8)).toBe("running");
    vi.advanceTimersByTime(67 * MINUTE); // past 45 min × 1.5
    await vi.waitFor(() => expect(w.state(8)).not.toBe("running"));
    expect(w.attempts(7)[0]).toMatchObject({
      outcome: "killed",
      reason: "past its dollar budget, $15.01 > $10 × 1.5",
    });
    expect(w.attempts(8)[0]).toMatchObject({
      outcome: "killed",
      reason: "past its time budget, 45 min × 1.5",
    });
  });

  it("is on when nothing, or nothing it knows, is saved, or the file can't be read", async () => {
    expect((await setting()).daily_limit).toBe("on");
    for (const saved of ["daily_limit=\n", "daily_limit=OFF\n", "daily_limit=off \n", "=off\n"]) {
      await writeFile(w.file("settings"), saved);
      expect((await setting()).daily_limit, saved).toBe("on");
    }
    expect(await readDailyLimit(dirname(w.file("settings")))).toBe("on"); // a folder, not a file
  });

  it("is saved in the settings file beside the rest, and takes only on or off", async () => {
    await writeFile(w.file("settings"), "voice=on\ndaily_limit=on\n");
    expect((await put("off")).status).toBe(200);
    expect((await put("maybe")).status).toBe(400);
    expect(await readDailyLimit(w.file("settings"))).toBe("off");
    expect((await setting()).daily_limit).toBe("off");
  });
});

describe("what the window is told", () => {
  it("is the amount, today's spend, what is set aside, and that it is plan usage", async () => {
    await spentAlready(20);
    await start(8);
    costs(8, 4);
    const told = { daily_limit: "on", limit_usd: 200, today_usd: 24, held_usd: 11, cost: "plan" };
    expect(await setting()).toEqual(told);
    expect((await w.get<Board>(ROUTES.conductorBoard)).daily_limit).toEqual(told);
  });

  it.each([
    ["plan_share", "plan_share", "plan"],
    ["charge", "charge", "charge"],
    ["plan_share", "charge", "mixed"],
    ["plan_share", "unknown", "unknown"],
    ["charge", "something new", "unknown"],
  ])("goes by what each agent's cost_kind says: %s and %s is %s", (a, b, cost) => {
    const agent = (name: string, kind: string) => `  ${name}:\n    cost_kind: ${kind}\n`;
    const text = `agents:\n${agent("a", a)}${agent("b", b)}  c:\n    enabled: true\n`;
    expect(parseCostKind(text, ["a", "b"])).toBe(cost);
    expect(parseCostKind(text, ["a", "c"])).toBe("unknown"); // c doesn't say
  });
});
