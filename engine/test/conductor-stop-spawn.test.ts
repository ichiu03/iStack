// A stop that lands while claude's process is being started must reach that process: with none to be
// found yet, claude would work on, and be stopped by nobody.
import { afterEach, expect, it } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { type RunWorld, runWorld } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import type { WorkerRun } from "../src/conductor/worker.ts";

let w: RunWorld;
let run: WorkerRun | undefined;
afterEach(async () => {
  await run?.stop();
  run?.kill();
});

it("reaches a claude that is only just being started", async () => {
  w = await runWorld();
  await w.plan({ 7: ["slow"] });
  const attempt = {
    ...{
      repo: "owner/repo",
      number: 7,
      attempt: 1,
      agent: "claude-code",
      model: "claude-opus-5-5",
    },
    ...{
      effort: "low",
      minutes: 45,
      usd_budget: 10,
      branch: "istack/7/claude-code/1",
      fix_pr: null,
    },
    ...{ worktree: `${w.dir}/work/owner/repo/issue-7-1`, log: `${w.dir}/runs/issue-7-1.log` },
    ...{ session: crypto.randomUUID(), started_at: new Date().toISOString() },
  } as Attempt;
  let stopped: Promise<void> | undefined;
  run = claudeCode.run({
    ...{ attempt, title: "Issue 7", body: "", hard: 1.5, engineFiles: [] },
    log(line) {
      // Its last line before it starts the process, which says that it runs only a turn later.
      if (line?.startsWith("run ")) process.nextTick(() => (stopped = run?.stop()));
    },
    spent() {},
    deps: {
      ...{ gh: async () => "", env: w.env, claudeProjects: w.claudeProjects },
      ...{ fetchMs: 5_000, graceMs: 300 },
      isolation: {
        ...{ mirrorsDir: `${w.dir}/mirrors`, workDir: `${w.dir}/work`, remote: () => w.origin },
      },
    },
    ...{ login: async () => null, prices: async () => ({}) as never },
  });
  const { ended } = await run.start();
  expect(stopped).toBeDefined();
  await ended; // never, if the stop missed it
  const { pid } = run;
  expect(pid && isAlive(pid)).toBe(false);
}, 30_000);
