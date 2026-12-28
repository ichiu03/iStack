// One press of Approve starts the work (C8): nothing runs without a yes, undo in time means no run,
// a start waits for a slot or tomorrow and then goes by itself, and one approval never starts two
// runs, whatever races it. The clock is the test's, and every look at the starts is asked for.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, type RunIssue } from "../../test-support/worker-fake.ts";
import { ROUTES, UNDO_MS } from "../src/api.ts";

const REPO = "owner/repo";
const HOUR = 3_600_000;
const ticket = (number: number, over: Partial<RunIssue> = {}): RunIssue => ({
  ...issue(number, DOCS_TICKET),
  ...over,
});

let w: StartsWorld;
beforeEach(async () => {
  w = await startsWorld(ticket(7), ticket(8), ticket(9), ticket(10));
});
afterEach(() => w.close());

const startedRuns = () => w.runs.map(({ context }) => context.attempt.number);

/** Approves a ticket and lets its undo time pass, then looks at the starts once. */
async function approveAndStart(number: number) {
  expect((await w.approve(number)).status).toBe(200);
  w.pass(UNDO_MS);
  await w.poll();
}

/** Fills both of claude-code's slots with #7 and #8, and leaves #9 and #10 waiting, in that order. */
async function fillSlots() {
  for (const number of [7, 8, 9, 10]) await approveAndStart(number);
  expect(startedRuns()).toEqual([7, 8]);
}

/** With slots full and #9 no longer waiting, a run that ends lets #10 start. */
async function expectNextIs10() {
  await w.end(7);
  await w.poll();
  expect(startedRuns()).toEqual([7, 8, 10]);
}

/** The gh calls made from now on. */
function callsFromNow(): string[][] {
  const asked: string[][] = [];
  w.github.before = async (args) => void asked.push(args);
  return asked;
}

/** Holds `gh issue view`, which every start asks before its claim, until `go`; `asked` when it's there. */
function holdGithub() {
  let go = () => {};
  let ask = () => {};
  const asked = new Promise<void>((resolve) => {
    ask = resolve;
  });
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  w.github.before = async (args) => {
    if (args[1] !== "view") return;
    ask();
    await held;
  };
  return { asked, go };
}

/** Approves a ticket and looks once its undo time has passed: its start stops just before the claim. */
async function startHeld(number: number) {
  const { asked, go } = holdGithub();
  await w.approve(number);
  w.pass(UNDO_MS);
  const polled = w.poll();
  await asked;
  return { polled, go };
}

describe("an approval that starts the work", () => {
  it("starts one run, once the undo time has passed", async () => {
    const approved = await w.approve(7);
    expect(approved.body).toMatchObject({ number: 7, state: "approved" });
    const at = new Date(w.clock.now.getTime() + UNDO_MS).toISOString();
    expect(await w.shown(7)).toMatchObject({
      category: "working",
      start: { state: "undo", at, why: null },
    });
    w.pass(UNDO_MS - 1);
    await w.poll();
    expect(startedRuns()).toEqual([]);
    w.pass(1);
    expect((await w.shown(7)).start?.state).toBe("starting");
    await w.poll();
    await w.poll();
    expect(startedRuns()).toEqual([7]);
    expect(await w.shown(7)).toMatchObject({ state: "running", start: null });
    await w.end(7);
    w.pass(HOUR);
    await w.poll();
    expect(w.attempts(7)).toMatchObject([{ attempt: 1, outcome: "pr" }]);
    expect(w.state(7)).toBe("in_review");
  });

  it("answers when its undo time ends, as the board says it", async () => {
    const at = new Date(w.clock.now.getTime() + UNDO_MS).toISOString();
    const { body } = await w.approve(7);
    expect(body).toMatchObject({ number: 7, start: { state: "undo", at, why: null } });
    expect(body.start).toEqual((await w.shown(7)).start);
    expect((await w.approve(8, {})).body).not.toHaveProperty("start");
    expect((await w.approve(9, { start: false })).body).not.toHaveProperty("start");
  });

  it("starts nothing when it is undone in time", async () => {
    await w.approve(7);
    w.pass(UNDO_MS - 1);
    expect((await w.unapprove(7)).body.state).toBe("awaiting_approval");
    w.pass(HOUR);
    await w.poll();
    expect(startedRuns()).toEqual([]);
    expect(await w.shown(7)).toMatchObject({ state: "awaiting_approval", start: null });
  });

  it("is only for an approval that asks for it: any other waits for Run", async () => {
    expect((await w.approve(7, {})).status).toBe(200);
    expect((await w.approve(8, { start: false })).status).toBe(200);
    expect((await w.approve(9, { start: "yes" })).status).toBe(400);
    w.pass(HOUR);
    await w.poll();
    expect(startedRuns()).toEqual([]);
    expect(await w.shown(7)).toMatchObject({ state: "approved", start: null });
    expect(w.state(9)).toBe("awaiting_approval");
  });

  it("isn't revived by a later approval that doesn't ask for a start", async () => {
    await w.approve(7);
    await w.unapprove(7);
    await w.approve(7, {});
    w.pass(HOUR);
    await w.poll();
    expect(startedRuns()).toEqual([]);
  });

  it("covers the next try once its run has failed, and is spent after the last one", async () => {
    await approveAndStart(7);
    for (const _ of ["the second try", "the last look", "nothing more"]) {
      await w.end(7, "it broke");
      w.pass(HOUR);
      await w.poll();
    }
    expect(await w.shown(7)).toMatchObject({ category: "needs_yes", state: "needs_user" });
    expect(startedRuns()).toEqual([7, 7, 7]);
  });
});

