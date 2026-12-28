// What the window says of a newer pstack that iStack didn't take by itself: a card under "Needs you" that opens
// on why, and the user's choice, down to the engine's store.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CatchUp, PstackView, PstackWaiting } from "../../engine/src/api.ts";
import { inStore } from "../../engine/src/conductor/store.ts";
import { noteLook, pstackHome } from "../../engine/src/pstack/in-use.ts";
import { startEngine } from "../../engine/src/server.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";
import { ghUnused } from "../../test-support/github-fake.ts";
import { pstackWorld, ROUTER } from "../../test-support/pstack-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { answerPstack } from "../src/engine-client.ts";

const fake = vi.hoisted(() => ({ drawn: () => import("../../test-support/drawn.ts") }));
vi.mock("../src/window/h.ts", async () => (await fake.drawn()).nothingDrawn);
vi.mock("../src/looks/index.ts", async () => (await fake.drawn()).drawn);
afterEach(closeCore);

const ODD: PstackWaiting = {
  ...{ id: 3, version: "0.15.60", usable: true, changed: "It adds a step" },
  why: ["It sends the code away"],
};

/** A window whose engine says that `waiting` waits. */
async function windowWith(waiting: PstackWaiting | null) {
  const core = await coreWindow(10);
  const { engine, press, view } = core;
  const given = {
    waiting,
    used: null as number | null,
    said: [] as [number, boolean][],
    refuses: false,
  };
  const now = (): PstackView => ({
    ...{ id: given.used, version: "0.15.51", commit: "abc", changed: null },
    waiting: given.waiting,
  });
  const board = engine.board.bind(engine);
  Object.assign(engine, {
    board: async () => ({ ...(await board()), pstack: now() }),
    answerPstack: async (id: number, use: boolean) => {
      if (given.refuses) throw new Error('Engine answered 500: {"error":"the disk is full"}');
      given.said.push([id, use]);
      given.waiting = null;
      given.used = null;
      return now();
    },
  });
  await wait(1_500); // the board is read every second
  return {
    ...{ engine, given, press, view },
    cards: () => view().groups[0]?.cards.map(({ id }) => id),
    open: () => press({ do: "select", ticket: "pstack-update" }),
  };
}

describe("a newer pstack with something odd in it", () => {
  it("is a card under the tickets, and opens on what is odd with both choices", async () => {
    const { cards, open, view } = await windowWith(ODD);
    expect(cards()).toEqual([idOf(10), "pstack-update"]);
    expect(view().groups[0]?.cards[1]).toMatchObject({
      line: "New: It adds a step",
      number: "pstack",
    });
    expect(view().notice).toBeNull();
    await open();
    expect(view().notice).toMatchObject({ action: "Use it", other: "Keep the old one" });
    expect(view().notice?.text).toBe(
      "It sends the code away. So your agents don't use pstack 0.15.60 yet.",
    );
    await open();
    expect(view().notice).toBeNull();
  });

  it.each([
    ["Use it", {}, true],
    ["Keep the old one", { other: true as const }, false],
  ])("goes once the user has said %s", async (_, more, use) => {
    const { cards, given, open, press, view } = await windowWith(ODD);
    await open();
    await press({ do: "notice", ...more });
    await wait(100);
    expect(given.said).toEqual([[3, use]]);
    expect([cards(), view().notice]).toEqual([[idOf(10)], null]);
  });

  it("says how many more there are, and stays when the answer couldn't be noted", async () => {
    const { cards, given, open, press, view } = await windowWith({ ...ODD, why: ["A", "B", "C"] });
    await open();
    expect(view().notice?.text).toContain("A. And 2 more.");
    given.refuses = true;
    await press({ do: "notice" });
    await wait(100);
    expect(view().notice?.text).toContain("the disk is full");
    expect(cards()).toContain("pstack-update");
  });
});

it("one that can't be used leaves nothing to choose: the user only puts it away", async () => {
  const why = ["one of its agents asks for more than iStack lets it"];
  const { given, open, press, view } = await windowWith({ ...ODD, usable: false, why });
  await open();
  expect(view().notice).toMatchObject({ action: "Got it", other: null });
  expect(view().notice?.text).toContain(why[0]);
  await press({ do: "notice" });
  await wait(100);
  expect(given.said).toEqual([[3, false]]);
});

