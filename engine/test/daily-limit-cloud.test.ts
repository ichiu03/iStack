// The daily limit with a run on the Mac and one in the cloud going at once. Only the first can be paused: the
// second can't be saved as it goes, so it has limits of its own and counts at all of them from its start.
import { afterEach, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { dayStart } from "../src/conductor/dispatch.ts";

const MAC = "### Waits for\nNeeds the Mac: the signed app\n";
let world: CloudWorld;
afterEach(() => world.close());

it("pauses the run on the Mac, leaves the one in the cloud going, and starts nothing new in either", async () => {
  world = await cloudWorld({ plan: Array(4).fill("hangs") });
  await world.others(MAC, "");
  await world.begin();
  expect(world.where()).toEqual([
    [8, "mac"],
    [9, "cloud"],
  ]);
  const spent = () => world.read((store) => store.spentSince(dayStart(world.clock.now)));
  expect(spent()).toBeGreaterThanOrEqual(15); // all of the cloud's, though it has said nothing yet
  world.read((store) => {
    const at = world.clock.now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), 300, at);
  });
  await world.others(MAC, "", MAC, "");
  await expect.poll(world.where, { timeout: 20_000 }).toEqual([[9, "cloud"]]);
  await world.begin();
  expect(world.where()).toEqual([[9, "cloud"]]);
  const [run] = world.read((store) => store.attempts(KEY.repo, 8));
  expect(run?.outcome).toBe("paused");
  expect(world.read((store) => store.failedAttempts(KEY.repo, 8))).toBe(0);
  const starts = () =>
    [8, 11].map((number) => world.read((store) => store.start(KEY.repo, number))?.wait);
  await expect.poll(starts, { timeout: 20_000 }).toEqual(["paused", "daily_limit"]);
}, 60_000);
