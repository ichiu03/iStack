// The microphone and the page's frames: macOS finds the bar's field only once the page has drawn
// with it focused, so the button asks after that, and says what to do when the page draws nothing.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeAlfred } from "../../test-support/alfred-bridge-fake.ts";
import { type AlfredPart, alfredPart } from "../src/window/alfred.ts";

let fake: FakeAlfred;
let part: AlfredPart;
let focused: number;
let frames: (() => void)[];

/** The page draws once. */
async function frame() {
  for (const drawn of frames.splice(0)) drawn();
  await vi.advanceTimersByTimeAsync(0);
}
const asked = () => fake.sent("dictate").length;
const hint = () => part.view().bar.dictate.hint;

beforeEach(() => {
  vi.useFakeTimers();
  [fake, focused, frames] = [new FakeAlfred(), 0, []];
  const field = { focus: () => (focused += 1) };
  vi.stubGlobal("document", { querySelector: () => field });
  vi.stubGlobal("requestAnimationFrame", (drawn: () => void) => frames.push(drawn));
  const ignore = () => {};
  part = alfredPart({ bridge: fake, changed: ignore, showPanel: ignore, filed: ignore });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("macOS is asked to dictate only after two frames with the field focused, once", async () => {
  part.handle({ do: "dictate" });
  part.handle({ do: "dictate" });
  expect(focused).toBe(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(asked()).toBe(0);
  await frame();
  expect(asked()).toBe(0);
  await frame();
  expect(asked()).toBe(1);
  expect(hint()).toBeNull();
});

test("a page that draws nothing doesn't hang the button: the hint shows, and the next press works", async () => {
  part.handle({ do: "dictate" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(asked()).toBe(0);
  expect(hint()).toContain("If dictation didn't start");
  part.handle({ do: "dictate" });
  await frame();
  await frame();
  expect(asked()).toBe(1);
  expect(hint()).toBeNull();
});
