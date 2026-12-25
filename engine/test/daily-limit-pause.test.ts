// The daily limit is the only limit: at it a run that is going is saved, stopped and paused, and goes on from
// there, in the same conversation, once there is room. The real adapter on real git, with a `claude` that
// goes on with conversations; the clock is the test's.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COMMITS, KEY } from "../../test-support/cant-do-world.ts";
import { type Act, MARKER } from "../../test-support/fake-resuming-claude.ts";
import {
  approvedWorld,
  filesUnder,
  type OneOwnerWorld,
} from "../../test-support/one-owner-world.ts";
import type { Attempt } from "../src/api.ts";

const HOUR = 3_600_000;
const wait = { timeout: 15_000, interval: 20 };

let w: OneOwnerWorld;
let more: ReturnType<OneOwnerWorld["newEngine"]>[] = [];
afterEach(async () => {
  for (const { runner, starts } of more) {
    await runner.stopAll();
    await runner.idle();
    await starts.stop();
  }
  more = [];
  await w.close();
});

const last = () => w.attempts().at(-1) as Attempt;
const failures = () => w.read((store) => store.failedAttempts(KEY.repo, KEY.number));
/** Other work of today cost `usd`. */
const others = (usd: number) =>
  w.read((store) => {
    const at = w.clock.now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
  });
const setLimit = (on: "on" | "off") => writeFile(w.file("settings"), `daily_limit=${on}\n`);
async function raiseLimit(usd: number) {
  const text = readFileSync(w.runner.deps.registryFile, "utf8");
  const registryFile = w.file("agents.yaml");
  await writeFile(registryFile, text.replace("daily_cap_usd: 200", `daily_cap_usd: ${usd}`));
  Object.assign(w.runner.deps, { registryFile });
}

/** One look at what is due, a minute later; what starts goes on. */
async function look(starts = w.starts) {
  w.pass(60_000);
  await starts.poll();
  await starts.idle();
}

/** The transcript of the last run, once its claude writes one. */
async function transcript() {
  const { session } = last();
  const find = () =>
    existsSync(w.w.claudeProjects)
      ? filesUnder(w.w.claudeProjects, []).find((path) => path.endsWith(`${session}.jsonl`))
      : undefined;
  await expect.poll(find, wait).toBeTruthy();
  return find() as string;
}

/** The ticket's first run, at work: it has said a word. */
async function working(...plan: Act[]) {
  w = await approvedWorld(...plan);
  await look();
  const path = await transcript();
  await expect.poll(() => readFileSync(path, "utf8"), wait).toContain(MARKER);
}

const ended = (outcome: string) =>
  expect
    .poll(() => [w.attempts().length, last().outcome], wait)
    .toEqual([w.attempts().length, outcome]);

/** The next run is at work, and what it was given. */
async function goesOn(attempt: number) {
  await expect.poll(async () => (await w.calls()).length, wait).toBe(attempt);
  return (await w.calls())[attempt - 1];
}

