// A cloud run outlives its engine, and the user's stop outlives neither: whatever the engine was doing
// when it went, the next one finds the same run, never starts a second, and leaves no key behind.
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { busyFile } from "../../test-support/cloud-github.ts";
import { type CloudWorld, cloudWorld, ghFails, isAsk } from "../../test-support/cloud-world.ts";

const SLOW = 60_000;
let world: CloudWorld;
afterEach(() => world.close());

const dispatches = () => world.ghCalls.filter(isAsk).length;

describe("an engine that goes while its run is in the cloud", () => {
  it.each([
    ["with the request on disk and GitHub not asked", "before", "cloud-run.yml/runs"],
    ["just before it asks for the run", "before", "/dispatches"],
    ["with GitHub's answer to that lost", "after", "/dispatches"],
    ["once the run is known", "before", "actions/runs/"],
    ["while the run goes", "after", "actions/runs/"],
    ["once its result is fetched", "after", "/zip"],
    ["with its work pushed and no PR yet", "before", "pr create"],
    ["with its PR open and nothing recorded", "after", "pr create"],
  ] as const)(
    "leaves one run, which the next engine brings to its PR (killed %s)",
    async (_name, when, call) => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      await world.approve();
      expect(world.engineThat("killed", when, call)).toBe("SIGKILL");
      expect(world.attempts()).toMatchObject([{ ended_at: null, usd: 37.5 }]);
      const [kept] = world.kept();
      expect(statSync(kept ?? "").mode & 0o777).toBe(0o600);
      expect(statSync(dirname(kept ?? "")).mode & 0o777).toBe(0o700);
      expect(await world.recover()).toBe(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", pr: 107, usd: 37.5 }]);
      expect(world.runs()).toHaveLength(1);
      expect(await world.calls()).toHaveLength(1);
      expect(world.state()).toBe("in_review");
      // Nobody can tell whether the ask it was killed before got out, so that one is still looked for.
      expect(world.kept()).toHaveLength(when === "before" && call === "/dispatches" ? 1 : 0);
      for (const file of world.kept())
        expect(readFileSync(file, "utf8")).toMatch(/"privateKey":\s*""/);
      expect(world.ledger()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "had asked for nothing: the run is over, costs nothing, and the ticket goes on by itself",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      await world.approve();
      expect(world.engineThat("killed", "before", "--json labels")).toBe("SIGKILL");
      expect(await world.recover()).toBe(1);
      expect(world.attempts()).toMatchObject([{ outcome: "orphaned", usd: 0 }]);
      await world.go();
      expect(world.attempts()[1]).toMatchObject({ outcome: "pr" });
      expect(world.runs()).toHaveLength(1);
    },
    SLOW,
  );

  it.each(["before", "after"] as const)(
    "is shut down, as for an update, and leaves the run going (%s it is asked for)",
    async (when) => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      await world.approve();
      expect(world.engineThat("shut down", when, "/dispatches")).toBe(0);
      expect(world.attempts()).toMatchObject([{ ended_at: null, outcome: "running" }]);
      expect(world.kept()).toHaveLength(1);
      await world.recover();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.runs()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "leaves it to one of two engines that look at once",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      await world.approve();
      world.engineThat("killed", "after", "/dispatches");
      const taken = await Promise.all([world.recover(), world.recover(world.engine())]);
      expect(taken.toSorted()).toEqual([0, 1]);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.ledger()).toHaveLength(1);
    },
    SLOW,
  );

  const stops: [string, () => void][] = [
    [
      "in the run's own file",
      () => {
        const [file = ""] = world.kept();
        const kept = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(file, JSON.stringify({ ...kept, stop: true }));
      },
    ],
    [
      "at the press, and no further",
      () => world.read((store) => store.setCloudStopping({ ...KEY, attempt: 1 })),
    ],
  ];
  it.each(stops)(
    "had been told to stop it: the next one still does (kept %s)",
    async (_name, keep) => {
      world = await cloudWorld({ plan: ["hangs"] });
      await world.approve();
      world.engineThat("killed", "after", "actions/runs/");
      keep();
      await world.recover();
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", reason: "you stopped it" }]);
      expect(world.runs()).toMatchObject([{ conclusion: "cancelled" }]);
    },
    SLOW,
  );
});

