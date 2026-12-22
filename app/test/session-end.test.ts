// What quitting does with merging by itself on and off, whatever the engine does, with the app, the
// engine and the clock the test's own.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionEnd, WAIT_MS } from "../src/session-end.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const never = () => new Promise<never>(() => {});

/** An app as Electron runs one: `quit` tells of it first, and ends the app unless that is refused. */
function app(engine: () => Promise<unknown>, on = true) {
  const said: string[] = [];
  let left = false;
  const quit = () => {
    const preventDefault = vi.fn();
    ending.quitting({ preventDefault });
    if (!preventDefault.mock.calls.length) left = true;
  };
  const ending = sessionEnd({
    isOn: () => on,
    report: () => {
      said.push("report");
      return engine();
    },
    hide: () => void said.push("hide"),
    quit,
  });
  return { said, quit, shutdown: ending.shutdown, leaving: ending.leaving, left: () => left };
}

it("with it off, quits at once and asks for nothing", () => {
  const { said, quit, left } = app(never, false);
  quit();
  expect([left(), said]).toEqual([true, []]);
});

it("with it on, asks for one report, hides the window at once, and quits when it is made", async () => {
  const { promise, resolve: made } = Promise.withResolvers<void>();
  const { said, quit, left } = app(() => promise);
  quit();
  expect([left(), said]).toEqual([false, ["report", "hide"]]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(left()).toBe(false);
  made();
  await vi.advanceTimersByTimeAsync(0);
  expect([left(), said]).toEqual([true, ["report", "hide"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("quits within 6 seconds of an engine that never answers", async () => {
  const { quit, left } = app(never);
  quit();
  await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
  expect(left()).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(left()).toBe(true);
  expect(WAIT_MS).toBeLessThanOrEqual(6_000);
});

it("quits at once when the engine is gone or answers with an error", async () => {
  const { quit, left } = app(async () => {
    throw new Error("fetch failed");
  });
  quit();
  await vi.advanceTimersByTimeAsync(0);
  expect(left()).toBe(true);
});

it("a second quit while the first waits asks for nothing more, and changes nothing", async () => {
  const { said, quit, left } = app(never);
  quit();
  await vi.advanceTimersByTimeAsync(3_000);
  quit();
  expect(left()).toBe(false);
  await vi.advanceTimersByTimeAsync(3_000);
  expect([left(), said]).toEqual([true, ["report", "hide"]]);
});

it("is leaving from the moment a quit begins, so what still comes in isn't taken as seen", () => {
  for (const on of [true, false]) {
    const { quit, leaving } = app(never, on);
    expect(leaving()).toBe(false);
    quit();
    expect(leaving()).toBe(true);
  }
});

it("never holds up a shutdown: not one that comes first, nor one while a quit waits", async () => {
  const first = app(never);
  first.shutdown();
  first.quit();
  expect([first.left(), first.said]).toEqual([true, ["report"]]);

  const during = app(never);
  during.quit();
  during.shutdown();
  expect([during.left(), during.said]).toEqual([true, ["report", "hide"]]);
  await vi.advanceTimersByTimeAsync(WAIT_MS);
  expect(during.said).toHaveLength(2);
});
