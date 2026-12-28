// What decides whether a merge waits for the outside reviewer is locked like the merge rules, and makes any
// change to it high risk.
import { expect, it } from "vitest";
import { changeRisk } from "../../engine/src/conductor/risk.ts";
import { protectedChanges } from "../test-guard.ts";

const FILES = [
  "engine/src/conductor/outside-review-rows.ts",
  "engine/src/conductor/outside-review.ts",
  "engine/src/review/outside-login.ts",
  "engine/src/review/outside.ts",
];

it("needs the user's yes to change any file of the outside reviewer's seat", () => {
  const diff = FILES.map((path) => `M\0${path}\0`).join("");
  expect(protectedChanges(diff).flatMap(({ paths }) => paths)).toEqual(FILES);
});

it.each(FILES)("is high risk to change %s, whatever its ticket says", async (filename) => {
  const { level } = await changeRisk("low", [{ filename, status: "modified" }]);
  expect(level).toBe("high");
});
