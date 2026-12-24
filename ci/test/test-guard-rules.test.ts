import { describe, expect, it } from "vitest";
import { protectedChanges } from "../test-guard.ts";

const changed = (...fields: string[]) =>
  protectedChanges(`${fields.join("\0")}\0`).map((change) => change.paths[0]);

// What sets agents' limits, the risk rules and how their work is reviewed and merged.
describe("the test-change guard on the rules agents work under", () => {
  const RULES = [
    ".istack/agents.yaml",
    ".istack/risk.yaml",
    "AGENTS.md",
    "engine/src/conductor/dispatch.ts",
    "engine/src/conductor/merges.ts",
    "engine/src/review/verdict.ts",
    ".claude/skills/verify-istack/SKILL.md",
    ".claude/skills/verify-istack/features/proof.md",
  ];

  it.each(RULES)("needs the user's yes to change, rename or delete %s", (path) => {
    expect(changed("M", path)).toEqual([path]);
    expect(changed("D", path)).toEqual([path]);
    expect(changed("R100", path, "docs/elsewhere.md")).toEqual([path]);
  });

  it("leaves files beside them alone", () => {
    const beside = [
      ".istack/prices.yaml",
      "docs/AGENTS.md",
      "engine/src/conductor/merges-view.ts",
      "engine/src/reviews.ts",
      ".claude/skills/try-it/SKILL.md",
    ];
    // One that is protected, so this can't pass by protecting nothing.
    expect([...beside, "AGENTS.md"].flatMap((path) => changed("M", path))).toEqual(["AGENTS.md"]);
  });
});
