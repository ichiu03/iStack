// Which runs go to the cloud, how many, what they count for in the day's money, and the ticket that falls
// back to the Mac when GitHub won't run it.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld, ghFails, isAsk } from "../../test-support/cloud-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { dayStart } from "../src/conductor/dispatch.ts";
import { readCloud } from "../src/settings.ts";

const SLOW = 60_000;
const MAC = "### Waits for\nNeeds the Mac: the signed app\n";
let world: CloudWorld;
afterEach(() => world.close());

const spent = () => world.read((store) => store.spentSince(dayStart(world.clock.now)));
const startOf = (number: number) => world.read((store) => store.start(KEY.repo, number));

/** What the agent says it cost; by its count of tokens it is another sum, $0.75. */
const SAYS = JSON.stringify({ type: "result", subtype: "success", total_cost_usd: 0.01 });
const USED = JSON.stringify({
  type: "assistant",
  message: {
    id: "m1",
    model: "claude-opus-5-5",
    content: [],
    usage: { input_tokens: 0, output_tokens: 30_000 },
  },
});

describe("the day's money", () => {
  it(
    "counts a run in the cloud in full, going and ended, whatever the agent says it cost",
    async () => {
      world = await cloudWorld({ script: `echo '${USED}'\necho '${SAYS}'` });
      await world.approve();
      await world.begin();
      expect(spent()).toBe(15);
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ usd: 15 }]);
      expect(spent()).toBe(15);
      const about = world.place()?.about_usd ?? 0;
      expect(about).toBeGreaterThan(0.01);
      expect(about).toBeLessThan(15);
    },
    SLOW,
  );

  it(
    "holds the next start once runs that still go have it all",
    async () => {
      world = await cloudWorld({ plan: ["hangs", "hangs"] });
      const registryFile = world.file("agents.yaml");
      const text = readFileSync(REGISTRY, "utf8").replace(
        "daily_cap_usd: 200",
        "daily_cap_usd: 15",
      );
      writeFileSync(registryFile, text);
      const engine = world.engine({ registryFile });
      await world.others("", "");
      await world.begin(engine);
      expect(world.where()).toHaveLength(1);
      await world.begin(engine);
      expect(world.where()).toHaveLength(1);
      expect(startOf(9) ?? startOf(8)).toMatchObject({ wait: "daily_limit" });
    },
    SLOW,
  );
});

describe("where a run goes", () => {
  it(
    "is the cloud unless the ticket needs the Mac, and neither place fills the other",
    async () => {
      world = await cloudWorld({ plan: Array(6).fill("hangs") });
      appendFileSync(world.file("settings"), "cloud_at_once=2\n");
      // Three each: the Mac takes two at once by the registry.
      await world.others(MAC, MAC, MAC, "", "", "");
      await world.begin();
      await world.begin();
      expect(world.where()).toEqual([
        [8, "mac"],
        [9, "mac"],
        [11, "cloud"],
        [12, "cloud"],
      ]);
      expect(startOf(10)).toMatchObject({
        wait: "slot",
        why: "2 runs are going, the most at once; it starts when one ends",
      });
      expect(startOf(13)).toMatchObject({
        wait: "slot",
        why: "2 runs are going in the cloud, the most at once; it starts when one ends",
      });
    },
    SLOW,
  );

  it(
    "is the Mac while the cloud is full, which was full first",
    async () => {
      world = await cloudWorld({ plan: Array(4).fill("hangs") });
      appendFileSync(world.file("settings"), "cloud_at_once=2\n");
      await world.others("", "", "", MAC, MAC);
      await world.begin();
      await world.begin();
      expect(world.where()).toEqual([
        [8, "cloud"],
        [9, "cloud"],
        [11, "mac"],
        [12, "mac"],
      ]);
    },
    SLOW,
  );

  it(
    "is the Mac with the setting off, which it is until the user says so",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      writeFileSync(world.file("settings"), "");
      expect(await readCloud(world.file("settings"))).toEqual({ cloud: "off", at_once: 5 });
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.place()).toBeUndefined();
      expect(world.ghCalls.filter((args) => args.join(" ").includes("actions/"))).toEqual([]);
    },
    SLOW,
  );
});

describe("GitHub refusing to run it", () => {
  it.each([
    ["no such workflow", "gh: Not Found (HTTP 404)"],
    ["a workflow of another shape", "gh: Unexpected inputs provided (HTTP 422)"],
    ["no login", "To get started with GitHub CLI, please run:  gh auth login"],
  ])(
    "has the ticket run on the Mac, said once, and uses up no try (%s)",
    async (_name, stderr) => {
      world = await cloudWorld({ plan: ["nothing", "pr"] });
      world.faults.before = async (args) => {
        if (args.some((arg) => arg.includes("/actions/"))) throw ghFails(stderr);
      };
      await world.approve();
      await world.go();
      expect(world.attempts()).toEqual([]);
      expect(spent()).toBe(0);
      expect(world.kept()).toEqual([]);
      const { not_cloud } = await world.shown();
      expect(not_cloud).toBeTruthy();
      const asked = world.ghCalls.filter((args) => args.join(" ").includes("/actions/")).length;
      await world.go(2);
      expect(world.attempts()).toMatchObject([
        { attempt: 1, outcome: "failed" },
        { attempt: 2, outcome: "pr" },
      ]);
      expect(world.place()).toBeUndefined();
      expect(world.ghCalls.filter((args) => args.join(" ").includes("/actions/"))).toHaveLength(
        asked,
      );
    },
    SLOW,
  );

  it(
    "for a ticket the user stopped meanwhile starts nothing on the Mac",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
      const { promise: go, resolve: answer } = Promise.withResolvers<void>();
      world.faults.before = async (args) => {
        if (!isAsk(args)) return;
        ask();
        await go;
        throw ghFails("gh: Not Found (HTTP 404)");
      };
      await world.approve();
      await world.begin();
      await asked;
      const stopped = world.runner.stopRun(KEY);
      answer();
      expect(await stopped).toBe(true);
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 0 }]);
    },
    SLOW,
  );
});