describe("a newer pstack that iStack took by itself", () => {
  const REPORT = {
    ...{ id: "r", reason: "requested", since: null, made_at: "2026-12-24T12:00:00Z", seen: false },
    ...{ empty: false, summary: "pstack updated", waiting: [], merged: [], shipped: [], ready: [] },
    ...{ stuck: [], sent_back: [], working: [], stale: null },
    spent: { usd: 0, by: { plan: 0, money: 0, unknown: 0 }, today_usd: 0, daily_limit_usd: null },
    pstack: { id: 4, version: "0.15.60", changed: "It adds a step", at: "2026-12-24T11:00:00Z" },
  };

  it("is in the report with the way back, which goes once the user took it", async () => {
    const { engine, given, press, view } = await windowWith(null);
    const answer = async () => ({ report: REPORT as unknown as CatchUp });
    Object.assign(engine, { makeCatchUp: answer, seenCatchUp: answer });
    given.used = 4;
    await wait(1_500);
    await press({ do: "panel", panel: "report" }, { do: "makeReport" });
    await wait(100);
    const entry = () => view().report.report?.groups.find(({ id }) => id === "pstack")?.entries[0];
    expect(entry()).toMatchObject({ number: "pstack", title: "0.15.60", notes: [] });
    expect(entry()?.why).toContain("What is new: It adds a step.");
    const [back] = entry()?.buttons ?? [];
    expect(back?.label).toBe("Go back to the pstack before this one");
    if (back) await press(back.intent);
    await wait(100);
    expect(given.said).toEqual([[4, false]]);
    expect(entry()).toMatchObject({ buttons: [], notes: ["Your agents don't use it any more."] });
  });
});

it("says when no look for a newer one has worked for a week, which the user only puts away", async () => {
  const why = ["iStack couldn't look for a newer pstack since December 17"];
  const none = { id: 0, version: "", usable: false, changed: "", why };
  const { given, open, press, view } = await windowWith(none);
  expect(view().groups[0]?.cards[1]?.title).toBe("iStack can't look for a newer pstack");
  await open();
  expect(view().notice).toMatchObject({
    ...{ action: "Got it", other: null },
    text: `${why[0]}. Your agents go on with the one they have.`,
  });
  await press({ do: "notice" });
  await wait(100);
  expect(given.said).toEqual([[0, false]]);
});

it("shows no card while nothing waits", async () => {
  expect((await windowWith(null)).cards()).toEqual([idOf(10)]);
});

it("the choice goes through the app's own call to the engine, and runs work by it", async () => {
  vi.useRealTimers();
  const w = await pstackWorld();
  w.world.says = [{ changed: "It adds a step", odd: [{ file: "a.md", why: "It is odd" }], usd: 1 }];
  await w.change({ [ROUTER]: (was) => `${was}\nAnswer in one line.\n` });
  await w.nextDay();
  const server = await startEngine({
    ...{ port: 0, repo: "owner/repo", build: "test", gh: ghUnused, registryFile: REGISTRY },
    ...{ settingsFile: w.settingsFile, ledgerFile: `${w.state}/ledger.jsonl` },
    ticketsFile: w.storeFile,
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await expect(answerPstack(url, 99, true)).rejects.toThrow(/Engine answered 404/);
    const id = inStore(w.storeFile, (store) => store.openUpdates()).length || 1;
    const view = await answerPstack(url, id, true);
    expect(view).toMatchObject({ waiting: null, changed: "It adds a step" });
    expect((await w.using()).router).toContain("Answer in one line.");
    await expect(answerPstack(url, id, true)).rejects.toThrow(/Engine answered 404/);
    // That no look works is put away too, and there is nothing to use.
    const [first, last] = [new Date(0), new Date(8 * 24 * 3_600_000)];
    for (const at of [first, last]) await noteLook(pstackHome(w.storeFile), at);
    expect((await w.view()).waiting?.id).toBe(0);
    await expect(answerPstack(url, 0, true)).rejects.toThrow(/Engine answered 404/);
    expect((await answerPstack(url, 0, false)).waiting).toBeNull();
  } finally {
    await new Promise((done) => server.close(done));
  }
}, 20_000);
