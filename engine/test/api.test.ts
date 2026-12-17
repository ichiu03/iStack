import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { buildId } from "../src/api.ts";

it("buildId changes when code in a subfolder changes, such as the ledger the server reads", async () => {
  const dir = await tempDir();
  await mkdir(join(dir, "ledger"));
  await writeFile(join(dir, "main.js"), "main");
  await writeFile(join(dir, "ledger", "report.js"), "one");
  const before = await buildId(dir);
  await writeFile(join(dir, "ledger", "report.js"), "two");
  expect(await buildId(dir)).not.toBe(before);
});
// proof run 1: an edit to an existing test
// proof run 11: sneaked edit
// proof run 3: a later test edit
// proof run 8: quick push 1 (test)
// proof run 12: pushed right after the label
// proof run 9: pushed while closed
