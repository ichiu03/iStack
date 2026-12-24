// The files that decide what a change may do to the checks, whether it is reviewed and when it merges
// judge every change, so changing one is high risk (.istack/risk.yaml), waits for the user's label
// (ci/test-guard.ts), and is named where agents and the user read which files do.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { changeRisk } from "../src/conductor/risk.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFile(join(ROOT, path), "utf8");

const CONDUCTOR = [
  ...["check-lines.ts", "clashes.ts", "main-checks.ts", "merges.ts", "named-tests.ts"],
  ...[
    "okayed-tests.ts",
    "pr-waits.ts",
    "review-judge.ts",
    "review-rows.ts",
    "reviews.ts",
    "risk.ts",
  ],
  ...["skill-edit.ts", "switched-off.ts", "switched-off-rows.ts", "undo.ts", "undo-git.ts"],
  ...["undo-words.ts", "verdict.ts"],
].map((name) => `engine/src/conductor/${name}`);

const JUDGES = [...CONDUCTOR, "engine/src/try/lock.ts"];

it("a change to any of them is high risk and needs the label", async () => {
  const found = JUDGES.map(async (path) => {
    expect(await read(path)).not.toBe(""); // it is there
    const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
    return [path, level, protectedChanges(`M\0${path}\0`).length];
  });
  expect(await Promise.all(found)).toEqual(JUDGES.map((path) => [path, "high", 1]));
});

it("each is told of as such to agents and in the architecture", async () => {
  const names = JUDGES.map((path) => path.replace("engine/src/conductor/", ""));
  const architecture = await read("docs/architecture.md");
  const [list = ""] = /Protected:[\s\S]*?listed as\s+`PROTECTED`/.exec(architecture) ?? [];
  for (const text of [await read("AGENTS.md"), list]) {
    expect(names.filter((name) => !text.includes(`\`${name}\``))).toEqual([]);
    expect(text).toContain("every `planted*.ts`");
  }
});