describe("a start that can't go yet", () => {
  it("waits for a free slot, says so, and goes by itself, first come first served", async () => {
    await fillSlots();
    for (const number of [9, 10]) {
      expect(await w.shown(number)).toMatchObject({
        category: "working",
        state: "approved",
        start: {
          state: "slot",
          why: "2 runs are going, the most at once; it starts when one ends",
        },
      });
    }
    await w.end(7);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 9]);
    expect((await w.shown(10)).start?.state).toBe("slot");
    await w.end(8);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 9, 10]);
  });

  it("asks GitHub nothing while it waits for a slot", async () => {
    await fillSlots();
    const asked = callsFromNow();
    await w.poll();
    expect(asked).toEqual([]);
  });

  it("can still be undone", async () => {
    await fillSlots();
    expect((await w.unapprove(9)).status).toBe(200);
    await expectNextIs10();
  });

  it("waits for tomorrow at the daily limit, says so, and goes then", async () => {
    await approveAndStart(7);
    await w.end(7);
    w.inStore((store) => store.setAttemptUsd({ repo: REPO, number: 7, attempt: 1 }, 200));
    await approveAndStart(8);
    expect(startedRuns()).toEqual([7]);
    expect(await w.shown(8)).toMatchObject({
      category: "working",
      start: {
        state: "daily_limit",
        why: "$200.00 is spent today and the daily limit is $200; it starts tomorrow",
      },
    });
    w.pass(11 * HOUR); // 23:00
    await w.poll();
    expect(startedRuns()).toEqual([7]);
    w.pass(HOUR);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("tries again when GitHub can't be reached, saying why", async () => {
    w.github.before = async () => {
      throw new Error("gh is offline\u202e");
    };
    await approveAndStart(7);
    expect(await w.shown(7)).toMatchObject({
      state: "approved",
      start: { state: "retrying", why: "gh is offline " },
    });
    w.github.before = async () => {};
    await w.poll();
    expect(startedRuns()).toEqual([]); // not at once: gh is asked again only every so often
    w.pass(60_000);
    await w.poll();
    expect(startedRuns()).toEqual([7]);
  });
});

describe("an engine that can't run workers", () => {
  it("refuses an approval that starts the work, and approves nothing", async () => {
    w.runner.deps.sandbox = false;
    const refused = await w.approve(7);
    expect(refused).toMatchObject({
      status: 503,
      body: { error: expect.stringContaining("sandbox") },
    });
    expect(w.state(7)).toBe("awaiting_approval");
    expect((await w.approve(7, {})).status).toBe(200);
  });

  it("says so on a start another engine left, and keeps it", async () => {
    await w.approve(7);
    w.runner.deps.sandbox = false;
    w.pass(UNDO_MS);
    await w.poll();
    const start = { state: "retrying", why: expect.stringContaining("sandbox") };
    expect(await w.shown(7)).toMatchObject({ state: "approved", start });
    expect(startedRuns()).toEqual([]);
  });
});