/** A line of a transcript: one message that wrote `tokens`. */
const message = (id: string, output_tokens: number) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: new Date().toISOString(),
    message: {
      id,
      model: "claude-opus-5-5",
      content: [],
      usage: { input_tokens: 0, output_tokens },
    },
  })}\n`;
/** The transcript of a helper of the last run's. */
const helper = async (name: string) =>
  join((await transcript()).replace(/\.jsonl$/, ""), "subagents", `agent-${name}.jsonl`);

/** A helper of the last run wrote $180 worth, and that was seen; its transcript. */
async function spends180() {
  const path = await helper("one");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, message("h1", 9_000_000));
  await expect.poll(() => last().usd, wait).toBeGreaterThan(180);
  return path;
}

describe("at the daily limit", { timeout: 60_000 }, () => {
  it("a run is saved with what a helper has half written, paused, and goes on from there the next day", async () => {
    await working("hangs", "pr");
    const clone = last().worktree;
    await writeFile(join(clone, "done.txt"), "done\n");
    execFileSync("sh", ["-c", COMMITS], { cwd: clone });
    await writeFile(join(clone, "half.txt"), "the first half of a sen");
    w.pass(HOUR);
    others(200);
    await ended("paused");
    expect(last().reason).toMatch(
      /^the daily limit is reached: \$20\d\.\d\d of \$200 is spent today$/,
    );
    await w.runner.idle();
    expect([w.state(), failures()]).toEqual(["approved", 0]);
    expect((await w.shown()).start?.state).toBe("paused"); // at once, not at the next look
    const { due_at } = w.read((store) => store.start(KEY.repo, KEY.number)) ?? {};
    expect(due_at).toBe(last().started_at); // in front of what hasn't begun

    await look(); // still the same day
    expect(w.attempts()).toHaveLength(1);
    const { start } = await w.shown();
    expect(start?.state).toBe("paused");
    expect(start?.why).toMatch(
      /^it is paused: \$20\d\.\d\d of the daily limit of \$200 is spent; its work is saved and nothing is lost; it goes on from there after midnight, or as soon as you raise the limit or switch it off$/,
    );

    w.pass(12 * HOUR);
    await look();
    const call = await goesOn(2);
    expect(call?.before).toContain(MARKER); // the same conversation
    expect(call?.brief).toContain("Nothing went wrong: you were only paused.");
    await w.runner.idle();
    expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["paused", "pr"]);
    const branch = `refs/heads/${last().branch}`;
    expect(w.git("fetch", "-q", "origin", branch)).toBe("");
    expect(w.git("show", "FETCH_HEAD:done.txt")).toBe("done");
    expect(w.git("show", "FETCH_HEAD:half.txt")).toBe("the first half of a sen");
    expect(failures()).toBe(0);
  });

  it("saves what is committed before it stops the run", async () => {
    await working("hangs");
    await writeFile(join(last().worktree, "done.txt"), "done\n");
    execFileSync("sh", ["-c", COMMITS], { cwd: last().worktree });
    const saved = () => w.read((store) => store.savedBy(last()))?.saved ?? null;
    const { runner } = w;
    const [stop, asItStops] = [runner.stop.bind(runner), [] as (string | null)[]];
    runner.stop = (...args) => {
      asItStops.push(saved());
      return stop(...args);
    };
    expect(saved()).toBeNull();
    others(200);
    await ended("paused");
    expect(asItStops).toEqual([expect.any(String)]);
  });

  it("goes on however many days in a row it is paused, by the one yes it had", async () => {
    const days = 5; // one that is cut short goes on three times
    await working(...Array<Act>(days).fill("hangs"), "pr");
    for (let day = 1; day <= days; day++) {
      others(200);
      await ended("paused");
      await w.runner.idle();
      w.pass(24 * HOUR);
      await look();
      await goesOn(day + 1);
    }
    await w.runner.idle();
    expect([w.state(), last().outcome, failures()]).toEqual(["in_review", "pr", 0]);
  });

  it("counts what the run and its helpers write as they go, and pauses it by that alone", async () => {
    await working("hangs");
    const seen = () => last().usd;
    await expect.poll(seen, wait).toBeGreaterThan(1.9); // its own message, at $2
    const before = seen();
    const path = await helper("one");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, message("h1", 1_000_000));
    await expect.poll(seen, wait).toBeCloseTo(before + 20, 3);
    const line = message("h2", 1_000_000);
    await appendFile(path, line.slice(0, 40)); // half a line counts once it is whole
    const two = await helper("two");
    await writeFile(two, message("h3", 500_000));
    await expect.poll(seen, wait).toBeCloseTo(before + 30, 3);
    await appendFile(path, line.slice(40));
    await expect.poll(seen, wait).toBeCloseTo(before + 50, 3);
    expect(last().outcome).toBe("running");
    await appendFile(two, message("h4", 8_000_000));
    await ended("paused");
    expect(last().usd).toBeGreaterThan(200);
  });

  it.each([
    ["raised", () => raiseLimit(900)],
    ["switched off", () => setLimit("off")],
  ])("goes on as soon as the limit is %s", async (_how, change) => {
    await working("hangs", "pr");
    others(200);
    await ended("paused");
    await w.runner.idle();
    await look();
    expect(w.attempts()).toHaveLength(1);
    await change();
    await look();
    expect((await goesOn(2))?.before).toContain(MARKER);
  });

  it("stays paused over a restart of iStack, and the next engine goes on with it", async () => {
    await working("hangs", "pr");
    others(200);
    await ended("paused");
    await w.runner.idle();
    const next = w.newEngine();
    more.push(next);
    await look(next.starts);
    expect(w.attempts()).toHaveLength(1);
    expect((await w.shown()).start?.state).toBe("paused");
    w.pass(12 * HOUR);
    await look(next.starts);
    expect((await goesOn(2))?.before).toContain(MARKER);
  });

  it("is about today alone: what a run had cost by midnight is yesterday's", async () => {
    await working("hangs");
    const path = await spends180();
    w.pass(12 * HOUR + 60_000);
    await appendFile(path, message("h2", 9_000_000));
    await expect.poll(() => last().usd, wait).toBeGreaterThan(360);
    const midnight = new Date(w.clock.now);
    midnight.setHours(0, 0, 0, 0);
    expect(w.read((store) => store.spentSince(midnight.toISOString()))).toBeCloseTo(180, 3);
    expect(last().outcome).toBe("running");
    await appendFile(path, message("h3", 1_100_000)); // $202 today
    await ended("paused");
  });

  it("pauses nothing while it is switched off", async () => {
    await working("hangs");
    await setLimit("off");
    others(900);
    const path = await spends180(); // so it was looked at since
    await appendFile(path, message("h2", 9_000_000));
    await expect.poll(() => last().usd, wait).toBeGreaterThan(360);
    expect(last().outcome).toBe("running");
  });
});

describe("a run nothing is heard of", { timeout: 60_000 }, () => {
  /** The first run, on an engine whose minutes are short, stopped for its silence. */
  async function quiet(...plan: Act[]) {
    w = await approvedWorld(...plan);
    const engine = w.newEngine(25);
    more.push(engine);
    await look(engine.starts);
    await ended("quiet");
    await engine.runner.idle();
    return engine;
  }

  it("is saved and goes on in the same conversation, with no try used", async () => {
    const { starts } = await quiet("hangs", "hangs");
    expect(last().reason).toMatch(/^it said nothing for \d+ minutes$/);
    expect([w.state(), failures()]).toEqual(["approved", 0]);
    await look(starts);
    expect((await goesOn(2))?.before).toContain(MARKER);
  });

  it("the second time in a row with nothing new done, it failed", async () => {
    const { starts, runner } = await quiet("hangs", "hangs");
    await look(starts);
    await goesOn(2);
    await ended("failed");
    await runner.idle();
    expect(last().reason).toBe("it went quiet twice in a row, and did nothing new in between");
    expect(failures()).toBe(1);
  });

  it("but not when a file was saved in between", async () => {
    const { starts, runner } = await quiet("hangs", "hangs");
    await look(starts);
    await writeFile(join(last().worktree, "new.txt"), "new\n");
    await expect.poll(() => [w.attempts().length, last().outcome], wait).toEqual([2, "quiet"]);
    await runner.idle();
    expect(failures()).toBe(0);
  });
});
