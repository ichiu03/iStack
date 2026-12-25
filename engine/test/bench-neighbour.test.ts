// A benchmark's two arms run at once, and each is told to deny the other's temp folder, which Claude Code
// looks up again and again: the end of one arm's attempt must leave the other's claude alone.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { benchWorld } from "../../test-support/bench-fake.ts";
import { foldResults, readResults } from "../src/bench/results.ts";

it("doesn't kill the other arm's claude, which has the ended attempt's folder open", async () => {
  const w = await benchWorld();
  try {
    await w.plan({ istack: ["look"], control: ["look"] });
    const ran = await w.run({ repeats: 1 });
    const root = join(w.home, ".istack", "bench");
    const dir = join(root, (await readdir(root))[0] as string);
    const lines = foldResults(await readResults(join(dir, "results.jsonl")));
    const ended = lines.map(({ arm, attempt, hidden_tests }) => [arm, attempt, hidden_tests]);
    // The control's attempt ends last, as it waits for iStack's to be cleaned up.
    expect(ended, ran.out).toEqual([
      ["istack", 1, "pass"],
      ["control", 1, "pass"],
    ]);
    const log = await readFile(join(dir, "attempts", "adder.istack.r1.a1.log"), "utf8");
    expect(log).not.toContain("it left running");
    expect(ran.out).not.toContain("couldn't remove");
  } finally {
    await w.close();
  }
}, 120_000);
