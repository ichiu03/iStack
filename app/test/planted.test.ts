// What the window says of the changes iStack gives its own check that are wrong on purpose: a card
// under "Needs you" for one the check passed, the switch for them, and their part of the report.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CatchUp, PlantedMiss, PlantedSetting } from "../../engine/src/api.ts";
import { startEngine } from "../../engine/src/server.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";
import { ghUnused } from "../../test-support/github-fake.ts";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { putPlanted, seePlanted } from "../src/engine-client.ts";
import { IDS } from "../src/window/view.ts";

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
afterEach(closeCore);
vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);

const MISS: PlantedMiss = {
  ...{ id: 4, title: "Double a number", how: "its answers are written out by hand" },
  ...{ wrong: "It doubles only 2.", said: "It works.", at: "2026-12-01T10:00:00Z" },
};
const SETTING: PlantedSetting = {
  ...{ planted: "on", every: 20, missed: [MISS] },
  last: { caught: 4, held: 0, missed: 1, unknown: 0 },
};

/** A window whose engine has the setting as `over` says, or can't read it (null). */
async function windowWith(over: Partial<PlantedSetting> | null = {}, tickets = [10, 11]) {
  const core = await coreWindow(...tickets);
  const { engine, press, view } = core;
  const given = { now: over && { ...SETTING, ...over }, did: [] as string[], refuses: false };
  const board = engine.board.bind(engine);
  const change = (more: Partial<PlantedSetting>, did: string) => {
    if (given.refuses) throw new Error('Engine answered 500: {"error":"the disk is full"}');
    given.did.push(did);
    given.now = { ...SETTING, ...given.now, ...more };
    return given.now;
  };
  Object.assign(engine, {
    board: async () => ({ ...(await board()), ...(given.now && { planted: given.now }) }),
    setPlanted: async (planted: "on" | "off") => change({ planted }, planted),
    seePlanted: async (id: number) => change({ missed: [] }, `seen ${id}`),
  });
  await wait(1_500); // the board is read every second
  const needs = () => view().groups[0];
  return {
    ...{ ...core, given, needs, view },
    toggle: () => view().settings.toggles.find((one) => one.id === "planted"),
    cards: () => needs()?.cards.map(({ id }) => id),
    open: () => press({ do: "select", ticket: "planted-4" }),
  };
}

describe("a mistake the check passed", () => {
  it("is a card under the tickets that need the user, and changes nothing about them", async () => {
    const { cards, needs, view } = await windowWith();
    expect(cards()).toEqual([idOf(10), idOf(11), "planted-4"]);
    expect(needs()).toMatchObject({ count: 3 });
    expect(needs()?.cards[2]).toEqual({
      ...{ id: "planted-4", number: "Check", title: "The final check passed a mistake" },
      ...{ line: "Made on purpose: Double a number", tag: null, tone: "problem" },
      ...{ agent: null, selected: false },
    });
    expect([view().ticket?.number, view().notice]).toEqual(["#10", null]);
  });

  it("opens on what was wrong and that none of it is in the project, and closes again", async () => {
    const { open, view, engine, on } = await windowWith();
    await open();
    expect(view().notice).toMatchObject({ tone: "error", action: "Got it" });
    const text = view().notice?.text;
    for (const part of [
      "the final check passed a change that was wrong on purpose",
      "It doubles only 2.",
      "None of it is in your project",
    ])
      expect(text).toContain(part);
    expect(on.revealed.at(-1)).toBe(`[data-testid="${IDS.notice}"]`);
    expect(view().ticket?.number).toBe("#10");
    await open();
    expect(view().notice).toBeNull();
    expect(engine.writes).toEqual([]);
  });

  it("makes way for the ticket the user turns to", async () => {
    const { open, press, view } = await windowWith();
    await open();
    expect(view().notice?.action).toBe("Got it");
    await press({ do: "select", ticket: idOf(11) });
    expect([view().ticket?.number, view().notice]).toEqual(["#11", null]);
  });

  it("goes once the user has read it", async () => {
    const { open, press, given, cards, view } = await windowWith();
    await open();
    await press({ do: "notice" });
    expect(given.did).toEqual(["seen 4"]);
    expect([cards(), view().notice]).toEqual([[idOf(10), idOf(11)], null]);
  });

  it("stays when that can't be saved, and says why", async () => {
    const { open, press, given, cards, view } = await windowWith();
    given.refuses = true;
    await open();
    await press({ do: "notice" });
    expect(view().notice?.text).toBe("Couldn't put that away: the disk is full");
    expect(cards()).toContain("planted-4");
    await press({ do: "notice" }); // OK
    expect(view().notice?.action).toBe("Got it");
  });

  it("is what the heading goes to when no ticket needs the user", async () => {
    const { press, on, cards, view } = await windowWith({}, []);
    expect(cards()).toEqual(["planted-4"]);
    await press({ do: "openGroup", category: "needs_yes" });
    expect([on.focused, view().notice]).toEqual(['[data-ticket="planted-4"]', null]);
  });
});

