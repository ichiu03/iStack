// What stands in for the user's approvals while autopilot is on is locked like the merge rules, and
// makes any change to it high risk.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { changeRisk } from "../../engine/src/conductor/risk.ts";
import { protectedChanges } from "../test-guard.ts";

const CONDUCTOR = "engine/src/conductor";
const ROOT = join(import.meta.dirname, "../..");
const all = readdirSync(join(ROOT, CONDUCTOR)).filter((name) => name.startsWith("autopilot"));
const FILES = [
  ...[...all, "group.ts", "awake.ts", "pr-waits.ts"].map((name) => `${CONDUCTOR}/${name}`),
  ".claude/skills/alfred/autopilot.sh",
];

it.each(FILES)("needs the user's yes to change %s, and is high risk", async (path) => {
  expect(protectedChanges(`M\0${path}\0`).map((one) => one.paths[0])).toEqual([path]);
  const files = [{ filename: path, status: "modified" }];
  expect(await changeRisk("low", files)).toMatchObject({ level: "high" });
});

it("looks at every autopilot file there is", () => {
  expect(all).toEqual([
    ...[
      "autopilot-rows.ts",
      "autopilot-watch.ts",
      "autopilot-words.ts",
      "autopilot-work.ts",
      "autopilot.ts",
    ],
  ]);
});
