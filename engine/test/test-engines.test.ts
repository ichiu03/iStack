// The engines that tests start (engineEnv, test-support/worker-fake.ts): they clean up after dead runs from
// their first moment, as the user's does, so what is in this machine's own temp folders isn't theirs.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freePort } from "../../test-support/helpers.ts";
import { engineEnv, runWorld } from "../../test-support/worker-fake.ts";
import { claudeTemps } from "../src/conductor/claude-worker.ts";

/** Stands in for this machine's temp folder; its Claude Code temp folders are those of the whole test run. */
let outside: string;
const claudes: string[] = [];
let engine: ChildProcess | undefined;
beforeEach(async () => {
  outside = await realpath(await mkdtemp(join(tmpdir(), "outside-")));
  vi.stubEnv("TMPDIR", outside);
});
afterEach(async () => {
  engine?.kill("SIGKILL");
  vi.unstubAllEnvs();
  for (const dir of [outside, ...claudes.splice(0)])
    await rm(dir, { recursive: true, force: true });
});

/** What an iStack that died leaves in these folders: a copy to try, Claude Code's of it, half a review's. */
async function plant(temp: string, claudeTemp: string): Promise<string[]> {
  const session = randomUUID();
  const claude = join(claudeTemp, `ist-${session.slice(0, 8)}`);
  const left = [
    ...[join(temp, `try-${session}.gone-${randomUUID()}`), claude],
    join(temp, `istack-review-aB3dE6.gone-${randomUUID()}`),
  ];
  for (const dir of left) await mkdir(dir);
  return left;
}

it("leave what is in the temp folders of this machine, and clean up only their own", async () => {
  const theirs = await plant(outside, claudeTemps());
  claudes.push(theirs[1] ?? "");
  const env = engineEnv(await runWorld(), await freePort());
  const own = await plant(env.TMPDIR as string, env.ISTACK_CLAUDE_TEMP as string);
  const main = join(import.meta.dirname, "../src/main.ts");
  engine = spawn(process.execPath, [main], { env, stdio: "ignore" });
  await expect.poll(() => own.filter(existsSync), { timeout: 30_000 }).toEqual([]);
  expect(theirs.filter((dir) => !existsSync(dir))).toEqual([]);
}, 60_000);
