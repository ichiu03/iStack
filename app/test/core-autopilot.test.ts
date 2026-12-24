// Autopilot in the window (app/src/window/core-autopilot.ts): it presses for the tickets the user saw,
// says for which it is on, and says when a press did nothing. On screen: e2e/autopilot.spec.ts.
import { expect, it, vi } from "vitest";
import type { AutopilotOn, AutopilotTicket, AutopilotView } from "../../engine/src/api.ts";
import { autopilotPart, onAutopilot } from "../src/window/core-autopilot.ts";
import { firstState } from "../src/window/core-state.ts";
import { noticeOf } from "../src/window/core-view.ts";
import type { View } from "../src/window/view.ts";

const ticket = (number: number, waits: string | null = null): AutopilotTicket => ({
  ...{ number, title: `T${number}`, waits },
});
const offering = (version: string, ...tickets: AutopilotTicket[]): AutopilotView => ({
  ...{ on: null, offer: { version, tickets, says: `covers ${tickets.length}` }, held: null },
});
const going = (over: (string | null)[], more: Partial<AutopilotOn> = {}): AutopilotView => ({
  on: {
    ...{ at: "2026-12-24T22:00:00Z", bed: false, words: null, says: "it covers them", mac: null },
    tickets: over.map((one, i) => ({ ...ticket(i + 1), over: one })),
    ...more,
  },
  ...{ offer: null, held: null },
});

/** The part on a board that has `view`, a clock, and an engine that answers what the test says. */
function open(view: AutopilotView) {
  const state = firstState();
  const clock = { now: 10_000 };
  const bridge = {
    autopilotOn: vi.fn(async (_: { version: string; bed: boolean }) => view),
    autopilotOff: vi.fn(async () => view),
  };
  const part = autopilotPart({
    ...{ bridge, state, changed: () => {}, refresh: async () => {}, now: () => clock.now },
  });
  const board = (autopilot: AutopilotView) => {
    state.board = { autopilot, tickets: [], waiting: [], ready: [] } as never;
    part.took();
  };
  board(view);
  const shown = () => part.show({ settings: {} } as View);
  const press = (action: "on" | "bed" | "off") =>
    part.handlers.autopilot({ do: "autopilot", action });
  return { state, clock, bridge, board, shown, press };
}

it("turns on what the user has had on show for a second, and not what just took its place", async () => {
  const w = open(offering("a", ticket(7)));
  w.clock.now += 5_000;
  w.board(offering("b", ticket(7), ticket(8)));
  await w.press("on");
  expect(w.bridge.autopilotOn).not.toHaveBeenCalled();
  expect(w.shown().settings.autopilot?.error).toMatch(/just changed/);
  w.clock.now += 1_000;
  await w.press("bed");
  expect(w.bridge.autopilotOn.mock.calls).toEqual([[{ version: "b", bed: true }]]);
  expect(w.shown().settings.autopilot?.error).toBeNull();
});

it("isn't turned on again by a press that comes within a second of turning it off", async () => {
  const w = open({ ...going([null]), offer: offering("a", ticket(1)).offer });
  w.clock.now += 5_000;
  w.bridge.autopilotOff.mockImplementation(async () => {
    w.clock.now += 5_000; // however long that took
    return offering("a", ticket(1));
  });
  await w.press("off");
  w.board(offering("a", ticket(1)));
  for (const again of ["on", "bed"] as const) {
    w.clock.now += 400;
    await w.press(again);
    expect(w.shown().settings.autopilot?.error).toMatch(/just went off/);
  }
  expect(w.bridge.autopilotOn).not.toHaveBeenCalled();
  w.clock.now += 300;
  await w.press("on");
  expect(w.bridge.autopilotOn).toHaveBeenCalledTimes(1);
});

it("isn't turned on by a press meant for a Turn off that went as autopilot ended another way", async () => {
  const w = open({ ...going([null]), offer: offering("a", ticket(1)).offer });
  w.clock.now += 5_000;
  w.board(offering("a", ticket(1))); // Alfred turned it off, or it ended by itself
  w.clock.now += 50;
  await w.press("on");
  expect(w.shown().settings.autopilot?.error).toMatch(/just went off/);
  w.clock.now += 900;
  w.board(offering("a", ticket(1))); // read again: still off, and since then
  await w.press("bed");
  expect(w.bridge.autopilotOn).not.toHaveBeenCalled();
  w.clock.now += 50;
  await w.press("on");
  expect(w.bridge.autopilotOn).toHaveBeenCalledTimes(1);
});