describe("a start whose ticket no longer fits", () => {
  it("goes back for a yes when its issue was edited, and never starts", async () => {
    await w.approve(7);
    w.github.issues = [ticket(7, { body: "Something else." })];
    w.pass(UNDO_MS);
    await w.poll();
    const back = await w.shown(7);
    expect(back).toMatchObject({ state: "awaiting_approval", category: "needs_yes", start: null });
    expect(back.reason).toContain("not started: the issue changed since you approved it");
    w.pass(HOUR);
    await w.poll();
    expect(startedRuns()).toEqual([]);
  });

  it("is dropped when a sync takes the ticket back first", async () => {
    await fillSlots();
    w.github.issues = [ticket(9, { labels: [...DOCS_TICKET.slice(0, 4), "size:M"] }), ticket(10)];
    await w.sync();
    expect(await w.shown(9)).toMatchObject({ state: "awaiting_approval", start: null });
    await expectNextIs10();
  });

  it("goes to the user when someone else filed the issue", async () => {
    w.github.issues = [ticket(7, { author: "stranger" })];
    await approveAndStart(7);
    expect(await w.shown(7)).toMatchObject({ state: "needs_user", start: null });
    expect(startedRuns()).toEqual([]);
  });
});

describe("a start at a limit whose ticket no longer fits", () => {
  const edited = () => [ticket(8, { body: "Something else." })];
  /** #7's run has spent the day's money. */
  const spendAll = async () => {
    await approveAndStart(7);
    await w.end(7);
    w.inStore((store) => store.setAttemptUsd({ repo: REPO, number: 7, attempt: 1 }, 200));
  };

  it.each([
    ["edited", edited, "the issue changed since you approved it"],
    ["closed", () => [ticket(8, { state: "CLOSED" })], "its issue is closed"],
  ])("goes back at once when its issue was %s, not tomorrow", async (_, issues, why) => {
    await spendAll();
    await w.approve(8);
    w.github.issues = issues();
    w.pass(UNDO_MS);
    await w.poll();
    expect(await w.shown(8)).toMatchObject({ state: "awaiting_approval", start: null });
    expect((await w.shown(8)).reason).toContain(`not started: ${why}`);
  });

  it("goes back once a sync shows the edit, and asks GitHub nothing until then", async () => {
    await spendAll();
    await approveAndStart(8);
    expect((await w.shown(8)).start?.state).toBe("daily_limit");
    w.github.issues = edited();
    const asked = callsFromNow();
    for (let look = 0; look < 3; look++) await w.poll();
    expect(asked).toEqual([]);
    await w.sync();
    await w.poll();
    expect(await w.shown(8)).toMatchObject({ state: "awaiting_approval", start: null });
  });
});

describe("a run that is still being set up when its engine stops", () => {
  const orphaned = [{ outcome: "orphaned", reason: "the engine stopped" }];

  it("starts no worker, and is recorded before the engine says it is done", async () => {
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.starts.poll(); // claimed, its log still being opened
    expect(w.state(7)).toBe("running");
    expect(await w.runner.shutdown(10_000)).toBe(true);
    expect(w.attempts(7)).toMatchObject(orphaned);
    await w.starts.idle();
    expect(startedRuns()).toEqual([]);
    expect(w.state(7)).toBe("approved"); // it starts once an engine is back
  });

  it("starts no worker when it was claimed after the stop, as by a Run in flight", async () => {
    await w.approve(7, {});
    await w.runner.shutdown(10_000);
    expect((await w.run(7)).body).toMatchObject(orphaned[0] as object);
    expect(startedRuns()).toEqual([]);
  });
});

