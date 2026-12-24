// What the engine asks GitHub for a cloud run, and what it makes of the answers: never a second agent on a
// ticket, whatever GitHub loses, lists late or refuses; and what isn't ready there runs on the Mac.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { logFile, offFile, unlistedFile } from "../../test-support/cloud-github.ts";
import {
  CLOUD_TIMING,
  type CloudWorld,
  cloudWorld,
  ghFails,
  isAsk,
} from "../../test-support/cloud-world.ts";
import { lastTry } from "../src/conductor/last-try.ts";

const SLOW = 60_000;
const DAY = 24 * 60 * 60_000;
let world: CloudWorld;
afterEach(() => world.close());

const isLook = (args: string[]) => args.some((arg) => arg.includes("cloud-run.yml/runs"));
const asks = () => world.ghCalls.filter(isAsk).length;
const looks = () => world.ghCalls.filter(isLook).length;
/** GitHub takes the first ask, loses its answer, and doesn't list the run until `list` is called. */
function loseFirst(): void {
  writeFileSync(unlistedFile(world.hub), "1001");
  world.faults.after = async (args) => {
    if (!isAsk(args)) return;
    world.faults.after = async () => {};
    throw ghFails("gh: Bad Gateway (HTTP 502)");
  };
}
const list = () => rmSync(unlistedFile(world.hub));
/** An engine that waits this long before it asks again. */
const patient = (againMs: number) => {
  const { timing } = world.runner.deps;
  return world.engine({
    timing: { ...(timing as NonNullable<typeof timing>), cloud: { ...CLOUD_TIMING, againMs } },
  });
};
/** What is kept of the run says that GitHub was asked a day ago. */
function aDayLater(): string {
  const [kept = ""] = world.kept();
  const run = JSON.parse(readFileSync(kept, "utf8"));
  run.asked.at = new Date(Date.now() - DAY - 1000).toISOString();
  writeFileSync(kept, JSON.stringify(run));
  return kept;
}
/** A run GitHub works on and doesn't list, stopped by the user. */
async function stoppedUnlisted(): Promise<void> {
  world = await cloudWorld({ plan: ["hangs"] });
  loseFirst();
  await world.approve();
  const engine = patient(DAY);
  await world.begin(engine);
  await expect.poll(() => world.runs()[0]?.status, { timeout: SLOW }).toBe("in_progress");
  expect(await engine.runner.stopRun(KEY)).toBe(true);
  await engine.runner.idle();
}
/** What the user reads of the ticket's last run. */
const words = () =>
  world.read((store) => {
    const ticket = store.routedTicket(KEY.repo, KEY.number);
    return ticket ? lastTry(store, ticket).last_try : undefined;
  });

describe("a start GitHub may have taken", () => {
  it(
    "isn't asked for again while GitHub lists none, until it has for a good while",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      loseFirst();
      await world.approve();
      const engine = patient(DAY);
      await world.begin(engine);
      await expect.poll(looks, { timeout: SLOW }).toBeGreaterThan(20);
      expect(asks()).toBe(1);
      const kept = JSON.parse(readFileSync(world.kept()[0] ?? "", "utf8"));
      expect(kept.asked).toMatchObject({ times: 1 });
      expect(Date.now() - Date.parse(kept.asked.at)).toBeLessThan(SLOW);
      list();
      await engine.runner.idle();
      expect(asks()).toBe(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 15 }]);
    },
    SLOW,
  );

  it(
    "leaves one agent when it is asked for again after all: the newer run ends at once, and counts",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      loseFirst();
      const newer = () => {
        const file = logFile(world.hub, 1002);
        return existsSync(file) ? readFileSync(file, "utf8") : "";
      };
      const itself = "An older run has the same request, so this one ends.";
      world.faults.before = async (args) => {
        if (isAsk(args) && world.runs().length) list();
        // The engine's stop doesn't get through before the job has looked for itself.
        const stops = args.some((arg) => arg.endsWith("/1002/cancel"));
        if (stops && !newer().includes(itself)) throw ghFails("gh: Bad Gateway (HTTP 502)");
      };
      await world.approve();
      await world.go();
      expect(asks()).toBe(2);
      expect(newer()).toContain(itself);
      expect(world.runs()).toHaveLength(2);
      expect(await world.calls()).toHaveLength(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 30 }]);
      expect(await world.log(1)).toContain("GitHub started 2 runs for it");
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "has the engine stop the newer of two that both work",
    async () => {
      const script = `while [ ! -e GO ]; do sleep 0.1; done
echo page > page.md; commit 'Page'; echo T > "$box/pr-title.txt"; echo B > "$box/pr-body.md"
echo '{"type":"result","subtype":"success","is_error":false}'`;
      world = await cloudWorld({ script });
      const go = world.file("go");
      const agent = readFileSync(world.hub.agent, "utf8").replace("GO", `'${go}'`);
      writeFileSync(world.hub.agent, agent, { mode: 0o755 });
      loseFirst();
      await world.approve();
      await world.begin();
      const newer = () => world.runs().find(({ id }) => id === 1002);
      await expect.poll(() => newer()?.status, { timeout: SLOW }).toBe("in_progress");
      list();
      await expect.poll(() => newer()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.attempts()).toMatchObject([{ ended_at: null }]);
      writeFileSync(go, "");
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 30 }]);
    },
    SLOW,
  );

  it(
    "has the older one stopped and counted, though GitHub lists it only after the newer has done the work",
    async () => {
      world = await cloudWorld({ plan: ["hangs", "pr"] });
      loseFirst();
      await world.approve();
      await world.begin();
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 15 }]);
      const [kept = ""] = world.kept();
      expect(JSON.parse(readFileSync(kept, "utf8")).privateKey).toBe("");
      await world.recover();
      expect(world.kept()).toEqual([kept]);
      list();
      await world.recover();
      const older = () => world.runs().find(({ id }) => id === 1001);
      await expect.poll(() => older()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.kept()).toEqual([]);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 30 }]);
    },
    SLOW,
  );

  it(
    "goes to the Mac once it is too late for GitHub to start any, a day after the last ask",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      await world.approve();
      expect(world.engineThat("killed", "before", "/dispatches")).toBe("SIGKILL");
      world.faults.before = async (args) => {
        if (isAsk(args)) throw ghFails("gh: Resource not accessible (HTTP 403)");
      };
      aDayLater();
      await world.recover();
      await world.go(3);
      const last = world.attempts().at(-1);
      expect(last).toMatchObject({ outcome: "pr" });
      expect(
        world.read((s) => s.cloudRun({ ...KEY, attempt: last?.attempt ?? 0 })),
      ).toBeUndefined();
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "doesn't go to the Mac when GitHub refuses to be asked again",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      loseFirst();
      let refused = 0;
      world.faults.before = async (args) => {
        if (!isAsk(args) || !world.runs().length) return;
        refused += 1;
        list();
        throw ghFails("gh: Resource not accessible (HTTP 403)");
      };
      await world.approve();
      await world.go(2);
      expect(refused).toBe(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.place()).toMatchObject({ state: "finished" });
      expect(await world.calls()).toHaveLength(1);
    },
    SLOW,
  );
});

