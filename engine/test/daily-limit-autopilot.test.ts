// A night on autopilot at the daily limit: a run it covers is paused and nothing of that ends the cover, so
// after midnight it goes on from there, and a plan the user hasn't okayed is still built without them.
import { afterEach, expect, it } from "vitest";
import { type OwnedWorld, ownedWorld } from "../../test-support/autopilot-world.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type Act, MARKER } from "../../test-support/fake-resuming-claude.ts";
import { autopilotView } from "../src/conductor/autopilot.ts";
import { type Standing, standing } from "../src/conductor/autopilot-work.ts";
import { startLimits } from "../src/conductor/dispatch.ts";

const HOUR = 3_600_000;
const wait = { timeout: 15_000, interval: 20 };

let w: OwnedWorld;
afterEach(() => w.close());

/** Where the ticket stands for autopilot now, with nothing but the store and the limit to go by. */
async function stands(): Promise<Standing> {
  const limits = await startLimits(w.runner.deps);
  return w.read((store) => {
    const ticket = store.routedTicket(KEY.repo, KEY.number);
    if (!ticket) throw new Error("no ticket");
    return standing(store, ticket, {
      ...{ limits, cloud: undefined, now: w.clock.now, main: null },
      ...{ reviews: true, merges: true, undoes: true },
    });
  });
}
const covered = () => w.read((store) => store.isCovered(KEY));
const on = () =>
  w.read((store) => autopilotView(store, KEY.repo, { auto_merge: "off", held: null }, () => null));
async function look() {
  w.pass(60_000);
  await w.starts.poll();
  await w.starts.idle();
}
const outcomes = () => w.attempts().map(({ outcome }) => outcome);

const spend = () =>
  w.read((store) => {
    const at = w.clock.now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), 200, at);
  });

it.each<[string, "low" | "high", Act[], string[]]>([
  ["a plan", "high", ["hangs", "plans"], ["paused", "planned"]],
  [
    "a last look",
    "low",
    ["nothing", "nothing", "hangs", "nothing"],
    ["failed", "failed", "paused", "looked"],
  ],
])(
  "%s is paused too, and made again the next day",
  async (_what, risk, acts, all) => {
    w = await ownedWorld(risk, ...acts);
    const before = all.indexOf("paused");
    await w.go(before);
    await look();
    await expect.poll(async () => (await w.calls()).length, wait).toBe(before + 1);
    spend();
    await expect.poll(outcomes, wait).toEqual(all.slice(0, -1));
    await w.runner.idle();
    expect([w.state(), (await w.shown()).start?.state]).toEqual(["approved", "paused"]);
    w.pass(12 * HOUR);
    await w.go();
    expect(outcomes()).toEqual(all);
  },
  60_000,
);

it("a paused build waits for tomorrow, stays covered, and goes on without the plan's okay", async () => {
  w = await ownedWorld("high", "plans", "hangs", "pr");
  await w.go();
  await look();
  await expect.poll(async () => (await w.calls()).length, wait).toBe(2);
  spend();
  await expect.poll(outcomes, wait).toEqual(["planned", "paused"]);
  await w.runner.idle();
  await look(); // still the same day
  expect(outcomes()).toHaveLength(2);
  expect((await w.shown()).start?.state).toBe("paused");
  expect([await stands(), covered()]).toEqual(["tomorrow", true]);
  expect(on().on?.tickets).toMatchObject([{ number: 7, over: null }]);

  w.pass(12 * HOUR);
  expect(await stands()).toBe("works");
  await look();
  await w.runner.idle();
  expect(outcomes()).toEqual(["planned", "paused", "pr"]);
  const third = (await w.calls())[2];
  expect(third?.before).toContain(MARKER);
  expect(third?.brief).toContain("Nothing went wrong: you were only paused.");
}, 60_000);
