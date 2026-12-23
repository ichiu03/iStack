// Words left in the bar before Send back: they never go into the ticket being changed, come back once
// that is over, and are never lost or there twice.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, openOn, openWith, wait } from "../../test-support/core-window.ts";

vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
afterEach(closeCore);

type Window = Awaited<ReturnType<typeof coreWindow>>;

const type = (w: Window, text: string) => w.press({ do: "type", text });
const cancel = (w: Window) => w.press({ do: "cancelAlfred" });
const leave = (w: Window) => w.press({ do: "leaveChange" });
/** The bar holds `text`, and its chip names the ticket `changing`. */
const atBar = (w: Window, text: string, changing: string | null) =>
  expect(w.view().bar).toMatchObject({ text, changing });
const smaller = (number = 10) => ({ drafts: [draft("Smaller", { number })] });

/** "Before." is typed, then #10 is sent back. */
async function sentBack() {
  const w = await coreWindow(10, 11);
  await type(w, "Before.");
  await w.does("sendBack");
  atBar(w, "", "#10");
  return w;
}

/** The same, and Alfred is at the change, "Smaller". */
async function changing(...replies: Window["engine"]["replies"]) {
  const w = await sentBack();
  w.engine.replies = replies;
  await w.say("Smaller");
  atBar(w, "", "#10");
  return w;
}

/** The answer to the next change is lost, though Alfred `takes` it or not. */
function loseChange({ engine }: Window, takes = true) {
  const real = engine.alfredRevise.bind(engine);
  engine.alfredRevise = async (change) => {
    engine.alfredRevise = real;
    if (takes) await real(change);
    throw new Error("fetch failed");
  };
}

/** Closes the window and opens it again on the same engine. */
async function reopened({ engine }: Window) {
  closeCore();
  return openOn(engine);
}

describe("words set aside at Send back", () => {
  test("stay away through a question, drafts and the filing, and are back once it is filed", async () => {
    const w = await changing({ ask: "How small?" }, smaller());
    await w.step();
    expect(w.view().bar.text).toBe("");
    await w.press({ do: "send" }); // Enter in the empty bar
    await w.say("Half");
    await w.step();
    expect(w.view().alfred.fileLabel).toBe("Update #10");
    await w.press({ do: "send" }, { do: "file" });
    expect(w.view().bar.text).toBe("");
    expect(w.engine.sent("alfredSend")).toMatchObject([{ text: "Half" }]);
    await w.step();
    atBar(w, "Before.", null);
    await w.press({ do: "send" });
    expect(w.engine.sent("alfredSend").at(-1)).toEqual({ text: "Before." });
    expect(w.engine.unsentWords).toBe("");
  });

  test.each([
    ["Cancel", cancel],
    ["the chip's x", leave],
    ["Undo", (w: Window) => w.does("undo")],
  ])("come back with the change's own words, with %s while he is at it", async (_, end) => {
    const w = await changing();
    await type(w, "Also blue");
    await end(w);
    await wait(1_000);
    atBar(w, "Before. Smaller\nAlso blue", null);
  });

  test("stay away after he failed, as the next words go to that ticket", async () => {
    const w = await changing({ fail: "No network." });
    await w.step();
    atBar(w, "", "#10");
    await cancel(w);
    atBar(w, "Before. Smaller", null);
  });

  test("stay away when Cancel is refused, as the change goes on", async () => {
    const w = await changing(smaller());
    w.engine.alfredCancel = async () => {
      throw new Error('Engine answered 409: {"error":"it is too late"}');
    };
    await leave(w);
    atBar(w, "", "#10");
    await w.does("undo");
    await wait(1_000);
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before.");
  });

  test("stay away when only a change to the drafts is cancelled", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    await w.select(11);
    await w.does("sendBack"); // it waits
    await cancel(w);
    expect(w.view().alfred.phase).toBe("drafted");
    atBar(w, "Bluer", "#10");
  });

  test("come back with all said in the change, when the chip's x stops one to its drafts", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    await leave(w);
    expect(w.view().alfred.phase).toBe("cancelled");
    atBar(w, "Before. Smaller\nBluer", null);
  });

  test("wait on while another ticket's question comes right after", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.select(11);
    await w.does("sendBack");
    await w.press({ do: "file" });
    await w.step();
    await wait(1_000);
    atBar(w, "", "#11");
    await cancel(w);
    atBar(w, "Before.", null);
  });
});

test("a question that gives way to a new request leaves all its words in sight", async () => {
  const w = await sentBack();
  await w.engine.alfredSend({ text: "From elsewhere" });
  await wait(1_000);
  atBar(w, "Before.", null);
  expect(w.view().alfred.status).toContain("Next, once your text is sent or cleared");
});

describe("when the answer to a change is lost", () => {
  test("words typed on stay for the ticket, and those set aside stay away", async () => {
    const w = await sentBack();
    loseChange(w);
    await w.say("Smaller");
    expect(w.view().bar.text).toBe("Smaller");
    await type(w, "Smaller please");
    await wait(1_000);
    atBar(w, "please", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe("Before. Smaller\nplease");
  });

  test("words set aside that begin like the change stay whole", async () => {
    const w = await coreWindow(10);
    await type(w, "Smaller menus");
    await w.does("sendBack");
    loseChange(w);
    await w.say("Smaller");
    await wait(1_000);
    atBar(w, "", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe("Smaller menus Smaller");
  });

  test("a change that never arrived is still there to send", async () => {
    const w = await sentBack();
    loseChange(w, false);
    await w.say("Smaller");
    await wait(2_000);
    atBar(w, "Smaller", "#10");
    await cancel(w);
    atBar(w, "Before. Smaller", null);
  });
});

describe("over a restart", () => {
  test("words set aside stay away from the change that goes on, and come back after it", async () => {
    const w = await changing(smaller());
    await type(w, "Also blue");
    const again = await reopened(w);
    atBar(again, "Also blue", "#10");
    await again.step();
    await again.press({ do: "send" });
    expect(again.engine.sent("alfredSend")).toMatchObject([{ text: "Also blue" }]);
    const third = await reopened(again);
    atBar(third, "", "#10");
    await cancel(third);
    await wait(1_000);
    await cancel(third);
    expect(third.view().bar.changing).toBeNull();
    expect(third.view().bar.text).toContain("Before.");
  });

  test("a change that ended meanwhile gives them back at once, as plain words", async () => {
    const w = await changing(smaller());
    await type(w, "Also blue");
    await w.engine.step();
    const { request = "", version = "" } = w.engine.state as { request: string; version: string };
    closeCore();
    await w.engine.alfredFile({ request, version });
    await w.engine.step();
    const again = await openOn(w.engine);
    atBar(again, "Before. Also blue", null);
    expect(again.engine.unsentWords).toBe("Before. Also blue");
  });

  test("words read before Alfred is don't go to the ticket he turns out to be changing", async () => {
    const w = await changing(smaller());
    const real = w.engine.alfred.bind(w.engine);
    w.engine.alfred = async () => {
      throw new Error("fetch failed");
    };
    const again = await reopened(w);
    expect(again.view().bar.text).toBe("Before.");
    w.engine.alfred = real;
    await wait(1_000);
    atBar(again, "", "#10");
    expect(again.engine.unsentWords).toBe("Before.");
  });

  test("a question's words, with nothing under way, are all in the bar", async () => {
    const w = await openWith("Before. Since.", 10);
    atBar(w, "Before. Since.", null);
  });
});
