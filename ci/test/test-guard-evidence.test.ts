import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeRisk } from "../../engine/src/conductor/risk.ts";
import { protectedChanges } from "../test-guard.ts";

const RULES = join(import.meta.dirname, "../../.istack/risk.yaml");
const PATHS = [
  "engine/src/conductor/evidence.ts",
  "engine/src/conductor/evidence-kept.ts",
  "engine/src/conductor/proof-brief.ts",
  "engine/src/conductor/proof-desk.ts",
];

// What asks an agent to show its work, takes what it left as evidence, and deletes it.
describe("the files that ask for a run's evidence and keep it", () => {
  it.each(PATHS)("need the user's yes to change, rename or delete: %s", async (path) => {
    await readFile(join(import.meta.dirname, "../..", path)); // it is there under that name
    for (const how of [
      ["M", path],
      ["D", path],
      ["R100", path, "docs/elsewhere.md"],
    ])
      expect(protectedChanges(`${how.join("\0")}\0`)).toHaveLength(1);
  });

  it.each(PATHS)("are high risk: %s", async (path) => {
    const risk = await changeRisk("low", [{ filename: path, status: "modified" }], RULES);
    expect(risk).toMatchObject({ level: "high", raised: expect.stringContaining(path) });
  });
});
