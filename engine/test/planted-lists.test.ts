// What plants changes that are wrong on purpose judges the check that judges every change, so changing
// it is high risk and waits for the user's label (.istack/risk.yaml, ci/test-guard.ts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { changeRisk } from "../src/conductor/risk.ts";

const ROOT = join(import.meta.dirname, "..", "..");

it.each([
  "engine/src/conductor/planted.ts",
  "engine/src/conductor/planted-rows.ts",
  "engine/src/review/plant.ts",
  "engine/src/review/planted-changes.ts",
])("a change to %s is high risk and needs the label", async (path) => {
  expect(existsSync(join(ROOT, path))).toBe(true);
  const file = { filename: path, status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" };
  expect(await changeRisk("low", [file])).toMatchObject({ level: "high" });
  expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
});
