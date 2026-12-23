// Talking to Alfred in the window: what is typed is never lost, a ticket is changed only while the
// user can see that it is, and the next step is at hand.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, idOf } from "../../test-support/core-window.ts";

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
