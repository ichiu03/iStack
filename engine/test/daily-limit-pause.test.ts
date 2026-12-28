// The daily limit is the only limit: at it a run that is going is saved, stopped and paused, and goes on from
// there, in the same conversation, once there is room. The real adapter on real git, with a `claude` that
// goes on with conversations; the clock is the test's.
import { execFileSync } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COMMITS, KEY } from "../../test-support/cant-do-world.ts";
import { type Act, MARKER } from "../../test-support/fake-resuming-claude.ts";
import {
  HOUR,
  type LimitWorld,
  limitWorld,
  message,
  wait,
  working,
} from "../../test-support/limit-world.ts";
import { pausedWait } from "../src/conductor/pause.ts";

let w: LimitWorld;
afterEach(() => w.close());

/** A helper of the last run wrote $180 worth, and that was seen; its transcript. */
async function spends180() {
  const path = await w.helper("one");
  await writeFile(path, message("h1", 9_000_000));
  await expect.poll(() => w.last().usd, wait).toBeGreaterThan(180);
  return path;
}

describe("at the daily limit", { timeout: 60_000 }, () => {
  it("a run is saved with what a helper has half written, paused, and goes on from there the next day", async () => {
    w = await working("hangs", "pr");
    const clone = w.last().worktree;
    await writeFile(join(clone, "done.txt"), "done\n");
    execFileSync("sh", ["-c", COMMITS], { cwd: clone });
    await writeFile(join(clone, "half.txt"), "the first half of a sen");
    w.pass(HOUR);
    w.others(200);
    await w.ended("paused");
    expect(w.last().reason).toMatch(
      /^the daily limit is reached: \$20\d\.\d\d of \$200 is spent today$/,
    );
    await w.runner.idle();
    expect([w.state(), w.failures()]).toEqual(["approved", 0]);
    expect((await w.shown()).start?.state).toBe("paused"); // at once, not at the next look
    const { due_at } = w.read((store) => store.start(KEY.repo, KEY.number)) ?? {};
    expect(due_at).toBe(w.last().started_at); // in front of what hasn't begun

    await w.look(); // still the same day
    expect(w.attempts()).toHaveLength(1);
    const { start } = await w.shown();
    expect(start?.state).toBe("paused");
    expect(start?.why).toMatch(
      /^it is paused: \$20\d\.\d\d of the daily limit of \$200 is spent; its work is saved and nothing is lost; it goes on from there after midnight, or as soon as you raise today's limit or switch the limit off in the settings$/,
    );

    w.pass(12 * HOUR);
    await w.look();
    const call = await w.goesOn(2);
    expect(call?.before).toContain(MARKER); // the same conversation
    expect(call?.brief).toContain("Nothing went wrong: you were only paused.");
    await w.runner.idle();
    expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["paused", "pr"]);
    const branch = `refs/heads/${w.last().branch}`;
    expect(w.git("fetch", "-q", "origin", branch)).toBe("");
    expect(w.git("show", "FETCH_HEAD:done.txt")).toBe("done");
    expect(w.git("show", "FETCH_HEAD:half.txt")).toBe("the first half of a sen");
    expect(w.failures()).toBe(0);
  });

  it("says what was left out of the save, and never that nothing is lost then", async () => {
    w = await working("hangs");
    await writeFile(join(w.last().worktree, "done.txt"), "done\n");
    await writeFile(join(w.last().worktree, "keys.txt"), `AKIA${"Q7".repeat(8)}\n`);
    w.others(200);
    await w.ended("paused");
    await w.runner.idle();
    const kept =
      "; its work is saved, but for keys.txt (it holds something that looks like a password or a key); it goes on from there after midnight,";
    for (const look of [async () => {}, w.look]) {
      await look(); // at once, and at a later look
      const why = (await w.shown()).start?.why;
      expect(why).toContain(kept);
      expect(why).not.toContain("nothing is lost");
    }
  });

  it.each([
    ["not all of it", { saved: "abc", lost: "over 3", further: true }, "could be saved"],
    ["not yet", { saved: null, lost: "git failed", further: false, kept: true }, "is saved yet"],
  ])("nor when %s could be saved", (_which, saved, words) => {
    const { why } = pausedWait(saved, { spent: 200, cap: 200 });
    expect(why).toContain(`; not all of its work ${words}`);
    expect(why).not.toContain("nothing is lost");
  });

  it("a run that makes the user's pick keeps its half-done work too, as it goes on from there", async () => {
    w = await working("hangs");
    w.read((store) => store.noteTasteRun(w.last()));
    await writeFile(join(w.last().worktree, "half.txt"), "the first half of a sen");
    w.others(200);
    await w.ended("paused");
    await w.runner.idle();
    const saved = w.read((store) => store.savedBy(w.last()));
    expect(saved).toMatchObject({ saved: expect.stringMatching(/^[0-9a-f]{40}$/), lost: null });
  });

  it("saves what is committed before it stops the run", async () => {
    w = await working("hangs");
    await writeFile(join(w.last().worktree, "done.txt"), "done\n");
    execFileSync("sh", ["-c", COMMITS], { cwd: w.last().worktree });
    const saved = () => w.read((store) => store.savedBy(w.last()))?.saved ?? null;
    const { runner } = w;
    const [stop, asItStops] = [runner.stop.bind(runner), [] as (string | null)[]];
    runner.stop = (...args) => {
      asItStops.push(saved());
      return stop(...args);
    };
    expect(saved()).toBeNull();
    w.others(200);
    await w.ended("paused");
    expect(asItStops).toEqual([expect.any(String)]);
  });

  it("goes on however many days in a row it is paused, by the one yes it had", async () => {
    const days = 5; // one that is cut short goes on three times
    w = await working(...Array<Act>(days).fill("hangs"), "pr");
    for (let day = 1; day <= days; day++) {
      w.others(200);
      await w.ended("paused");
      await w.runner.idle();
      w.pass(24 * HOUR);
      await w.look();
      await w.goesOn(day + 1);
    }
    await w.runner.idle();
    expect([w.state(), w.last().outcome, w.failures()]).toEqual(["in_review", "pr", 0]);
  });

  it("counts what the run and its helpers write as they go, and pauses it by that alone", async () => {
    w = await working("hangs");
    const seen = () => w.last().usd;
    await expect.poll(seen, wait).toBeGreaterThan(1.9); // its own message, at $2
    const before = seen();
    const path = await w.helper("one");
    await writeFile(path, message("h1", 1_000_000));
    await expect.poll(seen, wait).toBeCloseTo(before + 20, 3);
    const line = message("h2", 1_000_000);
    await appendFile(path, line.slice(0, 40)); // half a line counts once it is whole
    const two = await w.helper("two");
    await writeFile(two, message("h3", 500_000));
    await expect.poll(seen, wait).toBeCloseTo(before + 30, 3);
    await appendFile(path, line.slice(40));
    await expect.poll(seen, wait).toBeCloseTo(before + 50, 3);
    expect(w.last().outcome).toBe("running");
    await appendFile(two, message("h4", 8_000_000));
    await w.ended("paused");
    expect(w.last().usd).toBeGreaterThan(200);
  });

  it.each([
    ["raised", () => w.limitIs("900")],
    ["switched off", () => w.setLimit("off")],
  ])("goes on as soon as the limit is %s", async (_how, change) => {
    w = await working("hangs", "pr");
    w.others(200);
    await w.ended("paused");
    await w.runner.idle();
    await w.look();
    expect(w.attempts()).toHaveLength(1);
    await change();
    await w.look();
    expect((await w.goesOn(2))?.before).toContain(MARKER);
  });

  it("stays paused over a restart of iStack, and the next engine goes on with it", async () => {
    w = await working("hangs", "pr");
    w.others(200);
    await w.ended("paused");
    await w.runner.idle();
    const next = w.another();
    await w.look(next.starts);
    expect(w.attempts()).toHaveLength(1);
    expect((await w.shown()).start?.state).toBe("paused");
    w.pass(12 * HOUR);
    await w.look(next.starts);
    expect((await w.goesOn(2))?.before).toContain(MARKER);
  });

  it("is about today alone: what a run had cost by midnight is yesterday's", async () => {
    w = await working("hangs");
    const path = await spends180();
    w.pass(12 * HOUR + 60_000);
    await appendFile(path, message("h2", 9_000_000));
    await expect.poll(() => w.last().usd, wait).toBeGreaterThan(360);
    const midnight = new Date(w.clock.now);
    midnight.setHours(0, 0, 0, 0);
    expect(w.read((store) => store.spentSince(midnight.toISOString()))).toBeCloseTo(180, 3);
    expect(w.last().outcome).toBe("running");
    await appendFile(path, message("h3", 1_100_000)); // $202 today
    await w.ended("paused");
  });

  it("pauses nothing while it is switched off", async () => {
    w = await working("hangs");
    await w.setLimit("off");
    w.others(900);
    const path = await spends180(); // so it was looked at since
    await appendFile(path, message("h2", 9_000_000));
    await expect.poll(() => w.last().usd, wait).toBeGreaterThan(360);
    expect(w.last().outcome).toBe("running");
  });

  it("pauses nothing either when it is switched off as a look has just read it", async () => {
    w = await working("hangs");
    const [on, off] = [w.runner.deps.settingsFile, w.file("switched-off")];
    await writeFile(off, "daily_limit=off\n");
    let reads = 0;
    Object.defineProperty(w.runner.deps, "settingsFile", {
      get() {
        reads += 1;
        if (reads > 1) return off;
        w.others(900); // the limit was off before this was spent
        return on;
      },
    });
    await expect.poll(() => reads, wait).toBeGreaterThan(5); // a run that is being paused isn't looked at
    expect(w.last().outcome).toBe("running");
  });
});