describe("a start that isn't known to have worked", () => {
  it(
    "is looked for again as the same run, not failed, and never asked for twice",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      const late = ghFails("gh: Bad Gateway (HTTP 502)");
      let down = 12; // more looks than one start makes, so it ends as unknown at least once
      world.faults.after = async (args) => {
        if (args.some((arg) => arg.endsWith("/dispatches"))) throw late;
      };
      world.faults.before = async (args) => {
        const looks = args.some((arg) => arg.includes("cloud-run.yml/runs"));
        if (looks && world.runs().length && down-- > 0) throw late;
      };
      await world.approve();
      await world.go();
      expect(down).toBeLessThan(1);
      expect(dispatches()).toBe(1);
      expect(world.runs()).toHaveLength(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(await world.log(1)).toContain("isn't known whether GitHub started a run");
    },
    SLOW,
  );

  it(
    "doesn't start on the Mac as well when GitHub refuses to say, though it may have started it",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      let refusals = 12; // more looks than one start makes
      world.faults.after = async (args) => {
        if (args.some((arg) => arg.endsWith("/dispatches"))) throw ghFails("gh: HTTP 502");
      };
      world.faults.before = async (args) => {
        const looks = args.some((arg) => arg.includes("cloud-run.yml/runs"));
        if (looks && world.runs().length && refusals-- > 0) throw ghFails("gh: HTTP 404");
      };
      await world.approve();
      await world.go(2);
      expect(refusals).toBeLessThan(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.place()).toMatchObject({ state: "finished" });
      expect(world.runs()).toHaveLength(1);
      expect(await world.calls()).toHaveLength(1);
    },
    SLOW,
  );
});

describe("the user's stop", () => {
  it(
    "ends the run on GitHub, and keeps the work so far",
    async () => {
      world = await cloudWorld({ script: "echo half > half.txt; commit 'Half'; sleep 1000" });
      await world.approve();
      await world.begin();
      await expect.poll(() => world.runs()[0]?.status, { timeout: SLOW }).toBe("in_progress");
      await expect.poll(() => world.place()?.state, { timeout: SLOW }).toBe("running");
      await world.worked();
      expect(await world.runner.stopRun(KEY)).toBe(true);
      await world.runner.idle();
      expect(world.runs()).toMatchObject([{ status: "completed", conclusion: "cancelled" }]);
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 37.5 }]);
      expect(world.read((s) => s.lastSaved(KEY.repo, KEY.number))).toBe(1);
      expect(world.kept()).toEqual([]);
      await world.go();
      expect(world.attempts()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "ends one that still waits for GitHub",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      writeFileSync(busyFile(world.hub), "");
      await world.approve();
      await world.begin();
      await expect.poll(() => world.runs().length, { timeout: SLOW }).toBe(1);
      expect(world.place()?.state).toBe("waiting");
      expect(await world.runner.stopRun(KEY)).toBe(true);
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "stopped" }]);
      expect(world.runs()).toMatchObject([{ conclusion: "cancelled" }]);
      rmSync(busyFile(world.hub));
      expect(await world.calls().catch(() => [])).toEqual([]);
    },
    SLOW,
  );

  it(
    "finds and ends a run GitHub never said it had started",
    async () => {
      world = await cloudWorld({ plan: ["hangs"] });
      const late = ghFails("gh: Bad Gateway (HTTP 502)");
      let down = true;
      const lost = async (args: string[]) => {
        const about = args.some((arg) => /cloud-run\.yml\/(runs|dispatches)/.test(arg));
        if (about && down && world.runs().length) throw late;
      };
      Object.assign(world.faults, { before: lost, after: lost });
      await world.approve();
      await world.begin();
      await expect.poll(() => world.runs().length, { timeout: SLOW }).toBe(1);
      const stopped = world.runner.stopRun(KEY);
      await expect.poll(() => readFileSync(world.kept()[0] ?? "", "utf8")).toContain('"stop":true');
      expect(await stopped).toBe(true); // it is saved, whatever GitHub does
      expect(world.place()).toMatchObject({ stopping: true });
      expect(world.attempts()).toMatchObject([{ ended_at: null }]);
      down = false;
      await world.runner.idle();
      expect(world.runs()).toMatchObject([{ conclusion: "cancelled" }]);
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 37.5 }]);
    },
    SLOW,
  );
});
