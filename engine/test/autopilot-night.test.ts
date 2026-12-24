// Overnight (engine/src/conductor/autopilot-watch.ts): while autopilot is on, approved tickets keep
// starting within the daily limit and the two tries; from "going to bed" the Mac is kept awake until the
// work ends, never longer; then autopilot is off and the catch-up report is made. The Mac's `caffeinate`
// is a pretend one, and the clock is the test's.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalsWorld, PrWorld } from "../../test-support/autopilot-world.ts";
import { approvalsWorld, prWorld, SAFE } from "../../test-support/autopilot-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, hanging, TICKET } from "../../test-support/review-world.ts";
import { type CatchUpAnswer, ROUTES, UNDO_MS } from "../src/api.ts";
import { MOST_HANGING_MS } from "../src/conductor/autopilot-watch.ts";

const HOUR = 60 * MINUTE;

describe("a night of approved tickets", { timeout: 60_000 }, () => {
  let w: ApprovalsWorld;
  afterEach(() => w.close());
  beforeEach(async () => {
    w = await approvalsWorld();
  });

  const turnOn = async (bed = true) => expect((await w.turnOn({ bed })).status).toBe(200);
  const lastReport = async () => (await w.get<CatchUpAnswer>(ROUTES.catchUp)).report;
  const reported = async () => expect(await lastReport()).toMatchObject({ reason: "night_end" });
  const costs = (usd: number) =>
    w.inStore((store) => store.setAttemptUsd({ repo: FAKE_REPO, number: 7, attempt: 1 }, usd));
  /** Runs #7 and turns autopilot on for it, in bed; the caffeinate that started. */
  const inBedWith7 = async () => {
    await w.start(7);
    await turnOn();
    return w.caffeinate.running();
  };
  const over = async () => {
    await w.night.poll();
    expect(await w.isOn()).toBe(false);
  };
  /** Three failed runs: two tries and a last look. */
  const failAll = async (number: number) => {
    for (const _ of [1, 2, 3]) {
      if (w.state(number) === "running") await w.end(number, "it broke");
      w.pass(HOUR);
      await w.poll();
    }
  };

  it("keeps the Mac awake until the last one ends, then turns off and has the report made", async () => {
    await w.approve(7);
    await w.approve(8);
    await turnOn();
    const { pid, told } = await w.caffeinate.running();
    expect(told).toBe(`-i -w ${process.pid}`);
    expect((await w.view()).on?.mac).toBe(
      "Your Mac stays awake until the work ends. Closing its lid still puts it to sleep.",
    );
    w.pass(UNDO_MS);
    await w.poll();
    expect(w.started().sort()).toEqual([7, 8]);
    await failAll(7);
    expect(w.state(7)).toBe("needs_user");
    await w.night.poll();
    expect((await w.view()).on?.tickets).toMatchObject([
      { number: 7, over: "It came back to you" },
      { number: 8, over: null },
    ]);
    expect(await lastReport()).toBeNull();
    await failAll(8);
    // Two tries and one last look each, never a third try.
    expect(w.started().sort()).toEqual([7, 7, 7, 8, 8, 8]);
    await over();
    await w.caffeinate.gone(pid);
    expect(await w.caffeinate.starts()).toHaveLength(1);
    await reported();
  });

  it("leaves the Mac alone for the switch, and still has the report made", async () => {
    await w.start(7);
    await turnOn(false);
    await w.night.poll();
    await failAll(7);
    await over();
    expect(await w.caffeinate.starts()).toEqual([]);
    await reported();
  });

  it("lets the Mac sleep at once when the user turns it off, and makes the report", async () => {
    const { pid } = await inBedWith7();
    await w.turnOff();
    await w.caffeinate.gone(pid);
    await w.night.poll();
    await w.night.poll();
    expect(await w.caffeinate.starts()).toHaveLength(1);
    await reported();
  });

  it("starts an approved ticket nothing had started", async () => {
    await w.approve(7, {});
    expect((await w.shown(7)).start).toBeNull();
    await turnOn();
    await w.poll();
    expect(w.started()).toEqual([7]);
  });

  it("goes on in an engine started again, awake, and ends there", async () => {
    const { pid } = await inBedWith7();
    await w.night.stop();
    await w.caffeinate.gone(pid);
    const { night } = w.newEngine();
    await night.poll();
    expect((await w.caffeinate.running()).pid).not.toBe(pid);
    await failAll(7);
    await night.poll();
    expect(await w.isOn()).toBe(false);
    await reported();
    await night.stop();
  });

  it("makes the report of a night whose engine died before it could", async () => {
    await w.start(7);
    await turnOn();
    await w.turnOff();
    const { night } = w.newEngine();
    await night.poll();
    const report = await lastReport();
    expect(report).toMatchObject({ reason: "night_end" });
    await w.post(ROUTES.catchUpSeen, { id: report?.id }); // so that another would be a new one
    await w.night.poll();
    expect((await lastReport())?.id).toBe(report?.id);
    await night.stop();
  });

  it("holds to the daily limit: waits for tomorrow asleep, and awake only near midnight", async () => {
    await w.start(7);
    await w.end(7, "it broke");
    costs(195);
    w.pass(HOUR); // 13:00, 11 hours to go
    await w.due(8);
    expect((await w.shown(8)).start).toMatchObject({ state: "daily_limit" });
    await turnOn();
    await w.night.poll();
    const { on } = await w.view();
    expect(on?.mac).toMatch(/^Your Mac may sleep now/);
    expect(w.started()).toEqual([7]);
    w.pass(6 * HOUR); // 19:00
    await w.night.poll();
    const { pid } = await w.caffeinate.running();
    w.pass(5 * HOUR); // past midnight
    await w.poll();
    expect(w.started()).toContain(8);
    await failAll(7);
    await failAll(8);
    await over();
    await w.caffeinate.gone(pid);
  });

  it("is over when no day's limit has room for what is left", async () => {
    // This one may cost more than a whole day's $200.
    w.inStore((store) => {
      const { route } = store.routedTicket(FAKE_REPO, 8) ?? {};
      if (route) store.setRoute(FAKE_REPO, 8, { ...route, usd: 500 });
    });
    await w.due(8);
    expect((await w.shown(8)).start).toMatchObject({ state: "daily_limit" });
    await turnOn();
    const { pid } = await w.caffeinate.running();
    await over();
    await w.caffeinate.gone(pid);
  });

  it("doesn't wait for a ticket that waits for one the user has to see to", async () => {
    await w.close();
    const body = "### Goal\nDo it.\n\n### Waits for\n#7";
    w = await approvalsWorld({ body });
    w.clock.now = new Date(2100, 0, 1, 12); // GitHub's answers must be newer than the sync
    await w.start(7);
    await w.due(8);
    expect((await w.shown(8)).start).toMatchObject({ state: "ticket" });
    await turnOn();
    await w.night.poll();
    expect(await w.isOn()).toBe(true);
    await failAll(7);
    await over();
  });

  it("is over for a ticket whose start is gone, as nothing would start it", async () => {
    await w.approve(7);
    await turnOn();
    w.inStore((store) => store.dropStart({ repo: FAKE_REPO, number: 7 }));
    await over();
  });

  it("goes on once what a ticket waited for has merged, before its start has noticed", async () => {
    await w.close();
    w = await approvalsWorld({ body: "### Goal\nDo it.\n\n### Waits for\n#7" });
    w.clock.now = new Date(2100, 0, 1, 12);
    await w.start(7);
    await w.due(8);
    await turnOn();
    await w.end(7);
    w.inStore((store) => store.setState(FAKE_REPO, 7, "merged", w.clock.now));
    await w.night.poll();
    expect(await w.isOn()).toBe(true);
    await w.poll();
    expect(w.started()).toEqual([7, 8]);
  });

  it("says so when the Mac can't be kept awake", async () => {
    await w.start(7);
    await writeFile(w.caffeinate.command, "#!/bin/sh\nexit 1\n");
    await turnOn();
    await expect
      .poll(async () => {
        await w.night.poll();
        return (await w.view()).on?.mac;
      })
      .toBe("iStack couldn't keep this Mac awake, so it may fall asleep.");
  });
});

