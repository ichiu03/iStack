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
import { answer, hanging, PR_BODY, TICKET } from "../../test-support/review-world.ts";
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
    costs(200);
    w.pass(HOUR); // 13:00, 11 hours to go
    await w.due(8);
    expect((await w.shown(8)).start).toMatchObject({ state: "daily_limit" });
    await turnOn();
    const { pid: first } = await w.caffeinate.running();
    await w.night.poll();
    await w.caffeinate.gone(first);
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
    // Only a run in the cloud is held to what it may cost, and this one's is more than a whole day's $10.
    const { deps } = w.runner;
    const registryFile = w.file("small.yaml");
    const text = await readFile(deps.registryFile, "utf8");
    await writeFile(registryFile, text.replace("daily_cap_usd: 200", "daily_cap_usd: 10"));
    await writeFile(deps.settingsFile as string, "cloud=on\n");
    const adapters = deps.adapters?.map(
      (one) => ({ ...one, cloud: true }) as unknown as typeof one,
    );
    Object.assign(deps, { registryFile, adapters });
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

  /** #8, which waits for #7, on autopilot with "Merge by itself" on; the user okays #7 only after that. */
  const eightBehind7 = async () => {
    await w.close();
    w = await approvalsWorld({ body: "### Goal\nDo it.\n\n### Waits for\n#7" });
    w.clock.now = new Date(2100, 0, 1, 12);
    await writeFile(w.file("settings"), "auto_merge=on\n");
    await w.due(8);
    await turnOn();
    const { pid } = await w.caffeinate.running();
    await w.start(7);
    expect(w.inStore((store) => store.isCovered({ repo: FAKE_REPO, number: 7 }))).toBe(false);
    await w.night.poll();
    expect(await w.isOn()).toBe(true);
    return pid;
  };

  it("goes on while iStack works on one it doesn't cover that a ticket waits for", async () => {
    const pid = await eightBehind7();
    await w.end(7);
    w.inStore((store) => store.setState(FAKE_REPO, 7, "merged", w.clock.now));
    await w.night.poll();
    await w.poll();
    expect([w.started(), await w.isOn()]).toEqual([[7, 8], true]);
    await w.end(8);
    w.inStore((store) => store.setState(FAKE_REPO, 8, "merged", w.clock.now));
    await over();
    await w.caffeinate.gone(pid);
  });

  it("ends once that one is the user's, or takes longer than three hours", async () => {
    let pid = await eightBehind7();
    await failAll(7);
    await over();
    await w.caffeinate.gone(pid);

    pid = await eightBehind7();
    for (let looked = 0; looked <= MOST_HANGING_MS; looked += MINUTE) {
      w.pass(MINUTE);
      await w.night.poll();
    }
    expect([w.state(7), await w.isOn()]).toEqual(["running", false]);
    await w.caffeinate.gone(pid);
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

  it("isn't over before a ticket's start has been looked at, which asks GitHub what it waits for", async () => {
    await w.close();
    w = await approvalsWorld({ body: "### Goal\nDo it.\n\n### Waits for\n#5" });
    w.clock.now = new Date(2100, 0, 1, 12);
    await w.approve(8);
    await turnOn();
    await w.night.poll(); // within its undo time
    expect(await w.isOn()).toBe(true);
    w.pass(UNDO_MS);
    w.inStore((store) => store.setAwaited(FAKE_REPO, 5, "merged", w.clock.now)); // as GitHub says
    await w.poll();
    expect(w.started()).toEqual([8]);
    expect(w.inStore((store) => store.isCovered({ repo: FAKE_REPO, number: 8 }))).toBe(true);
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
    // Main passes its checks with whatever that merged (autopilot-main.test.ts has it fail).
    m.w.inStore((store) => {
      const merged = store.mainWatches(FAKE_REPO).filter((row) => row.state === "watching");
      for (const row of merged) store.putWatch({ ...row, state: "fine" });
    });
    await m.night.poll();
  };

  /** In bed, with checks that never finish; the caffeinate that started. */
  const hangingOnCi = async () => {
    m = await prWorld([answer("ship")]);
    m.w.github.ci = "pending";
    await goToBed();
    return m.caffeinate.running();
  };
  /** #5's pull request, opened first, that changes the same file; what GitHub says of it. */
  const openedFirst = () => {
    const first = { state: "OPEN" };
    const same = [{ filename: "page-1.md", status: "modified" }];
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return first;
      return args.at(-1)?.includes("/pulls/105/files") ? [same] : undefined;
    };
    m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, 5, "The first"));
    return first;
  };
  /** A review of that ticket begins, by a reviewer that never says anything. */
  const begin = (number: number) => {
    const review = {
      ...{ repo: FAKE_REPO, number, head: m.w.github.head, attempt: 1, pr: number + 100 },
      ...{ adapter: "claude", owner_pid: process.pid, owner_started: "" },
      started_at: m.now().toISOString(),
    };
    m.w.inStore((store) => store.startReview(review, 0));
    return review;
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

  it("keeps no wrong reason when autopilot goes off as a pull request is looked at", async () => {
    await reviewed();
    await m.turnOn();
    let off = false;
    m.github.before = async () => {
      if (!off) off = (await m.turnOff()).status === 200;
    };
    m.pass(60_000);
    await m.merges.poll();
    expect(off).toBe(true);
    expect(m.row()?.why ?? "").not.toContain("changed on GitHub");
  });

  it("ends when finished work waits for the user to settle an answer they picked", async () => {
    await reviewed();
    m.w.inStore((store) => {
      store.keepTastes({ ...m.w.key, attempt: 1 }, [{ question: "Which?", options: ["A", "B"] }]);
      const [taste] = store.tastes(FAKE_REPO, TICKET);
      if (taste) store.pickTaste(m.w.key, taste, 1, "queued");
      store.missTastes(m.w.key, "It broke.");
    });
    await nightOver();
    expect(m.state()).toBe("in_review");
  });

  it.each([
    [true, ["approved", "starting", true]],
    [false, ["awaiting_approval", undefined, false]],
  ])("goes on with a fix of high-risk work only while it covers that: %s", async (on, then) => {
    m = await prWorld(Array(3).fill(answer("fix", ["major"], SAFE)), { risk: "high" });
    if (on) await goToBed();
    await m.w.review();
    const ticket = (await m.w.board()).tickets.find((one) => one.number === TICKET);
    const covered = m.w.inStore((store) => store.isCovered({ repo: FAKE_REPO, number: TICKET }));
    expect([ticket?.state, ticket?.start?.state, covered]).toEqual(then);
  });

  it.each(["low", "high"])(
    "waits for a review of %s risk while the limit has any room, and asleep for tomorrow's once it has none",
    async (risk) => {
      m = await prWorld([], { risk });
      const spent = (usd: number) =>
        m.w.inStore((store) => store.setAttemptUsd({ ...m.w.key, attempt: 1 }, usd));
      spent(199);
      await goToBed();
      const { pid } = await m.caffeinate.running();
      await m.night.poll();
      expect((await m.view()).on?.mac).toContain("stays awake until the work ends");
      spent(200);
      await m.night.poll();
      await m.caffeinate.gone(pid);
      expect((await m.view()).on?.mac).toMatch(/^Your Mac may sleep now/);
      expect(await m.isOn()).toBe(true);
    },
  );

  it.each(["on", "off"] as const)(
    "merges nothing while main is broken, and waits only when iStack undoes that: merging by itself %s",
    async (setting) => {
      await reviewed();
      const broke = { repo: FAKE_REPO, pr: 90, number: TICKET };
      m.w.inStore((store) => {
        store.watchMerge(broke, m.now());
        const row = store.mainWatch(FAKE_REPO, 90);
        if (row) store.putWatch({ ...row, state: "broke", red: true });
      });
      await m.set(setting);
      await goToBed();
      await look();
      expect([m.asked(), m.state()]).toEqual([[], "in_review"]);
      const { on, held } = await m.view();
      expect(on !== null).toBe(setting === "on");
      expect(held).toContain(setting === "on" ? "iStack is preparing its undo" : "so turn that on");
    },
  );

  it("leaves the user what a merge's own last look finds isn't proven", async () => {
    await reviewed();
    m.w.github.pr.body = PR_BODY.replace(/^- C1 .*/m, "- C1 `engine/test/none.test.ts` covers it.");
    await goToBed();
    await m.merges.poll();
    expect([m.state(), m.asked()]).toEqual(["needs_user", []]);
  });

  it("leaves the user what passed its review and isn't all proven", async () => {
    m = await prWorld();
    m.w.github.pr.body = PR_BODY.replace(/^- C1 .*/m, "- C1 `engine/test/none.test.ts` covers it.");
    await goToBed();
    await m.w.review();
    await m.w.review();
    await look();
    expect([m.state(), m.asked()]).toEqual(["needs_user", []]);
    expect(await m.isOn()).toBe(false);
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
    const first = openedFirst();
    m.w.inStore((store) => {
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
    openedFirst(); // which autopilot doesn't cover
    await nightOver();
    expect(m.state()).toBe("in_review");
  });

  it("goes on while iStack is to merge the one that goes first, which it doesn't cover", async () => {
    await reviewed();
    const first = openedFirst();
    await m.set("on");
    await goToBed();
    const { pid } = await m.caffeinate.running();
    await look();
    expect(m.row()?.why).toMatch(/^PR #105 \(ticket #5\) was opened first/);
    expect(await m.isOn()).toBe(true);
    first.state = "MERGED";
    m.w.inStore((store) => store.setState(FAKE_REPO, 5, "merged", m.now()));
    await look();
    expect([m.state(), await m.isOn()]).toEqual(["merged", false]);
    await m.caffeinate.gone(pid);
  });

  it("waits for the next day's money for a review too, however long that is", async () => {
    m = await prWorld([answer("ship")]);
    m.w.inStore((store) =>
      store.setAttemptUsd({ repo: FAKE_REPO, number: TICKET, attempt: 1 }, 200),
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
    for (let tries = 0; tries < 20; tries++) {
      begin(TICKET); // every look finds one, begun again
      await lookFor(10 * MINUTE);
    }
    expect(await m.isOn()).toBe(false);
    await m.caffeinate.gone(pid);
  });

  it("lets a review finish that began late, and starts the time anew once it has", async () => {
    await hangingOnCi();
    await lookFor(MOST_HANGING_MS - 10 * MINUTE);
    const late = begin(TICKET);
    await lookFor(30 * MINUTE);
    expect(await m.isOn()).toBe(true);
    const ended_at = m.now().toISOString();
    m.w.inStore((s) => s.discardReview(late, { usd: 0, failed: false, stopped: false, ended_at }));
    m.w.github.ci = "green";
    await m.w.review();
    await m.night.poll();
    expect(m.w.inStore((store) => store.latestReview(FAKE_REPO, TICKET))?.verdict).toBe("ship");
    expect(await m.isOn()).toBe(true);
  });

  it("goes on for a review that can't begin while as many run as may, for hours", async () => {
    await hangingOnCi();
    for (const number of [11, 12]) {
      m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, number, "Another"));
      begin(number); // which autopilot doesn't cover
    }
    await lookFor(MOST_HANGING_MS + HOUR);
    expect(await m.isOn()).toBe(true);
  });

  it("ends when a ticket was changed on GitHub, which is asked again only minutes later", async () => {
    await reviewed();
    await goToBed();
    m.w.github.issue.title = "Something else";
    await m.merges.poll();
    const why = "its ticket changed on GitHub since you turned autopilot on, so it waits for you";
    expect(m.row()).toMatchObject({ state: "waiting", why });
    const asked = m.github.calls.length;
    await m.merges.poll();
    expect(m.github.calls).toHaveLength(asked);
    const { body } = await m.ask("POST", ROUTES.catchUp, {});
    expect(body).toMatchObject({
      report: { waiting: [{ number: TICKET, for: "check", not_merged: `Not merged: ${why}.` }] },
    });
    await m.night.poll();
    expect(await m.isOn()).toBe(false);
    expect(m.state()).toBe("in_review");
    expect(await m.lastReport()).toMatchObject({ waiting: [{ number: TICKET, for: "check" }] });
  });

  it("says nothing of autopilot on a changed ticket once that is off, before GitHub is read again", async () => {
    await reviewed();
    await goToBed();
    m.w.github.issue.title = "Something else";
    await m.ask("POST", ROUTES.catchUp, {});
    const says = async () => (await m.w.board()).waiting.map((one) => one.not_merged);
    expect(await says()).toEqual([expect.stringContaining("since you turned autopilot on")]);
    await m.turnOff();
    expect(await says()).toEqual(["Merging by itself is off, so it waits for you to merge it."]);
  });

  it.each([
    [false, 1],
    [true, 0],
  ])("updates a branch for a covered ticket, not one changed on GitHub: %s", async (changed, n) => {
    await reviewed();
    await goToBed();
    if (changed) m.w.github.issue.title = "Something else";
    // The main branch gained a change to the same file: one that made the same page.
    const { github } = m.w;
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const same = [`${github.head}^{tree}`, "-p", "main", "-m", "The same page"];
    const commit = github.git(...who, "commit-tree", ...same).trim();
    github.git("update-ref", "refs/heads/main", commit);
    m.github.answer = async (args) => (args.join(" ").includes("/update-branch ") ? {} : undefined);
    await m.merges.poll();
    const updates = m.github.calls.filter((call) => call.join(" ").includes("/update-branch "));
    expect(updates).toHaveLength(n);
  });

  it("lets the Mac sleep once its looks have gone wrong for hours, and wakes it when they don't", async () => {
    const { pid } = await hangingOnCi();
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
    const { pid } = await hangingOnCi();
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
