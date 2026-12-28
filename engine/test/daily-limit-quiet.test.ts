// Nothing has a time limit of its own, so what hangs is found by its silence: a run after 40 minutes, and an
// agent asked a single thing after 20 (review/claude.ts).
import { afterEach, expect, it, vi } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { runsWith, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { UNDO_MS } from "../src/api.ts";
import { type GroupRun, runGroup } from "../src/review/claude.ts";
import { ReviewFailure } from "../src/review/port.ts";

const MINUTE = 60_000;
const run = (script: string, more: Partial<GroupRun> = {}) =>
  runGroup({
    ...{ command: "sh", args: ["-c", script], cwd: process.cwd(), env: process.env, stdin: "" },
    ...{ signal: new AbortController().signal, line: () => true, quietMs: 2000, ...more },
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("doesn't count the time this Mac slept as silence", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
  const kill = vi.spyOn(process, "kill");
  const asked = run("exec sleep 60", { quietMs: 20 * MINUTE }).catch((error) => error);
  vi.advanceTimersByTime(12 * MINUTE);
  // The lid was shut for a night: once it is open again, each timer that was due by then goes off once.
  const { clock } = setTimeout as unknown as { clock: { jump(ms: number): void } };
  clock.jump(8 * 60 * MINUTE);
  vi.advanceTimersByTime(7 * MINUTE);
  expect(kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2 * MINUTE);
  expect(kill).toHaveBeenCalled();
  expect(await asked).toBeInstanceOf(ReviewFailure);
});

it("stops a claude that says nothing for long, which blames no reviewer", async () => {
  const error = await run("echo started; exec sleep 60").catch((one) => one);
  expect(error).toBeInstanceOf(ReviewFailure);
  expect(error).toMatchObject({ ofThisReview: true, costUsd: null });
});

it("lets one go on that says something now and then, however long all of it takes", async () => {
  const words = "for n in 1 2 3 4 5 6 7 8; do echo $n; sleep 0.4; done";
  expect(await run(words)).toBe("1\n2\n3\n4\n5\n6\n7\n8\n");
});

it("never takes a command that isn't an agent for one that hangs", async () => {
  expect(await run("sleep 2.5; echo done", { line: undefined })).toBe("done\n");
});

/** Waits for `done`, on the real clock: what vitest has for it turns the fake one meanwhile. */
async function until(done: () => boolean) {
  do await new Promise((resolve) => setImmediate(resolve));
  while (!done());
}

it("stops a run after 40 minutes without a word, not before, and saves what it has", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const w = await startsWorld(issue(7, DOCS_TICKET));
  try {
    let grew = false;
    runsWith(w.runner, { look: async () => grew });
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.poll();
    // The last thing a look does is to ask the time, for what today has cost.
    let looks = 0;
    const at = w.clock.now;
    Object.defineProperty(w.clock, "now", { get: () => ++looks && at });
    /** So many minutes, each with its look. */
    const pass = async (minutes: number) => {
      for (let minute = 0; minute < minutes; minute++) {
        const before = looks;
        vi.advanceTimersByTime(MINUTE);
        await until(() => looks > before);
      }
    };
    await pass(39);
    grew = true; // a helper's transcript, say
    await pass(1);
    grew = false;
    await pass(39);
    expect(w.attempts(7)[0]?.outcome).toBe("running");
    vi.advanceTimersByTime(MINUTE);
    await until(() => w.attempts(7)[0]?.outcome !== "running");
    expect(w.attempts(7)[0]?.outcome).toBe("quiet");
    expect(w.attempts(7)[0]?.reason).toContain("40 minutes");
  } finally {
    vi.useRealTimers();
    await w.close();
  }
});
