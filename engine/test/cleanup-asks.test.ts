// The question about work that is only on this Mac, as the user meets it: on the board while there is
// something to answer, whatever became of its issue on GitHub (sync.ts, route.ts), and in the report of
// what they missed (catch-up.ts). Over real runs with real git and a pretend `claude` and GitHub.
import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CleanupWorld,
  cleanupWorld,
  HOLDS,
  KEY,
  REFUSED,
} from "../../test-support/cleanup-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import type { BoardTicket } from "../src/api.ts";
import { catchUp } from "../src/conductor/catch-up.ts";
import { CLOSED_MS, Cleanups } from "../src/conductor/cleanup.ts";
import { readPage } from "../src/conductor/page.ts";

const RUNS = { timeout: 60_000 };
let w: CleanupWorld;
let x: CleanupWorld["x"];
beforeEach(async () => {
  w = await cleanupWorld();
  x = w.x;
});
afterEach(() => x.close());

const look = () => new Cleanups({ runner: x.runner, temp: w.temp }).look();
const shown = async (): Promise<BoardTicket | undefined> => x.shown();
/** What becomes of its issue on GitHub, which the engine then reads and routes by. */
async function onGithub(change: object) {
  Object.assign(x.github.issue, change);
  await x.sync();
}
const CLOSED = {
  state: "CLOSED",
  closedAt: new Date(Date.now() - CLOSED_MS - 60_000).toISOString(),
};

describe("a ticket that asks about its work", RUNS, () => {
  it("stays on the board once its issue is closed while it waited, until that is answered", async () => {
    await x.run(REFUSED);
    await onGithub(CLOSED);
    expect(x.read((store) => store.ticket(KEY.repo, 7))).toMatchObject({
      ...{ state: "new", github: "closed" },
    });
    const copies = [expect.objectContaining({ attempt: 1, holds: HOLDS, going: false })];
    expect(await shown()).toMatchObject({ category: "needs_yes", state: "new", copies });
    await look();
    expect(await shown()).toMatchObject({ category: "needs_yes", copies });
    w.answer("delete");
    await look();
    expect([await shown(), existsSync(w.copyOf())]).toEqual([undefined, false]);
  });

  it("stays there too when the issue lost its label, but not for a copy the user keeps", async () => {
    await x.run(REFUSED);
    await onGithub({ labels: [] });
    expect(await shown()).toMatchObject({ category: "needs_yes", github: "unlabelled" });
    w.answer("keep");
    expect(await shown()).toBeUndefined();
  });

  it("asks there about the work saved for its next try, once it is closed without a merge", async () => {
    await w.outOfMoney();
    await onGithub(CLOSED);
    expect(await shown()).toBeUndefined();
    await look();
    const print = x.read((store) => store.keptSaved(KEY))?.print;
    const question = { attempt: null, holds: "2 commits", print, path: null, going: false };
    expect((await shown())?.copies).toEqual([question]);
    x.read((store) => store.answerSaved(KEY, print ?? "", "delete"));
    expect((await shown())?.copies).toEqual([{ ...question, going: true }]);
    await look();
    expect([await shown(), w.refs()]).toEqual([undefined, []]);
  });
});

const source = () => ({
  ...{ repo: KEY.repo, storeFile: x.file("conductor.db"), registryFile: REGISTRY },
  ...{ settingsFile: x.file("settings"), gh: x.runner.deps.gh, now: () => new Date() },
});

describe("what waits for the user on the page", RUNS, () => {
  /** What the page and the report say waits; they agree. */
  const waits = async () => {
    const { waiting, tickets } = await readPage(source());
    const said = waiting.map(({ number, for: what }) => [number, what]);
    const now = await catchUp(source(), "requested");
    expect(now.waiting.map((one) => [one.number, one.for])).toEqual(said);
    return [said, tickets.map(({ number }) => number)];
  };

  it("has the question once, whatever its ticket is doing", async () => {
    await x.run(REFUSED);
    await onGithub(CLOSED);
    expect(await waits()).toEqual([[[7, "copy"]], [7]]);
    const states = ["approved", "running", "in_review", "merged"] as const;
    for (const state of ["awaiting_approval", ...states] as const) {
      x.read((store) => store.setState(KEY.repo, 7, state, new Date()));
      const what = state === "awaiting_approval" ? "yes" : "copy";
      expect(await waits()).toEqual([[[7, what]], [7]]);
    }
  });

  it("has it as a word beside what main waits for, under the merged ticket both are about", async () => {
    await x.run(REFUSED);
    x.read((store) => {
      for (const state of ["running", "in_review", "merged"] as const)
        store.setState(KEY.repo, 7, state, new Date());
      store.watchMerge({ ...KEY, pr: 9 }, new Date());
      const row = store.mainWatch(KEY.repo, 9);
      if (row) store.putWatch({ ...row, state: "broke", red: true, stuck: "its checks never ran" });
    });
    expect(await waits()).toEqual([[[7, "main"]], [7]]);
    const [one] = (await readPage(source())).waiting;
    expect(one?.notes).toEqual([expect.stringContaining(`It holds ${HOLDS}.`)]);
  });

  it("has no more of one that is given up, which iStack then deletes", async () => {
    await x.run(REFUSED);
    await onGithub(CLOSED);
    w.answer("delete");
    expect(await waits()).toEqual([[], [7]]);
    expect(await shown()).toMatchObject({ category: "working", state: "new" });
  });
});

describe("the report of what the user missed", RUNS, () => {
  const report = () => catchUp(source(), "requested");

  it("says that the question waits, also once its ticket is closed or merged", async () => {
    await x.run(REFUSED);
    await onGithub(CLOSED);
    const { id, waiting, summary } = await report();
    expect(waiting).toMatchObject([
      { number: 7, for: "copy", why: `It holds ${HOLDS}.`, recommended: { pick: null } },
    ]);
    expect(waiting[0]?.todo).toBe("Keep that work, or delete it for good.");
    expect(summary).toMatch(/^1 waits for you \(1 with work only on this Mac\); /);
    // Nothing is new about it the next time, and it still waits.
    x.read((store) => store.seeCatchUp(KEY.repo, id, new Date().toISOString()));
    expect(await report()).toMatchObject({
      ...{ empty: true, waiting: [{ for: "copy" }] },
      summary: expect.stringMatching(/^Nothing happened since .*; 1 waits for you /),
    });
    w.answer("keep");
    expect(await report()).toMatchObject({ waiting: [] });
  });

  it("still says where the ticket is, unless it is only there for the question", async () => {
    await x.run(REFUSED);
    await onGithub(CLOSED);
    const { id } = await report();
    // What went wrong with it is no news from here on.
    x.read((store) => store.seeCatchUp(KEY.repo, id, new Date().toISOString()));
    const elsewhere = async () => (await report()).working.map(({ number }) => number);
    expect(await elsewhere()).toEqual([]);
    for (const state of ["awaiting_approval", "approved", "running"] as const)
      x.read((store) => store.setState(KEY.repo, 7, state, new Date()));
    expect(await elsewhere()).toEqual([7]);
    expect((await report()).waiting).toMatchObject([{ number: 7, for: "copy" }]);
  });

  it("says it with what else the ticket waits for", async () => {
    await x.run(REFUSED);
    x.read((store) => store.setState(KEY.repo, 7, "awaiting_approval", new Date()));
    const { waiting } = await report();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.for).toBe("yes");
    expect(waiting[0]?.notes).toEqual([
      expect.stringMatching(/only on this Mac.* It holds \d commit/),
    ]);
  });
});
