// Whether the user can be looking at the window (app/src/present.ts).
import { expect, it } from "vitest";
import { presence } from "../src/present.ts";

function world() {
  const heard: Record<string, () => void> = {};
  const now = { focused: true, visible: true, minimized: false, idle: "active" };
  const present = presence({
    getSystemIdleState: () => now.idle,
    on: (event, listener) => {
      heard[event] = listener;
    },
  });
  const window = {
    isFocused: () => now.focused,
    isVisible: () => now.visible,
    isMinimized: () => now.minimized,
  };
  return { now, heard, ask: () => present(window), present };
}

it("is only while the window is in front, shown, and not put away", () => {
  const w = world();
  expect(w.ask()).toBe(true);
  for (const off of [{ focused: false }, { visible: false }, { minimized: true }]) {
    const was = { ...w.now };
    Object.assign(w.now, off);
    expect(w.ask()).toBe(false);
    Object.assign(w.now, was);
  }
  expect(w.present(null)).toBe(false);
  expect(w.ask()).toBe(true);
});

it("isn't while the screen is locked, whether that was told or has to be asked for", () => {
  const w = world();
  w.heard["lock-screen"]?.();
  expect(w.ask()).toBe(false);
  w.heard["unlock-screen"]?.();
  expect(w.ask()).toBe(true);
  w.now.idle = "locked";
  expect(w.ask()).toBe(false);
  w.now.idle = "idle"; // a user who reads touches nothing for a while
  expect(w.ask()).toBe(true);
});
