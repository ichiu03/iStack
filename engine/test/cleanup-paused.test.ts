// What a paused run left on this Mac is still in use, however long it waits: its next run goes on from there.
// So the watch that cleans up (cleanup.ts) and "Clean up old leftovers" (leftovers.ts) leave all of it, and ask
// nothing about it, until its ticket is over or a later run has begun. Real runs, with real git and a pretend
// `claude` that goes on with conversations; the clock is the test's.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type Act, MARKER } from "../../test-support/fake-resuming-claude.ts";
import { faultyGit } from "../../test-support/faulty-git.ts";
import {
  HOUR,
  type LimitWorld,
  limitWorld,
  wait,
  working,
} from "../../test-support/limit-world.ts";
import { asLeftByADeadEngine } from "../../test-support/one-owner-world.ts";
import type { Attempt } from "../src/api.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";
import { findLeftovers } from "../src/conductor/leftovers.ts";
import { newTry } from "../src/try/owner.ts";

const RUNS = { timeout: 60_000 };
const DAY = 24 * HOUR;
/** Looks like a key, so it is never saved: the run's copy is the only place it is in. */
const LEFT_OUT = `AKIA${"Q7".repeat(8)}\n`;

let w: LimitWorld;
let run: Attempt;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (run) await rm(claudeTemp(run.session), { recursive: true, force: true });
  await w.close();
});

/** Half-done work of the run that is going, some of which can't be saved; and what its Claude Code left. */
async function halfDone() {
  run = w.last();
  await writeFile(join(run.worktree, "half.txt"), "the first half of a sen");
  await writeFile(join(run.worktree, "keys.txt"), LEFT_OUT);
}
/** As an engine that was stopped before it had deleted those leaves them. */
async function leaveTemp() {
  for (const dir of [claudeTemp(run.session), temp()]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "file.txt"), "x\n");
  }
}
const temp = () => run.log.replace(/log$/, "tmp");

/** The first run, paused at the daily limit. */
async function paused(...plan: Act[]) {
  w = await working("hangs", ...plan);
  await halfDone();
  w.others(200);
  await w.ended("paused");
  await w.runner.idle();
  await leaveTemp();
}

const newCleanups = (runner = w.runner) => new Cleanups({ runner, temp: w.file("temp") });
const asked = () => w.read((store) => [...store.keptCopies(KEY), store.keptSaved(KEY)]);
const refs = () =>
  execFileSync(
    "git",
    ["-C", w.file(`mirrors/${KEY.repo}.git`), "for-each-ref", "refs/istack/saved"],
    {
      encoding: "utf8",
    },
  );
/** What there is of the paused run on this Mac. */
const there = () => ({
  copy: existsSync(join(run.worktree, "keys.txt")),
  temp: [claudeTemp(run.session), temp()].map((dir) => existsSync(dir)),
  conversation: w.conversations().length > 0,
  saved: refs().includes("saved/7-1"),
  log: existsSync(run.log),
});
const ALL = { copy: true, temp: [true, true], conversation: true, saved: true, log: true };
const leftovers = async () =>
  (await findLeftovers({ runner: w.runner, temp: w.file("temp"), simctl: async () => "{}" })).items;

/** Nothing of it has gone, and nobody was asked about it, now and after the engine's own looks. */
async function stays(cleanups = newCleanups(), starts = w.starts) {
  await cleanups.look();
  await w.look(starts); // which tidies conversations and what runs showed, too
  await cleanups.look();
  expect(there()).toEqual(ALL);
  expect(asked()).toEqual([undefined]);
  expect(await leftovers()).toEqual([]);
  expect((await w.shown()).copies ?? []).toEqual([]);
}
/** Its next run is at work, in the same conversation. */
async function goesOn() {
  expect((await w.goesOn(2))?.before).toContain(MARKER);
  expect(w.last().outcome).toBe("running");
}

