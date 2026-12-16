import { describe, expect, it } from "vitest";
import { launchMode } from "../src/launch-mode.ts";

describe("launchMode", () => {
  it("takes focus as usual on a normal launch", () => {
    expect(launchMode({}, "darwin")).toEqual({ takeFocus: true, accessory: false });
  });

  it("never takes focus when ISTACK_NO_FOCUS=1, and hides from the Dock on macOS", () => {
    expect(launchMode({ ISTACK_NO_FOCUS: "1" }, "darwin")).toEqual({
      takeFocus: false,
      accessory: true,
    });
  });

  it("has no Dock to hide from elsewhere", () => {
    expect(launchMode({ ISTACK_NO_FOCUS: "1" }, "linux")).toEqual({
      takeFocus: false,
      accessory: false,
    });
  });

  it("treats any other value as a normal launch", () => {
    expect(launchMode({ ISTACK_NO_FOCUS: "0" }, "darwin").takeFocus).toBe(true);
  });
});
