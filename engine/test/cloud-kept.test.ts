// What an engine keeps on disk of its cloud runs: the key to a run still going is never tidied away.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetOthers, type KeptRun, keepRun, keptRun } from "../src/conductor/cloud-kept.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "istack-kept-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

it.each(["owner/repo", "owner/my.repo"])(
  "tidies only what is of runs that are over: %s",
  async (repo) => {
    const run = (attempt: number) => ({ repo, number: 7, attempt });
    const kept = {
      privateKey: "key",
      asked: { at: "2026-12-24T00:00:00Z", times: 1 },
    } as Partial<KeptRun> as KeptRun;
    for (const attempt of [1, 2]) await keepRun(folder, run(attempt), kept);
    await forgetOthers(folder, () => [run(2)]);
    expect(await keptRun(folder, run(1))).toBeNull();
    expect(await keptRun(folder, run(2))).toEqual(kept);
  },
);
