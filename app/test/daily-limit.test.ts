// The switch for the daily money limit, which every look draws from the core's settings: what it says
// of the limit, today's spend and what those dollars are, and what pressing it does.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DailyLimitSetting } from "../../engine/src/api.ts";
import { startEngine } from "../../engine/src/server.ts";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";
import { ghUnused } from "../../test-support/github-fake.ts";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { putDailyLimit } from "../src/engine-client.ts";
import { IDS } from "../src/window/view.ts";

vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
afterEach(closeCore);
vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);

const PLAN = "Claude plan usage at API prices, not a charge";
const LIMIT: DailyLimitSetting = {
  ...{ daily_limit: "on", limit_usd: 200, today_usd: 12.5, held_usd: 0, cost: "plan" },
};

/** The settings of a window whose engine has the limit as `over` says, or can't read it (null). */
async function settingsWith(over: Partial<DailyLimitSetting> | null = {}) {
  const { engine, press, view } = await coreWindow(10);
  const given = { now: over && { ...LIMIT, ...over }, saved: [] as string[] };
  const board = engine.board.bind(engine);
  const setDailyLimit = async (daily_limit: "on" | "off") => {
    given.saved.push(daily_limit);
    given.now = { ...LIMIT, ...over, daily_limit };
    return given.now;
  };
  const withLimit = async () => ({
    ...(await board()),
    ...(given.now && { daily_limit: given.now }),
  });
  Object.assign(engine, { board: withLimit, setDailyLimit });
  const shown = () => view().settings.toggles.find((one) => one.id === "daily_limit");
  await wait(1_500); // the board is read every second
  return {
    ...{ engine, given, shown, error: () => view().settings.error },
    flip: () => press({ do: "toggle", id: "daily_limit" }),
  };
}

describe("the daily money limit's switch", () => {
  it("is on, with the amount, today's spend, and that it is plan usage and no charge", async () => {
    const { shown } = await settingsWith();
    expect(shown()).toEqual({
      ...{ id: "daily_limit", label: "Daily money limit", on: true, disabled: false },
      hint: `$12.50 of $200.00 spent today. ${PLAN}`,
    });
  });

  it("says what is set aside for work going on, apart from what is spent", async () => {
    const { shown } = await settingsWith({ held_usd: 15 });
    expect(shown()?.hint).toContain(
      "$12.50 of $200.00 spent today, $15.00 set aside for work going on. ",
    );
  });

  it.each([
    ["charge", "These are real charges"],
    ["mixed", "Part Claude plan usage at API prices, part real charges"],
    ["unknown", "iStack can't tell whether this is plan usage or real charges"],
  ] as const)("says what the dollars are: %s", async (cost, says) => {
    const { shown } = await settingsWith({ cost });
    expect(shown()?.hint?.endsWith(`today. ${says}`)).toBe(true);
  });

  it("turns the limit off and on, and says what each means", async () => {
    const { given, shown, flip } = await settingsWith();
    await flip();
    expect([given.saved, shown()?.on]).toEqual([["off"], false]);
    expect(shown()?.hint).toBe(`Off: nothing waits at $200.00. $12.50 spent today. ${PLAN}`);
    await flip();
    expect([given.saved, shown()?.on]).toEqual([["off", "on"], true]);
  });

  it("stays as it was when it can't be saved, and says why", async () => {
    const { engine, shown, error, flip } = await settingsWith();
    const full = async () => {
      throw new Error('Engine answered 500: {"error":"the disk is full"}');
    };
    Object.assign(engine, { setDailyLimit: full });
    await flip();
    expect([shown()?.on, error()]).toEqual([true, "Couldn't save: the disk is full"]);
  });

  it("shows as on, and can't be pressed, while the engine can't tell", async () => {
    const { shown } = await settingsWith(null);
    expect(shown()).toMatchObject({ on: true, disabled: true, hint: null });
  });
});

it("is saved through the app's own call to the engine", async () => {
  const settingsFile = await tempSettingsFile();
  const beside = (name: string) => settingsFile.replace(/[^/]+$/, name);
  const files = { ledgerFile: beside("ledger.jsonl"), ticketsFile: beside("conductor.db") };
  const server = await startEngine({
    ...{ ...files, settingsFile, port: 0, registryFile: REGISTRY, gh: ghUnused },
    ...{ repo: "owner/repo", build: "test" },
  });
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}`;
  expect(await putDailyLimit(url, "off")).toMatchObject({ daily_limit: "off", today_usd: 0 });
  expect((await putDailyLimit(url, "on")).daily_limit).toBe("on");
  await expect(putDailyLimit(url, "maybe" as "on")).rejects.toThrow(/Engine answered 400/);
  await new Promise((done) => server.close(done));
});

it("what GitHub says once asked is scrolled into view, with the settings a row longer", async () => {
  const { engine, on, press } = await coreWindow(10);
  engine.offline = "GitHub couldn't be reached";
  await press({ do: "panel", panel: "settings" }, { do: "syncNow" });
  expect(on.revealed.at(-1)).toBe(`:has(> [data-testid="${IDS.sync}"])`);
});
