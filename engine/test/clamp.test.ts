import { expect, it } from "vitest";
import { clamp } from "../src/clamp.ts";

it("clamps a value to its range", () => {
  expect(clamp(0, 0, 0)).toBe(0);
});