describe("an engine restart", () => {
  it("during the undo time: the next engine starts it once, when that time is up", async () => {
    await w.approve(7);
    w.pass(UNDO_MS / 2);
    await w.starts.stop();
    const { starts } = w.newEngine();
    await w.poll(starts);
    expect(startedRuns()).toEqual([]);
    expect((await w.shown(7)).start?.state).toBe("undo");
    w.pass(UNDO_MS / 2);
    await w.poll(starts);
    await w.poll(starts);
    await w.poll(w.starts); // the stopped one starts nothing more
    expect(startedRuns()).toEqual([7]);
  });

  it("during the undo time: undo still cancels it", async () => {
    await w.approve(7);
    const { starts } = w.newEngine();
    await w.unapprove(7);
    w.pass(HOUR);
    await w.poll(starts);
    expect(startedRuns()).toEqual([]);
  });

  it("during the wait for a slot: the next engine starts each once, in the same order", async () => {
    await fillSlots();
    await w.starts.stop();
    const { starts } = w.newEngine();
    await w.poll(starts);
    expect(startedRuns()).toEqual([7, 8]);
    await w.end(7);
    await w.poll(starts);
    await w.poll(starts);
    expect(startedRuns()).toEqual([7, 8, 9]);
    expect((await w.shown(10)).start?.state).toBe("slot");
  });

  it("starts nothing in an engine that is stopping, and loses nothing", async () => {
    const github = holdGithub();
    await w.approve(7);
    w.pass(UNDO_MS);
    const polled = w.starts.poll();
    await github.asked;
    const stopped = w.starts.stop();
    github.go();
    await Promise.all([polled, stopped]);
    expect(startedRuns()).toEqual([]);
    expect(await w.shown(7)).toMatchObject({ state: "approved", start: { state: "starting" } });
    await w.poll(w.newEngine().starts);
    expect(startedRuns()).toEqual([7]);
  });
});

describe("one approval never starts two runs", () => {
  it("when two engines look at the same moment", async () => {
    const others = [w.newEngine().starts, w.newEngine().starts];
    const github = holdGithub();
    await w.approve(7);
    w.pass(UNDO_MS);
    const polls = [w.starts, ...others].map((starts) => w.poll(starts));
    await github.asked;
    github.go();
    await Promise.all(polls);
    expect(startedRuns()).toEqual([7]);
    expect(w.attempts(7)).toHaveLength(1);
  });

  it("when Run is pressed during the undo time", async () => {
    await w.approve(7);
    expect((await w.run(7)).status).toBe(200);
    w.pass(UNDO_MS);
    await w.poll();
    expect(startedRuns()).toEqual([7]);
    await w.end(7);
    w.pass(HOUR);
    await w.poll();
    expect(w.attempts(7)).toHaveLength(1);
  });

  it("when Run is pressed as it starts", async () => {
    const github = holdGithub();
    await w.approve(7);
    w.pass(UNDO_MS);
    const polled = w.poll();
    const pressed = w.run(7);
    await github.asked;
    github.go();
    const [, { status }] = await Promise.all([polled, pressed]);
    expect([200, 409]).toContain(status);
    expect(startedRuns()).toEqual([7]);
    expect(w.attempts(7)).toHaveLength(1);
  });

  it("nor any, when it is un-approved as it starts", async () => {
    const { polled, go } = await startHeld(7);
    expect((await w.unapprove(7)).status).toBe(200);
    go();
    await polled;
    expect(startedRuns()).toEqual([]);
    expect(w.state(7)).toBe("awaiting_approval");
  });

  it("nor early, when it is un-approved and approved again as it starts", async () => {
    const { polled, go } = await startHeld(7);
    await w.unapprove(7);
    await w.approve(7); // its own undo time starts now
    go();
    await polled;
    expect(startedRuns()).toEqual([]);
    expect((await w.shown(7)).start?.state).toBe("undo");
    w.pass(UNDO_MS);
    await w.poll();
    await w.poll();
    expect(startedRuns()).toEqual([7]);
  });

  it("nor when the second approval asked for no start", async () => {
    const { polled, go } = await startHeld(7);
    await w.unapprove(7);
    await w.approve(7, {});
    go();
    await polled;
    expect(startedRuns()).toEqual([]);
    expect(await w.shown(7)).toMatchObject({ state: "approved", start: null });
  });
});

describe(`POST ${ROUTES.conductorUnapprove}`, () => {
  it("is refused once the run has started", async () => {
    await approveAndStart(7);
    expect((await w.unapprove(7)).status).toBe(409);
    expect(w.state(7)).toBe("running");
  });
});