describe("a run nothing is heard of", { timeout: 60_000 }, () => {
  /** The first run, on an engine whose minutes are short, stopped for its silence. */
  async function quiet(...plan: Act[]) {
    w = await limitWorld(...plan);
    const engine = w.another(25);
    await w.look(engine.starts);
    await w.ended("quiet");
    await engine.runner.idle();
    return engine;
  }

  it("is saved and goes on in the same conversation, with no try used", async () => {
    const { starts } = await quiet("hangs", "hangs");
    expect(w.last().reason).toMatch(/^it said nothing for \d+ minutes$/);
    expect([w.state(), w.failures()]).toEqual(["approved", 0]);
    await w.look(starts);
    expect((await w.goesOn(2))?.before).toContain(MARKER);
  });

  it("the second time in a row with nothing new done, it failed", async () => {
    const { starts, runner } = await quiet("hangs", "hangs");
    await w.look(starts);
    await w.goesOn(2);
    await w.ended("failed");
    await runner.idle();
    expect(w.last().reason).toBe("it went quiet twice in a row, and did nothing new in between");
    expect(w.failures()).toBe(1);
  });

  it("but not when a file was saved in between", async () => {
    const { starts, runner } = await quiet("hangs", "hangs");
    await w.look(starts);
    await writeFile(join(w.last().worktree, "new.txt"), "new\n");
    await expect.poll(() => [w.attempts().length, w.last().outcome], wait).toEqual([2, "quiet"]);
    await runner.idle();
    expect(w.failures()).toBe(0);
  });
});
