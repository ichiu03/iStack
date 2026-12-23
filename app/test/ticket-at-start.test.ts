// Which ticket is on show as the app opens again: the one a change is under way to, else the last one
// the user turned to, else the first.
import { afterEach, expect, test, vi } from "vitest";
import { closeCore, coreWindow, idOf, windowOn } from "../../test-support/core-window.ts";

const drawn = vi.hoisted(() => import("../../test-support/drawn.ts"));
vi.mock("../src/window/h.ts", () => drawn.then((all) => all.nothingDrawn));
vi.mock("../src/looks/index.ts", () => drawn.then((all) => all.drawn));
afterEach(closeCore);

type Window = Awaited<ReturnType<typeof coreWindow>>;

/** Closes the window and opens another, `meanwhile` having happened: what it has on show. */
async function reopened({ engine }: Window, meanwhile = () => {}) {
  closeCore();
  meanwhile();
  return windowOn(engine);
}
const shown = (w: Window) => w.view().ticket?.id;

test("the last one the user turned to, brought in sight, and only for as long as it is there", async () => {
  const w = await coreWindow(10, 11, 12);
  await w.select(11);
  const again = await reopened(w);
  expect(shown(again)).toBe(idOf(11));
  expect(again.on.revealed).toHaveLength(1);
  expect(again.on.focused).toBe("");
  expect(shown(await reopened(again, () => w.engine.tickets.delete(11)))).toBe(idOf(10));
});

test("one the user did something with counts, one that only happened to be on show doesn't", async () => {
  const w = await coreWindow(10, 11);
  expect(shown(w)).toBe(idOf(10));
  const untouched = await reopened(w, () => w.engine.tickets.set(9, "awaiting_approval"));
  expect(shown(untouched)).toBe(idOf(9));
  await untouched.does("approve");
  const again = await reopened(untouched, () => w.engine.tickets.set(8, "awaiting_approval"));
  expect(shown(again)).toBe(idOf(9));
});

test("the one Alfred is changing comes first, until that has ended", async () => {
  const w = await coreWindow(10, 11, 12);
  await w.select(12);
  await w.does("sendBack");
  await w.say("Smaller");
  await w.select(11);
  const again = await reopened(w);
  expect(shown(again)).toBe(idOf(12));
  expect(again.view().bar.changing).toBe("#12");
  expect(shown(await reopened(again, () => w.engine.tickets.delete(12)))).toBe(idOf(11));
  w.engine.tickets.set(12, "needs_user");
  await w.engine.alfredCancel({ request: w.engine.state.request ?? "" });
  expect(shown(await reopened(again))).toBe(idOf(11));
});

test("nothing kept, or nothing that can be read, is no trouble", async () => {
  const w = await coreWindow(10, 11);
  w.engine.lastTicket = async () => {
    throw new Error("no such file");
  };
  expect(shown(await reopened(w))).toBe(idOf(10));
});