describe("the user's stop of a run GitHub hasn't listed", () => {
  it(
    "says that it may still run there, and stops it once GitHub lists it",
    async () => {
      await stoppedUnlisted();
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 15 }]);
      expect(words()).toMatchObject({ cloud: { state: "unlisted" } });
      expect(words()?.why).toContain("You stopped it. GitHub may still be running it");
      await world.recover(); // GitHub still lists none
      const [kept = "", ...more] = world.kept();
      expect(more).toEqual([]);
      expect(statSync(kept).mode & 0o777).toBe(0o600);
      list();
      await world.recover(world.engine()); // another engine, after a restart
      await expect.poll(() => world.runs()[0]?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.kept()).toEqual([]);
      expect(words()?.why).not.toContain("may still");
      expect(words()).toMatchObject({ cloud: { state: "finished" }, usd: 15 });
    },
    SLOW,
  );

  it(
    "gives up on one that GitHub hasn't listed a day later",
    async () => {
      await stoppedUnlisted();
      const kept = aDayLater();
      await world.recover();
      expect(existsSync(kept)).toBe(false);
      list(); // so the test's end finds it
      writeFileSync(`${world.hub.dir}/run-1001.cancel`, "");
    },
    SLOW,
  );
});

describe("what isn't ready on GitHub", () => {
  const isParcel = (args: string[]) => args.some((arg) => arg.endsWith("git/blobs"));
  const cases: [string, string, () => void][] = [
    [
      "the real job, still switched off as it is in this repo",
      "the job for it isn't switched on in the repository yet",
      () => writeFileSync(offFile(world.hub), ""),
    ],
    [
      "the job's key",
      "the key for GitHub's machines isn't set up yet (pnpm cloud-key)",
      () => writeFileSync(world.file("settings"), "cloud=on\n"),
    ],
    [
      "a key that isn't one",
      "the key for GitHub's machines isn't set up yet (pnpm cloud-key)",
      () => writeFileSync(world.file("settings"), "cloud=on\ncloud_key=abc\n"),
    ],
    [
      "a login that may not leave the parcel there",
      "GitHub said no: this login may not do it",
      () => {
        world.faults.before = async (args) => {
          if (isParcel(args)) throw ghFails("gh: Resource not accessible (HTTP 403)");
        };
      },
    ],
  ];
  it.each(cases)(
    "has the ticket run on the Mac, asked for once: %s",
    async (_name, why, make) => {
      world = await cloudWorld({ plan: ["pr"] });
      make();
      await world.approve();
      await world.go(3);
      expect(asks()).toBe(0);
      expect(world.ghCalls.filter(isParcel).length).toBeLessThan(2);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect(world.place()).toBeUndefined();
      expect(world.read((store) => store.cloudRefusal(KEY.repo, KEY.number))).toBe(why);
    },
    SLOW,
  );
});