describe(
  "a paused run keeps its copy, temp folders, conversation and saved work, unasked",
  RUNS,
  () => {
    it("over midnight, with the next day's money gone too", async () => {
      await paused("hangs");
      const cleanups = newCleanups();
      await stays(cleanups);
      w.pass(12 * HOUR);
      w.others(200);
      await stays(cleanups);
      w.pass(DAY);
      await w.look();
      await goesOn();
    });

    it("over a restart of the engine", async () => {
      await paused("hangs");
      await w.starts.stop();
      const next = w.another();
      await next.runner.recover();
      await stays(newCleanups(next.runner), next.starts);
      w.pass(DAY);
      await w.look(next.starts);
      await goesOn();
    });

    it("over a week with the limit at 0", async () => {
      await paused("hangs");
      await w.limitIs("0");
      const cleanups = newCleanups();
      for (let day = 0; day < 7; day++) {
        w.pass(DAY);
        await stays(cleanups);
      }
      expect(w.attempts()).toHaveLength(1);
      await w.limitIs("200", "agents-again.yaml");
      await w.look();
      await goesOn();
    });

    it("when the limit was reached while it was being set up, before its agent had done anything", async () => {
      w = await limitWorld("hangs", "hangs");
      w.pass(60_000);
      await w.starts.poll();
      w.others(200); // its clone isn't there yet
      await w.ended("paused");
      await w.runner.idle();
      run = w.last();
      await mkdir(run.worktree, { recursive: true }); // as an engine stopped half way leaves it
      await writeFile(join(run.worktree, "keys.txt"), LEFT_OUT);
      await leaveTemp();
      const cleanups = newCleanups();
      for (let look = 0; look < 2; look++) {
        await cleanups.look();
        expect(there()).toMatchObject({ copy: true, temp: [true, true], log: true });
        expect(asked()).toEqual([undefined]);
        expect(await leftovers()).toEqual([]);
      }
      w.pass(DAY);
      await w.look();
      await w.goesOn(2);
      expect(w.last().outcome).toBe("running");
    });

    it("when an engine that died had recorded its end, and another settles it", async () => {
      await paused("hangs");
      asLeftByADeadEngine(w.file("conductor.db"), 1, true);
      const next = w.another();
      await stays(newCleanups(next.runner), next.starts);
    });

    it("when its work could only be saved later, and some of it not at all", async () => {
      w = await working("hangs");
      const git = faultyGit(w.w.bin);
      git.fails("refs/istack/saved/7-1:"); // as a full disk makes it
      await halfDone();
      w.others(200);
      await w.ended("paused");
      await w.runner.idle();
      expect((await w.shown()).start?.why).toContain("not all of its work is saved yet");
      git.works();
      await w.runner.recover();
      await w.look();
      expect((await w.shown()).start?.why).toContain("its work is saved, but for keys.txt");
      await leaveTemp();
      await stays();
    });

    it("when it was its silence that stopped it", async () => {
      w = await limitWorld("hangs", "hangs");
      const engine = w.another(25);
      await w.look(engine.starts);
      await w.transcript();
      await halfDone();
      await w.ended("quiet");
      await engine.runner.idle();
      await w.limitIs("0"); // so it waits
      Object.assign(engine.runner.deps, { registryFile: w.runner.deps.registryFile });
      await leaveTemp();
      await stays(newCleanups(engine.runner), engine.starts);
      w.pass(2 * DAY);
      await stays(newCleanups(engine.runner), engine.starts);
    });
  },
);

describe("what a paused run left", RUNS, () => {
  const over = (state: "merged" | "closed") => {
    if (state === "merged") {
      w.read((store) => {
        for (const to of ["awaiting_approval", "in_review", "merged"] as const)
          store.setState(KEY.repo, KEY.number, to, w.clock.now);
      });
      return;
    }
    const closedAt = new Date(w.clock.now.getTime() - DAY - 1000).toISOString();
    Object.assign(w.github.issue, { state: "CLOSED", closedAt });
    w.read((store) => {
      const ticket = store.ticket(KEY.repo, KEY.number);
      if (!ticket) throw new Error("no ticket");
      const { state: _, created_at, updated_at, ...facts } = ticket;
      store.upsert({ ...facts, github: "closed" }, w.clock.now);
    });
  };

  it.each(["merged", "closed"] as const)("goes once its ticket is %s", async (state) => {
    await paused();
    await newCleanups().look();
    over(state);
    const cleanups = newCleanups();
    await cleanups.look();
    // What is nowhere else is asked about first, as of any run.
    const [copy, saved] = asked();
    expect(copy?.what).toContain("keys.txt");
    expect(there()).toMatchObject({ copy: true, temp: [false, false] });
    w.read((store) => {
      store.answerCopy({ ...KEY, attempt: 1 }, copy?.print ?? "", "delete");
      if (saved) store.answerSaved(KEY, saved.print, "delete");
    });
    for (let look = 0; look < 2; look++) {
      await cleanups.look();
      w.pass(HOUR);
      await w.look(); // the first takes a closed one's start back
    }
    expect(there()).toMatchObject({ copy: false, temp: [false, false], saved: false });
    await expect.poll(() => there().conversation, wait).toBe(false);
    expect(asked()).toEqual([undefined]);
  });

  it("is a leftover once a later run has begun, and what is only there is asked about", async () => {
    await paused("hangs");
    w.pass(DAY);
    await w.look();
    await goesOn();
    await newCleanups().look();
    expect(there()).toMatchObject({ copy: true, temp: [false, false], saved: true });
    expect(asked()[0]?.what).toContain("keys.txt");
  });
});

it(
  "a pull request that is open to try stays open, whatever its paused ticket waits for",
  RUNS,
  async () => {
    await paused();
    await mkdir(w.file("temp"), { recursive: true });
    vi.stubEnv("TMPDIR", w.file("temp"));
    const { dir } = await newTry();
    vi.unstubAllEnvs();
    const cleanups = newCleanups();
    for (let day = 0; day < 7; day++) {
      w.pass(DAY);
      await cleanups.look();
      expect([existsSync(dir), await leftovers()]).toEqual([true, []]);
    }
    await writeFile(join(dir, "owner.json"), JSON.stringify({ pid: 2 ** 30, started: "" }));
    await cleanups.look();
    expect(existsSync(dir)).toBe(false);
  },
);
