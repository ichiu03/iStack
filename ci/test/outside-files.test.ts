// What decides whether a merge waits for the outside reviewer is locked like the merge rules, and makes any
// change to it high risk.
import { expect, it } from "vitest";
import { changeRisk } from "../../engine/src/conductor/risk.ts";
import { protectedChanges } from "../test-guard.ts";

it.each([
  "engine/src/conductor/outside-review.ts",
  "engine/src/conductor/outside-review-rows.ts",
  "engine/src/review/outside.ts",
  "engine/src/review/outside-login.ts",
])("needs the user's yes to change %s, and is high risk", async (path) => {
  expect(protectedChanges(`M\0${path}\0`).map((one) => one.paths[0])).toEqual([path]);
  const files = [{ filename: path, status: "modified" }];
  expect(await changeRisk("low", files)).toMatchObject({ level: "high" });
});
