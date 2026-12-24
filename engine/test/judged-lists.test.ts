// The files that decide what a change may do to the checks, whether it is reviewed and when it merges
// judge every change, so changing one is high risk (.istack/risk.yaml), waits for the user's label
// (ci/test-guard.ts), and is named where agents and the user read which files do.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

describe.each([...CONDUCTOR, "engine/src/try/lock.ts"])("a change to %s", (path) => {
  it("is high risk and needs the label", async () => {
    expect(await read(path)).not.toBe(""); // it is there
    const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
    const held = protectedChanges(`M\0${path}\0`).flatMap(({ paths }) => paths);
    expect([level, held]).toEqual(["high", [path]]);
  });

  it("is told of as such to agents and in the architecture", async () => {
    const name = CONDUCTOR.includes(path) ? path.replace(/.*\//, "") : path;
    expect(await read("AGENTS.md")).toContain(`\`${name}\``);
    const list = /Protected:[\s\S]*?listed as\s+`PROTECTED`/.exec(
      await read("docs/architecture.md"),
    );
    expect(list?.[0]).toContain(`\`${name}\``);
  });
});

it("the files that plant mistakes are told of too", async () => {
  for (const doc of ["AGENTS.md", "docs/architecture.md"])
    expect(await read(doc)).toContain("every `planted*.ts`");
});
