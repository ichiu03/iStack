// How long the user looks at a page that waits for their yes (app/src/window/core-looking.ts), on a clock
// the test moves.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardTicket, BoardWaiting, LookedAt } from "../../engine/src/api.ts";
import { boardOf, waits } from "../../test-support/page-lists.ts";
import type { IstackBridge } from "../src/bridge.ts";
import { lookingPart } from "../src/window/core-looking.ts";
import { firstState } from "../src/window/core-state.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-24T09:00:00Z"), toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

/** A window on finished #7 (PR 107), and #8 that waits for a yes to start; the user is at it. */
function world(waiting: Partial<BoardWaiting> = { for: "check" }) {
  const ticket = (number: number, pr: number | null, state: string) => {
    const own = { repo: "octo/demo", number, pr, state, title: `T${number}` };
    return { ...own, category: "needs_yes" } as unknown as BoardTicket;
  };
  const tickets = [ticket(7, 107, "in_review"), ticket(8, null, "awaiting_approval")];
  const [done, next] = tickets as [BoardTicket, BoardTicket];
  const state = firstState();
  state.status = null;
  state.board = boardOf(tickets, { waiting: [waits(done, waiting), waits(next)] });
  state.selected = "octo/demo#7";
  const told = new Map<string, LookedAt & { number: number }>();
  const at = { present: true, offline: "", shown: true };
  const bridge = {
    present: async () => at.present,
    looked: async ({ number }: { number: number }, one: LookedAt) => {
      if (at.offline) throw new Error(at.offline);
      told.set(one.visit, { number, ...one });
    },
  };
  const deps = { state, bridge: bridge as unknown as IstackBridge };
  const looking = lookingPart({ ...deps, shown: () => at.shown });
  /** `seconds` go by, the window ticking each second; the user touches it at the end when they `touch`. */
  const pass = async (seconds: number, touch = false) => {
    for (let i = 1; i <= seconds; i += 1) {
      vi.setSystemTime(Date.now() + SECOND);
      if (touch && i === seconds) state.touched = Date.now();
      await looking.tick();
    }
  };
  /** The seconds the engine has been told of, a visit each. */
  const seconds = () => [...told.values()].map(({ ms }) => ms / SECOND);
  return { state, at, told, looking, pass, seconds };
}

it("counts from when the page came up to the user's last touch of the window", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(30, true);
  await w.pass(45, true);
  await w.pass(20); // and then nothing: they may have gone
  expect(w.seconds()).toEqual([75]);
  expect([...w.told.values()]).toMatchObject([{ number: 7, pr: 107, waits: "check" }]);
});

it("doesn't count a page left open: a stretch of over two minutes without a touch", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(10, true);
  await w.pass(121, true); // back after a while
  await w.pass(5, true);
  expect(w.seconds()).toEqual([15]);
  await w.pass(120, true); // a long read is still a read
  expect(w.seconds()).toEqual([135]);
});

it("counts no time while another repo is on show; back again is another visit", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(20, true);
  w.at.shown = false;
  await w.pass(60, true);
  w.at.shown = true;
  await w.looking.tick();
  await w.pass(5, true);
  expect(w.seconds()).toEqual([20, 5]);
});

it("doesn't count while other windows are in front or the screen is locked; back again is another visit", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(20, true);
  w.at.present = false;
  await w.pass(60, true);
  w.at.present = true;
  await w.pass(1);
  await w.pass(7, true);
  expect(w.seconds()).toEqual([20, 7]);
});

it("doesn't count the time the computer slept", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(20, true);
  vi.setSystemTime(Date.now() + 90 * SECOND);
  w.state.touched = Date.now();
  await w.looking.tick();
  await w.pass(4, true);
  expect(w.seconds()).toEqual([24]);
});

it("counts no other page, nor this one with a panel over it or without the engine", async () => {
  const w = world();
  const away: [string, () => void, () => void][] = [
    ["a ticket that waits to start", () => pick(8), () => pick(7)],
    ["a panel", () => Object.assign(w.state, { panel: "results" }), () => pick(7)],
    [
      "no engine",
      () => Object.assign(w.state, { status: { state: "lost", text: "" } }),
      () => pick(7),
    ],
  ];
  const pick = (number: number) =>
    Object.assign(w.state, { selected: `octo/demo#${number}`, panel: null, status: null });
  for (const [, go] of away) {
    pick(7);
    go();
    await w.looking.tick();
    await w.pass(30, true);
    pick(7);
  }
  expect(w.seconds()).toEqual([]);

  for (const kind of ["yes", "clash", "stopped"] as BoardWaiting["for"][]) {
    const other = world({ for: kind });
    await other.looking.tick();
    await other.pass(30, true);
    expect(other.seconds(), kind).toEqual([]);
  }
});

it("counts what the user looked at until they turned to another ticket", async () => {
  const w = world();
  await w.looking.tick();
  await w.pass(9, true);
  vi.setSystemTime(Date.now() + SECOND);
  Object.assign(w.state, { touched: Date.now(), selected: "octo/demo#8" }); // pressed its card
  await w.looking.tick();
  await w.pass(MINUTE / SECOND, true);
  expect(w.seconds()).toEqual([10]);
});

it("says that it waits for the label, and counts another pull request of the ticket by itself", async () => {
  const w = world({ for: "label" });
  await w.looking.tick();
  await w.pass(5, true);
  const [done] = w.state.board?.waiting ?? [];
  Object.assign(done ?? {}, { pr: 109, for: "check" });
  await w.pass(1);
  await w.pass(6, true);
  expect([...w.told.values()]).toMatchObject([
    { pr: 107, waits: "label", ms: 5_000 },
    { pr: 109, waits: "check", ms: 6_000 },
  ]);
});

it("tells the engine once it is back what it couldn't tell it, and never again what it refused", async () => {
  const w = world();
  await w.looking.tick();
  w.at.offline = "fetch failed";
  await w.pass(5, true);
  w.at.present = false;
  await w.pass(1);
  expect(w.seconds()).toEqual([]);
  w.at.offline = "";
  await w.pass(1);
  expect(w.seconds()).toEqual([5]);

  w.at.present = true;
  await w.pass(1);
  w.at.offline = 'Engine answered 400: {"error":"no"}';
  await w.pass(5, true);
  w.at.present = false;
  await w.pass(1);
  w.at.offline = "";
  await w.pass(3);
  expect(w.seconds()).toEqual([5]);
});
