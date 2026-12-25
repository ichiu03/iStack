// What is saved of a killed run, and how it is written back, decides what may be pushed later and what is
// run on the user's machine, so changing it is high risk and waits for the user's label (.istack/risk.yaml,
// ci/test-guard.ts).
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { changeRisk } from "../src/conductor/risk.ts";

it.each(["left-out.ts", "put-back.ts"])(
  "a change to %s is high risk and needs the label",
  async (name) => {
    const path = `engine/src/conductor/${name}`;
    expect(await readFile(new URL(`../../${path}`, import.meta.url), "utf8")).not.toBe("");
    const file = { filename: path, status: "modified", patch: "" };
    expect(await changeRisk("low", [file])).toMatchObject({ level: "high" });
    expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
  },
);
