// The daily money limit, the only limit there is: work starts while the day has any room, what it has spent
// counts as it goes, and at the limit all that is going is paused; the user may switch the limit off; and
// what it holds up says so. In startsWorld the limit is $200. How a run is saved and goes on is in
// daily-limit-pause.test.ts.
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { runsWith, type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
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

it("a ticket that waits for another says that rather than the limit", async () => {
  const waits = "waiting for #9; it starts by itself once that has merged";
  await eightWaitsForNine();
  await spentAlready(200);
  await start(8);
  await w.poll();
  expect((await w.shown(8)).start).toMatchObject({ state: "ticket", why: waits });
  await start(9);
  expect(startedRuns()).toEqual([7]);
  expect((await w.shown(9)).start).toMatchObject({ state: "daily_limit" });
  expect((await w.shown(8)).start).toMatchObject({ state: "ticket", why: waits });
  const run = await w.run(8);
  expect(run.status).toBe(409);
  expect(run.body.error).toContain(waits);
  costs(7, 199);
  await w.poll();
  await w.end(9); // for $1
  w.inStore((store) => store.setState(REPO, 9, "merged", w.clock.now));
  await w.poll();
  await w.poll();
  expect((await w.shown(8)).start).toMatchObject({ state: "daily_limit" });
  expect(startedRuns()).toEqual([7, 9]);
});

/** What today has cost, with the limit reached: no more starts. */
const FULL = "$200.00 is spent today and the daily limit is $200";

describe("with the limit on", () => {
  it("work starts while the day has any room, whatever is going beside it", async () => {
    await spentAlready(199.99);
    await start(8, 9);
    expect(startedRuns()).toEqual([7, 8, 9]);
    expect(await setting()).toMatchObject({ today_usd: 199.99, limit_usd: 200 });
  });

  it("nothing starts once it is reached, by two engines that look at the same moment either", async () => {
    await spentAlready(200);
    for (const number of [8, 9]) await w.approve(number);
    w.pass(UNDO_MS);
    await Promise.all([w.poll(), w.poll(w.newEngine().starts)]);
    expect(startedRuns()).toEqual([7]);
    expect((await w.shown(8)).start).toMatchObject({
      state: "daily_limit",
      why: `${FULL}; it starts tomorrow`,
    });
  });

  it("ten medium tickets start at once, and at the limit all ten are paused and go on, the oldest first", {
    timeout: 60_000,
  }, async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await w.close();
    const medium = DOCS_TICKET.map((label) => (label === "size:S" ? "size:M" : label));
    const numbers = Array.from({ length: 10 }, (_, i) => 11 + i);
    w = await startsWorld(...numbers.map((number) => issue(number, medium)));
    const registryFile = w.file("agents.yaml");
    const registry = await readFile(REGISTRY, "utf8");
    const many = registry.replace("concurrency: 2", "concurrency: 10"); // Claude Code's
    await writeFile(registryFile, many);
    Object.assign(w.runner.deps, { registryFile });
    const order = numbers.toReversed();
    for (const number of order) await start(number); // each a while after the one before it
    expect(startedRuns()).toEqual(order);
    for (const { context } of w.runs) context.spent(19);
    vi.advanceTimersByTime(MINUTE);
    await vi.waitFor(async () => expect(await setting()).toMatchObject({ today_usd: 190 }));
    expect(numbers.map(w.state)).toEqual(numbers.map(() => "running"));

    for (const { context } of w.runs) context.spent(20);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(MINUTE);
      expect(numbers.map((n) => w.attempts(n)[0]?.outcome)).toEqual(numbers.map(() => "paused"));
    }, 20_000);
    await w.runner.idle();
    expect(numbers.map(w.state)).toEqual(numbers.map(() => "approved"));
    const none = numbers.map((n) => w.inStore((store) => store.failedAttempts(REPO, n)));
    expect(none).toEqual(numbers.map(() => 0));

    const one = many.replace("concurrency: 10", "concurrency: 1");
    await writeFile(registryFile, one);
    w.pass(24 * 60 * MINUTE);
    await w.poll();
    expect(startedRuns()).toEqual([...order, order[0]]);
    await writeFile(registryFile, one.replace("concurrency: 1", "concurrency: 2"));
    await w.poll();
    expect(startedRuns()).toEqual([...order, ...order.slice(0, 2)]);
  });

  it("a paused ticket goes on before one that was approved earlier and never began", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const registryFile = w.file("agents.yaml");
    const registry = await readFile(REGISTRY, "utf8");
    await writeFile(registryFile, registry.replace("concurrency: 2", "concurrency: 1"));
    Object.assign(w.runner.deps, { registryFile });
    for (const number of [7, 8, 9, 10]) await start(number); // the last three queue behind the first
    await w.end(7);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]); // it begins after the other two were due
    w.runs[1]?.context.spent(200);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(MINUTE);
      expect(w.attempts(8)[0]?.outcome).toBe("paused");
    });
    await w.runner.idle();
    w.pass(24 * 60 * MINUTE);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 8]);
    await w.end(8);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 8, 9]);
  });

  it("counts a run that goes on at what it has spent so far", async () => {
    await spentAlready(169);
    await start(8);
    costs(8, 17);
    expect(await setting()).toMatchObject({ today_usd: 186 });
    costs(8, 31);
    await start(9);
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("tells the user's own Run why it can't start", async () => {
    await spentAlready(200);
    await w.approve(9, {});
    const refused = await w.run(9);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      "$200.00 spent today, the daily cap is $200: no new runs until tomorrow",
    );
    expect(w.state(9)).toBe("approved");
  });

  it("counts what an answer of Alfred's has cost so far, and nothing beforehand", async () => {
    await spentAlready(198);
    const at = () => w.clock.now.toISOString();
    const alfred = w.inStore((store) => store.startAlfredRun("a request", 0, at()));
    expect(await setting()).toMatchObject({ today_usd: 198 });
    w.inStore((store) => store.setAlfredSpent(alfred, 2, at()));
    expect(await setting()).toMatchObject({ today_usd: 200 });
    await start(8);
    expect((await w.shown(8)).start?.why).toBe(`${FULL}; it starts tomorrow`);
    w.inStore((store) => store.endAlfredRun(alfred, 1.5, at()));
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("never says tomorrow of a run in the cloud that may cost more than a whole day", () => {
    expect(moneyWords({ usd: 37.5, spent: 0, cap: 20 })).toEqual({
      why: "it may cost up to $37.50 in the cloud and the daily limit is $20",
      room: "never",
    });
  });

  it("a review waits for it too, and only for it", async () => {
    await spentAlready(200);
    const claim = () =>
      w.inStore((store) => {
        const key = { repo: REPO, number: 7, head: "a".repeat(40), attempt: 1, pr: 1 };
        const owner = { owner_pid: process.pid, owner_started: "now" };
        const review = { ...key, ...owner, adapter: "claude" };
        const at = w.clock.now;
        return claimReview(store, { ...review, started_at: at.toISOString() }, { cap: 200 }, at);
      });
    expect(w.state(7)).toBe("in_review");
    expect(claim()).toBe("capped");
    costs(7, 199);
    expect(claim()).toBe("claimed");
    expect(await setting()).toMatchObject({ today_usd: 199 });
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

  it.each(["on", "off"])(
    "%s, a ticket has no limit of its own, of time or of money",
    async (how) => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
      let looks = 0;
      runsWith(w.runner, { look: async () => ++looks < 0 });
      await put(how);
      await start(7);
      const [{ context }] = w.runs as [(typeof w.runs)[0]];
      context.spent(150); // ten times what a small ticket once could cost
      for (let half = 1; half <= 6; half++) {
        for (let minute = 1; minute <= 30; minute++) vi.advanceTimersByTime(MINUTE);
        context.log("still at it");
      }
      // Two more looks: the last one that began before now has ended, whatever it found.
      const last = looks + 2;
      await vi.waitFor(() => {
        vi.advanceTimersByTime(MINUTE);
        expect([w.state(7), looks >= last]).toEqual(["running", true]);
      });
      expect(await setting()).toMatchObject({ today_usd: 150 });
      await w.end(7);
      expect(w.attempts(7)).toMatchObject([{ outcome: "pr" }]); // not stopped, so by itself
    },
  );

  it("a run that is handing in its work isn't stopped at it, though its pause had begun", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const saved = Promise.withResolvers<null>();
    let saving = false;
    const saveNow = () => {
      saving = true;
      return saved.promise;
    };
    runsWith(w.runner, { saveNow });
    await start(7);
    w.runs[0]?.context.spent(200);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(MINUTE);
      expect(saving).toBe(true); // it is about to be stopped
    });
    w.runs[0]?.end(); // by itself, before that
    await nextTurn();
    saved.resolve(null);
    await w.runner.idle();
    expect(w.attempts(7)).toMatchObject([{ outcome: "pr", pr: 107 }]);
    expect(w.state(7)).toBe("in_review");
  });

  it("never counts less than nothing, for a run that turns out to have cost less than it had by midnight", async () => {
    await start(7, 8);
    w.pass(12 * 60 * MINUTE); // past midnight
    const midnight = new Date(w.clock.now);
    midnight.setHours(0, 0, 0, 0);
    const today = () => w.inStore((store) => store.spentSince(midnight.toISOString()));
    costs(7, 50);
    costs(8, 0);
    w.inStore((store) => store.beginDay(midnight));
    costs(7, 30); // what it really cost, counted once it has ended
    costs(8, 5);
    expect(today()).toBe(5);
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
  it("is the amount, today's spend, and that it is plan usage", async () => {
    await spentAlready(20);
    await start(8);
    costs(8, 4);
    const told = { daily_limit: "on", limit_usd: 200, today_usd: 24, cost: "plan" };
    expect(await setting()).toEqual(told);
    expect((await w.get<Board>(ROUTES.conductorBoard)).daily_limit).toEqual(told);
  });

  it("is also why nothing new starts, while what work costs can't be told", async () => {
    const wrong = async () => (await w.get<Board>(ROUTES.conductorBoard)).limits_wrong;
    expect(await wrong()).toBeUndefined();
    const prices = () => Promise.reject(new Error("no table"));
    Object.assign(w.runner.deps, { prices });
    expect(await wrong()).toBe("iStack can't tell what work costs: no table");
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