describe("the switch", () => {
  it("says how often, that it counts toward the limit, and how the last ones went", async () => {
    const { toggle } = await windowWith();
    expect(toggle()).toEqual({
      ...{ id: "planted", label: "Test the final check", on: true, disabled: false },
      hint: "After about every 20 checks, iStack gives its final check a change that is wrong on purpose, and tells you if it passes. It counts toward the daily limit. Of the last 5: 4 caught, 1 missed",
    });
  });

  it.each([
    [{ caught: 0, held: 0, missed: 0, unknown: 0 }, "the daily limit."],
    [
      { caught: 1, held: 2, missed: 0, unknown: 3 },
      "Of the last 6: 1 caught, 2 left to you, 0 missed, 3 didn't finish",
    ],
  ])("after %o ends with: %s", async (last, says) => {
    const { toggle } = await windowWith({ last });
    expect(toggle()?.hint?.endsWith(says)).toBe(true);
  });

  it("turns them off and on, and stays when it can't be saved", async () => {
    const { toggle, press, given, view } = await windowWith();
    const flip = () => press({ do: "toggle", id: "planted" });
    await flip();
    expect([given.did, toggle()?.on]).toEqual([["off"], false]);
    expect(toggle()?.hint).toBe(
      "Off: nothing tests whether the final check still catches mistakes",
    );
    await flip();
    expect([given.did, toggle()?.on]).toEqual([["off", "on"], true]);
    given.refuses = true;
    await flip();
    expect([toggle()?.on, view().settings.error]).toEqual([
      true,
      "Couldn't save: the disk is full",
    ]);
  });

  it("isn't there while the engine can't say, and nor is any card", async () => {
    const { given, toggle, cards } = await windowWith();
    expect([toggle()?.on, cards()?.length]).toEqual([true, 3]);
    given.now = null;
    await wait(1_500);
    expect([toggle(), cards()]).toEqual([undefined, [idOf(10), idOf(11)]]);
  });
});

it("the report has a part on them, with the reviewer's words as its own", async () => {
  const { engine, press, view } = await windowWith();
  const none = { usd: 0, by: { plan: 0, money: 0, unknown: 0 }, today_usd: 0 };
  const report = {
    ...{ id: "r", reason: "requested", since: null, made_at: MISS.at, seen: false, empty: false },
    ...{ summary: "1 planted mistake missed", waiting: [], merged: [], shipped: [], ready: [] },
    ...{ stuck: [], sent_back: [], working: [], stale: null, planted_missed: [MISS] },
    spent: { ...none, daily_limit_usd: null },
  };
  const answer = async () => ({ report: report as unknown as CatchUp });
  Object.assign(engine, { makeCatchUp: answer, seenCatchUp: answer });
  await press({ do: "panel", panel: "report" }, { do: "makeReport" });
  await wait(100);
  expect(view().report.report?.groups).toMatchObject([
    {
      ...{ id: "planted", label: "Mistakes the final check passed" },
      entries: [
        {
          what: expect.stringContaining("its answers are written out by hand"),
          ...{ title: MISS.title, why: MISS.wrong, buttons: [] },
          said: expect.stringMatching(/^The reviewer's own words: .*It works\./),
        },
      ],
    },
  ]);
});

it("is saved through the app's own calls to the engine", async () => {
  const settingsFile = await tempSettingsFile();
  const [ledgerFile, ticketsFile] = ["ledger.jsonl", "conductor.db"].map((name) =>
    settingsFile.replace(/[^/]+$/, name),
  ) as [string, string];
  const server = await startEngine({
    ...{ port: 0, repo: "owner/repo", build: "test", gh: ghUnused, registryFile: REGISTRY },
    ...{ settingsFile, ledgerFile, ticketsFile },
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  expect(await putPlanted(url, "off")).toMatchObject({ planted: "off", every: 20, missed: [] });
  expect((await putPlanted(url, "on")).planted).toBe("on");
  await expect(seePlanted(url, 1)).rejects.toThrow(/Engine answered 404/);
  await new Promise((done) => server.close(done));
});
