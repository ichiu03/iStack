// What happens in the middle of a step on the small pull requests of a run that works (piece-going.ts): the user
// presses Stop, the agent ends or changes its copy, or the daily limit is reached, while a git or gh call is under way.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  become,
  going,
  goOn,
  hears,
  holdGit,
  isGoing,
  partThen,
  until,
} from "../../test-support/going-world.ts";
import { wait } from "../../test-support/limit-world.ts";
import { others } from "../../test-support/piece-limit.ts";
import { closeWorlds, OWN, type PieceWorld } from "../../test-support/piece-world.ts";
import type { Attempt } from "../src/api.ts";
import { dayStart } from "../src/conductor/day-spend.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await closeWorlds();
});
const LONG = { timeout: 60_000 };
/** The run's commits on their way into the quarantine, for a part or for a save. */
const FETCH = "saving-7-1 .* fetch ";
const run = (w: PieceWorld) => w.attempts()[0] as Attempt;

/** A run that waits with nothing handed in, whose next part is then held as it is fetched. */
async function heldPart(after = "end") {
  const w = await going([`${until("one")}${partThen(1, after)}`], "one");
  const git = holdGit(w, FETCH);
  await goOn(w, "one", after);
  await git.held();
  return { w, ...git };
}

/** A run whose part 1 is open, and waits for CI, while its agent works on. */
async function openPart() {
  const w = await going([partThen(1, "end")], "end");
  w.github.ci("Part 1", "pending");
  await become(w, ["1 open"]);
  return w;
}

describe("Stop pressed while something is under way", LONG, () => {
  it("has nothing noted of a part that was being taken in", async () => {
    const { w, letGo } = await heldPart();
    const stopped = w.engine.runner.stopRun(KEY);
    letGo();
    await stopped;
    expect(w.pieces()).toEqual([]);
    expect(w.attempts()).toMatchObject([{ outcome: "stopped" }]);
  });

  it.each([
    ["looked at its pull request", "pr view 201"],
    ["scanned it for secrets", "pr diff 201"],
    ["claimed it, and gathers what its agent is given", null],
  ])("has no check paid for once the watch had %s", async (_, call) => {
    const w = await openPart();
    // Its end isn't recorded for as long as its work is being saved, so the ticket still says it works.
    const { letGo } = holdGit(w, FETCH);
    let stopped: Promise<boolean> | undefined;
    w.github.before = (args) => {
      const isThen = call ? args.join(" ").startsWith(call) : w.pieces()[0] === "1 checking";
      if (isThen) stopped ??= w.engine.runner.stopRun(KEY);
    };
    w.github.ci("Part 1", "green");
    await w.look();
    expect([w.state(), w.pieces(), w.seen]).toEqual(["running", ["1 open"], []]);
    expect(w.rows()).toMatchObject([{ usd: 0, tries: 0 }]);
    letGo();
    expect(await stopped).toBe(true);
    await w.look(2);
    expect([w.state(), w.pieces(), w.seen]).toEqual(["awaiting_approval", ["1 open"], []]);
  });
});

describe("an agent that does something while a part of it is taken in", LONG, () => {
  it("has that part once when it ends: the end waits for the look", async () => {
    const { w, letGo } = await heldPart();
    const ended = goOn(w, "end");
    // Its log says so once the engine has seen it end, and is at the end's own work.
    await expect.poll(() => readFileSync(run(w).log, "utf8"), wait).toContain("result: success");
    letGo();
    await ended;
    expect(w.pieces()).toEqual(["1 handed"]);
    expect(w.attempts()).toMatchObject([{ outcome: "waiting", reason: null }]);
    expect(readFileSync(run(w).log, "utf8")).not.toContain("couldn't");
  });

  it("has it refused when it changed its copy's git meanwhile", async () => {
    const { w, letGo } = await heldPart();
    execFileSync("git", ["-C", run(w).worktree, "config", "core.sshCommand", "true"]);
    letGo();
    await hears(w, "- `1.json` wasn't taken");
    expect(w.pieces()).toEqual([]);
    isGoing(w);
  });
});

it("a check that fits in no day gives the user no ticket whose run works still", LONG, async () => {
  const w = await openPart();
  const head = w.rows()[0]?.tip as string;
  const day = (ago: number) => dayStart(new Date(w.clock.now.getTime() - ago * 24 * 60 * 60_000));
  // It was stopped at the limit yesterday too.
  w.read((store) => store.limitReview({ ...KEY, head }, day(1), day(2)));
  // The run is paused for the limit too, but only once its work is saved.
  const { held, letGo } = holdGit(w, FETCH);
  let isStopped = false;
  const said = vi.spyOn(console, "error");
  w.reviewer.review = async ({ signal }) => {
    others(w, 200);
    await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
    isStopped = true;
    throw new Error("stopped");
  };
  w.github.ci("Part 1", "green");
  await w.look();
  await held();
  await expect.poll(() => [isStopped, w.pieces()], wait).toEqual([true, ["1 open"]]);
  expect(w.state()).toBe("running");
  letGo();
  await w.engine.runner.idle();
  expect(w.attempts()).toMatchObject([{ outcome: "paused" }]);
  expect(w.subjects(OWN)).toEqual([]);
  // The state's own rules would refuse it too, and the step would end in an error.
  expect(said.mock.calls.flat().join("\n")).not.toContain("can't move");
});
