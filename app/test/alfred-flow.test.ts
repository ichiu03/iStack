// Talking to Alfred in the window: what is typed is never lost, a ticket is changed only while the
// user can see that it is, and the next step is at hand.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";
import { IDS, type Intent } from "../src/window/view.ts";

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
afterEach(closeCore);

const ASKS = "Tell Alfred what you want";

describe("a question about a ticket sent back", () => {
  /** #10 is sent back, and Alfred asks what to change in it. */
  async function sentBack() {
    const w = await coreWindow(10, 11);
    await w.does("sendBack");
    expect(w.view().bar).toMatchObject({
      changing: "#10",
      placeholder: "What should change in #10?",
    });
    return w;
  }

  test.each([
    ["Escape", (w: Window) => w.key("Escape")],
    ["the chat's close button", (w: Window) => w.press({ do: "panel", panel: null })],
    ["another ticket", (w: Window) => w.select(11)],
    ["the chip's x", (w: Window) => w.press({ do: "leaveChange" })],
  ])("ends with %s, so what is typed next is a new request", async (_, leave) => {
    const w = await sentBack();
    await w.press({ do: "type", text: "add a dark" });
    expect(w.view().bar.changing).toBe("#10"); // after typening starts too
    await leave(w);
    expect(w.view().panel).toBeNull();
    expect(w.view().bar).toMatchObject({ changing: null, placeholder: ASKS, text: "add a dark" });
    await w.say("add a dark theme");
    expect(w.engine.sent("alfredSend")).toEqual([{ text: "add a dark theme" }]);
    expect(w.engine.sent("alfredRevise")).toEqual([]);
  });

  test("ends without losing what was half typed before it, or what was typed since", async () => {
    const w = await coreWindow(10, 11);
    await w.press({ do: "type", text: "Before." });
    await w.does("sendBack");
    await w.press({ do: "type", text: "Since." });
    await w.select(11);
    expect(w.view().bar.text).toBe("Before. Since.");
    expect(w.view().ticket?.id).toBe(idOf(11));
  });

  test("stays while another panel covers the chat, and while its answer is on its way", async () => {
    const w = await sentBack();
    await w.press({ do: "panel", panel: "settings" });
    await w.key("Escape");
    expect([w.view().panel, w.view().bar.changing]).toEqual(["alfred", "#10"]);
    w.engine.replies = [{ drafts: [draft("Smaller", { number: 10 })] }];
    await w.press({ do: "type", text: "Smaller" }, { do: "send" }, { do: "panel", panel: null });
    expect(w.engine.sent("alfredRevise")).toHaveLength(1);
    await w.step();
    expect(w.view().alfred.fileLabel).toBe("Update #10");
    expect(w.view().bar.changing).toBe("#10"); // the chat is closed, but words still go to it
  });

  test("Cancel with an old chat behind it closes the chat", async () => {
    const w = await coreWindow(10);
    await w.say("Something");
    await w.press({ do: "cancelAlfred" });
    await w.does("sendBack");
    await w.press({ do: "cancelAlfred" });
    expect(w.view().panel).toBeNull();
  });
});

type Window = Awaited<ReturnType<typeof coreWindow>>;

describe("Send back undone before anything was said", () => {
  test.each([
    ["Cancel", (w: Window) => w.press({ do: "cancelAlfred" })],
    ["the chip's x", (w: Window) => w.press({ do: "leaveChange" })],
    ["the chat's close button", (w: Window) => w.press({ do: "panel", panel: null })],
    ["another ticket", (w: Window) => w.select(11)],
  ])("%s leaves the ticket as it was", async (how, leave) => {
    const w = await coreWindow(10, 11);
    await w.does("sendBack");
    await leave(w);
    await wait(1_000);
    expect(w.engine.writes).toEqual(["sendBack #10", "requeue #10"]);
    expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
    expect(w.view().ticket?.id).toBe(idOf(how === "another ticket" ? 11 : 10));
    expect(w.view().ticket?.actions.map((one) => one.action)).toEqual(["approve", "sendBack"]);
  });

  test("a change Alfred was at, once cancelled, leaves the ticket as it was too", async () => {
    for (const leave of ["cancelAlfred", "leaveChange"] as const) {
      const w = await coreWindow(10);
      await w.does("sendBack");
      await w.say("Smaller");
      await w.press({ do: leave });
      await wait(1_000);
      expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
      expect(w.view().bar.changing).toBeNull();
      closeCore();
    }
  });

  test("when the engine refuses, it says so, and the ticket shows as it really is", async () => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    w.engine.refuses = "it is being changed";
    await w.press({ do: "cancelAlfred" });
    await wait(7_000);
    expect(w.view().notice?.text).toContain("#10: it is being changed");
    expect(w.view().ticket?.actions.map((one) => one.action)).toEqual(["tryAgain"]);
    expect(w.view().bar.changing).toBeNull();
  });

  test("not when the answer to the change was lost, as Alfred may be at it", async () => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    const take = w.engine.alfredRevise.bind(w.engine);
    w.engine.alfredRevise = async (change) => {
      await take(change);
      throw new Error("fetch failed");
    };
    await w.press({ do: "type", text: "Smaller" }, { do: "send" });
    await w.press({ do: "cancelAlfred" });
    expect(w.engine.writes).toEqual(["sendBack #10"]);
    await wait(1_000);
    expect(w.view().alfred.status).toContain("working on #10");
  });
});

const bar = (w: Window) => w.on.focused.includes(`"${IDS.input}"`);

describe("after a press, the caret is back in the bar's field", () => {
  /** Presses `intent` as a click would: its button has focus. */
  async function pressed(w: Window, intent: Intent) {
    w.on.focused = "the button";
    await w.press(intent);
    expect(bar(w), intent.do).toBe(true);
  }

  test("a choice, Send, File it, Cancel and the chip's x", async () => {
    const w = await coreWindow(10);
    w.engine.replies = [{ ask: "Which?", choices: ["In a list"] }, { drafts: [draft("Search")] }];
    await w.press({ do: "type", text: "Search is slow" });
    await pressed(w, { do: "send" });
    await w.step();
    await pressed(w, { do: "answer", choice: "In a list" });
    await w.step();
    await pressed(w, { do: "file" });
    await w.step();
    for (const leave of ["cancelAlfred", "leaveChange"] as const) {
      await wait(1_000);
      await w.does("sendBack");
      await pressed(w, { do: leave });
    }
  });
});