describe("a night of pull requests", { timeout: 60_000 }, () => {
  let m: PrWorld;
  afterEach(() => m.close());

  const goToBed = async () =>
    expect((await m.turnOn({ words: "I'm going to bed" })).status).toBe(200);
  const reviewed = async () => {
    m = await prWorld();
    await m.w.review();
  };
  const look = async () => {
    m.pass(5 * MINUTE);
    await m.merges.poll();
    await m.night.poll();
  };

  /** A look every minute for that long. */
  const lookFor = async (ms: number) => {
    for (let looked = 0; looked < ms; looked += MINUTE) {
      m.pass(MINUTE);
      await m.night.poll();
    }
  };
  /** To bed, and one look later it is over and the Mac may sleep. */
  const nightOver = async () => {
    await goToBed();
    const { pid } = await m.caffeinate.running();
    await look();
    expect(await m.isOn()).toBe(false);
    await m.caffeinate.gone(pid);
  };

  it("ends once all are merged, and the report has them", async () => {
    await reviewed();
    await nightOver();
    expect(await m.lastReport()).toMatchObject({
      ...{ reason: "night_end", merged: [{ number: TICKET }] },
    });
  });

  it("ends when all that is left waits for the user", async () => {
    await reviewed();
    m.wantLabel();
    await nightOver();
    expect(await m.lastReport()).toMatchObject({ waiting: [{ number: TICKET, for: "label" }] });
  });

  it.each([
    [true, ["approved", "starting", true]],
    [false, ["awaiting_approval", undefined, false]],
  ])("goes on with a fix of high-risk work only while it covers that: %s", async (on, then) => {
    m = await prWorld([answer("fix", ["major"], SAFE)], { risk: "high" });
    if (on) await goToBed();
    await m.w.review();
    const ticket = (await m.w.board()).tickets.find((one) => one.number === TICKET);
    const covered = m.w.inStore((store) => store.isCovered({ repo: FAKE_REPO, number: TICKET }));
    expect([ticket?.state, ticket?.start?.state, covered]).toEqual(then);
  });

  it("goes on while a review does", async () => {
    const review = hanging();
    m = await prWorld([review.hang]);
    await m.w.reviews.poll();
    await review.reviewing;
    await goToBed();
    // It ends as it began, though no other would start now.
    m.w.inStore((store) => store.pauseReviews(FAKE_REPO, "it broke", "2026-12-22"));
    await lookFor(2 * HOUR);
    expect(await m.isOn()).toBe(true);
    await m.w.reviews.stop();
  });

  it("goes on to the second of two that changed one file, once the first has merged", async () => {
    await reviewed();
    const first = { state: "OPEN" };
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return first;
      const same = [{ filename: "page-1.md", status: "modified" }];
      return args.at(-1)?.includes("/pulls/105/files") ? [same] : undefined;
    };
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 5, "The first");
      store.setBody(FAKE_REPO, 5, "It was first.");
      store.approveBody(FAKE_REPO, 5);
      store.keepYes({ repo: FAKE_REPO, number: 5 });
    });
    await goToBed();
    await m.merges.poll();
    expect(m.row()?.why).toMatch(/^PR #105 \(ticket #5\) was opened first/);
    await m.night.poll();
    expect(await m.isOn()).toBe(true);
    first.state = "MERGED";
    m.w.inStore((store) => store.setState(FAKE_REPO, 5, "merged", m.now()));
    await m.night.poll(); // minutes before the second is looked at again
    expect(await m.isOn()).toBe(true);
    await look();
    expect(m.state()).toBe("merged");
    expect(await m.isOn()).toBe(false);
  });

  it("ends when the one that goes first waits for the user", async () => {
    await reviewed();
    m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, 5, "The first")); // not covered
    const same = [{ filename: "page-1.md", status: "modified" }];
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return { state: "OPEN" };
      return args.at(-1)?.includes("/pulls/105/files") ? [same] : undefined;
    };
    await nightOver();
    expect(m.state()).toBe("in_review");
  });

  it("waits for the next day's money for a review too, however long that is", async () => {
    m = await prWorld([answer("ship")]);
    m.w.inStore((store) =>
      store.setAttemptUsd({ repo: FAKE_REPO, number: TICKET, attempt: 1 }, 199.9),
    );
    await goToBed();
    await m.w.review();
    await lookFor(MOST_HANGING_MS + HOUR);
    expect(await m.isOn()).toBe(true);
    expect(m.state()).toBe("in_review");
  });

  it("doesn't stay awake for ever for a review that fails before it begins, again and again", async () => {
    m = await prWorld([answer("ship")]);
    await goToBed();
    const { pid } = await m.caffeinate.running();
    m.w.inStore((store) =>
      store.startReview(
        {
          ...{ repo: FAKE_REPO, number: TICKET, head: m.w.github.head, attempt: 1, pr: 107 },
          ...{ adapter: "claude", owner_pid: process.pid, owner_started: "" },
          started_at: m.now().toISOString(),
        },
        0,
      ),
    ); // every look finds one begun
    await lookFor(MOST_HANGING_MS + MINUTE);
    expect(await m.isOn()).toBe(false);
    await m.caffeinate.gone(pid);
  });

  it("lets the Mac sleep once its looks have gone wrong for hours, and wakes it when they don't", async () => {
    m = await prWorld([answer("ship")]);
    m.w.github.ci = "pending";
    await goToBed();
    const { pid } = await m.caffeinate.running();
    const file = m.w.file("agents.yaml");
    const was = await readFile(file, "utf8");
    await writeFile(file, "limits: [broken\n");
    await lookFor(HOUR);
    expect((await m.caffeinate.running()).pid).toBe(pid);
    await lookFor(MOST_HANGING_MS);
    await m.caffeinate.gone(pid);
    await writeFile(file, was);
    await m.night.poll();
    expect((await m.caffeinate.running()).pid).not.toBe(pid);
  });

  it("doesn't stay awake for ever for checks that never finish", async () => {
    m = await prWorld([answer("ship")]);
    m.w.github.ci = "pending";
    await goToBed();
    const { pid } = await m.caffeinate.running();
    await m.night.poll();
    // Hours the Mac slept through don't count: only time iStack was there to look.
    m.pass(2 * MOST_HANGING_MS);
    await m.night.poll();
    expect(await m.isOn()).toBe(true);
    await lookFor(MOST_HANGING_MS);
    expect(await m.isOn()).toBe(false);
    await m.caffeinate.gone(pid);
  });

  it("ends once the user switched merging by itself off, as it merges nothing then", async () => {
    await reviewed();
    await goToBed();
    await m.set("off");
    await m.night.poll();
    expect(await m.isOn()).toBe(false);
  });

  it("ends when reviews are paused, as nothing goes on without them", async () => {
    await reviewed();
    await goToBed();
    m.w.inStore((store) => store.pauseReviews(FAKE_REPO, "it broke", "2026-12-22"));
    await look();
    expect(await m.isOn()).toBe(false);
    expect(m.state()).toBe("in_review");
  });
});