it("counts from when the window shows it off, when the board couldn't be read right after", async () => {
  const w = open({ ...going([null]), offer: offering("a", ticket(1)).offer });
  w.clock.now += 5_000;
  await w.press("off"); // the read after it failed: "Turn off" is still there
  w.clock.now += 5_000;
  w.board(offering("a", ticket(1)));
  w.clock.now += 50;
  await w.press("on");
  expect(w.bridge.autopilotOn).not.toHaveBeenCalled();
  w.clock.now += 950;
  await w.press("on");
  expect(w.bridge.autopilotOn).toHaveBeenCalledTimes(1);
});

it("says what still goes on once it is off, until the user has read it", async () => {
  const w = open(going([null]));
  const still = "GitHub was already asked to merge #1, so that may still go in.";
  w.bridge.autopilotOff.mockResolvedValue({ ...offering("a"), still });
  await w.press("off");
  expect(noticeOf(w.state)?.notice).toEqual({
    ...{ text: `Autopilot is off. ${still}`, tone: "info", action: "OK" },
  });
  await w.press("off");
  w.bridge.autopilotOff.mockResolvedValue(offering("a"));
  await w.press("off");
  expect(noticeOf(w.state)).toBeNull();
});

it("has nothing to press while no ticket is approved, and says what to do", async () => {
  const w = open({ on: null, offer: null, held: null });
  expect(w.shown()).toMatchObject({
    autopilot: null,
    settings: {
      autopilot: { buttons: [], says: expect.stringContaining("Approve a ticket first") },
    },
  });
  await w.press("on");
  expect(w.bridge.autopilotOn).not.toHaveBeenCalled();
});

it.each([
  [[null], "Autopilot is on for #1"],
  [[null, "Merged", null], "Autopilot is on for #1 and #3"],
  [[null, null, null], "Autopilot is on for #1, #2 and #3"],
  [[null, null, null, null, null], "Autopilot is on for #1, #2, #3 and 2 more"],
  [["Merged"], "Autopilot is ending"],
])("says for which tickets it is on: %j", (over, text) => {
  expect(open(going(over)).shown().autopilot?.text).toBe(text);
});

it("says of each ticket what becomes of it, the user's words, and what holds it up", () => {
  const w = open({
    ...going([null, "Merged"], { words: "I'm going to bed", bed: true, mac: "Awake." }),
    held: "Automatic reviews are paused.",
  });
  const { autopilot } = w.shown().settings;
  expect(autopilot?.tickets.map((one) => one.text)).toEqual([
    "Merges once it has passed",
    "Merged",
  ]);
  expect(autopilot?.notes.join(" ")).toMatch(
    /You said: “I'm going to bed” Awake\. Automatic reviews are paused\./,
  );
  expect(autopilot?.buttons.map((one) => one.action)).toEqual(["off"]);
  expect([1, 2, 3].map((number) => onAutopilot(w.state, number))).toEqual([true, false, false]);
});

it("offers going to bed while it is on by the switch, for the tickets approved by now", () => {
  const { offer } = offering("a", ticket(1), ticket(2));
  const abed = open({ ...going([null], { bed: true }), offer }).shown().settings.autopilot;
  expect(abed?.buttons.map((one) => one.action)).toEqual(["off"]);
  const { autopilot } = open({ ...going([null]), offer }).shown().settings;
  expect(autopilot?.buttons.map((one) => one.action)).toEqual(["off", "bed"]);
  expect(autopilot?.notes.at(-1)).toMatch(/^If you go to bed now: covers 2/);
});

it("says a failure where the user is", async () => {
  const w = open(going([null]));
  w.bridge.autopilotOff.mockRejectedValue(new Error('Engine answered 503: {"error":"no"}'));
  await w.press("off");
  expect(w.state.failed).toBe("Couldn't turn autopilot off: no");
  w.state.panel = "settings";
  await w.press("off");
  expect(w.shown().settings.autopilot?.error).toBe("Couldn't turn autopilot off: no");
});
