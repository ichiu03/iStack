// The live engine's files a benchmark's attempts are denied: also those the engine makes only later.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { liveFiles } from "../src/bench/run-command.ts";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "istack-live-"));
});
afterEach(() => rm(home, { recursive: true }));

it("denies the tickets' conversations before there are any, also where the store was moved", async () => {
  const moved = join(home, "elsewhere", "conductor.db");
  const files = await liveFiles(home, { ISTACK_DB: moved });
  expect(files).toContain(join(home, ".istack", "conversations"));
  expect(files).toContain(join(home, "elsewhere", "conversations"));
});
