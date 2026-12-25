// What the engine asks GitHub for a cloud run, and what it makes of the answers: never a second agent on a
// ticket, whatever GitHub loses, lists late or refuses; and what isn't ready there runs on the Mac.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { deafFile, logFile, offFile, unlistedFile } from "../../test-support/cloud-github.ts";
import { type CloudWorld, cloudWorld, ghFails, isAsk } from "../../test-support/cloud-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { lastTry } from "../src/conductor/last-try.ts";

const SLOW = 60_000;
/** An agent that hands in a page. */
const WORKS = `echo page > page.md; commit 'Page'; echo T > "$box/pr-title.txt"; echo B > "$box/pr-body.md"
echo '{"type":"result","subtype":"success","is_error":false}'`;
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
/** Two runs of one request with an agent at work in each; the older ends once it is let go. */
async function twoAtWork() {
  const wait = "while [ ! -e GO ]; do sleep 0.1; done";
  const script = `case "$HOME" in */m-1002/*) ${wait.replace("GO", "NEVER")};; esac\n${wait}\n${WORKS}`;
  world = await cloudWorld({ script });
  const go = world.file("go");
  const agent = readFileSync(world.hub.agent, "utf8").replace("GO", `'${go}'`);
  writeFileSync(world.hub.agent, agent, { mode: 0o755 });
  loseFirst();
  await world.approve();
  await world.begin();
  // By then the newer has looked for an older one of its request, and was told of none.
  await expect.poll(() => logOf(1002), { timeout: SLOW }).toContain("The agent is running.");
  return {
    newer: () => world.runs().find(({ id }) => id === 1002),
    letGo: () => writeFileSync(go, ""),
  };
}
/** What anyone can read of a run on GitHub. */
function logOf(id: number): string {
  const file = logFile(world.hub, id);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
/** An engine that waits this long before it asks again. */
const patient = (againMs: number) => world.timed({ againMs });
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
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 37.5 }]);
    },
    SLOW,
  );

  it(
    "leaves one agent when it is asked for again after all: the newer run ends at once, and counts",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      loseFirst();
      const itself = "An older run has the same request, so this one ends.";
      world.faults.before = async (args) => {
        if (isAsk(args) && world.runs().length) list();
        // The engine's stop doesn't get through before the job has looked for itself.
        const stops = args.some((arg) => arg.endsWith("/1002/cancel"));
        if (stops && !logOf(1002).includes(itself)) throw ghFails("gh: Bad Gateway (HTTP 502)");
      };
      await world.approve();
      await world.go();
      expect(asks()).toBe(2);
      expect(logOf(1002)).toContain(itself);
      expect(world.runs()).toHaveLength(2);
      expect(await world.calls()).toHaveLength(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 75 }]);
      expect(await world.log(1)).toContain("GitHub started 2 runs for it");
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "has the engine stop the newer of two that both work",
    async () => {
      const { newer, letGo } = await twoAtWork();
      list();
      await expect.poll(() => newer()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.attempts()).toMatchObject([{ ended_at: null }]);
      letGo();
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 75 }]);
    },
    SLOW,
  );

  it(
    "has the newer one stopped later when GitHub doesn't show it, and takes the older's work in meanwhile",
    async () => {
      const { newer, letGo } = await twoAtWork();
      let shown = false;
      world.faults.before = async (args) => {
        const about = args.some((arg) => /runs\/1002(\/cancel)?$/.test(arg));
        if (about && !shown) throw ghFails("gh: Not Found (HTTP 404)");
      };
      list();
      letGo();
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 75 }]);
      expect(newer()?.status).toBe("in_progress");
      expect(world.kept()).toHaveLength(1);
      shown = true;
      await world.recover();
      await expect.poll(() => newer()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "has the older one stopped and counted, though GitHub lists it only after the newer has done the work",
    async () => {
      // Which of the two starts first is GitHub's to say; the older is the one that never ends.
      const script = `case "$HOME" in */m-1001/*) while :; do sleep 0.1; done;; esac\n${WORKS}`;
      world = await cloudWorld({ script });
      loseFirst();
      await world.approve();
      await world.begin();
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 37.5 }]);
      const [kept = ""] = world.kept();
      expect(JSON.parse(readFileSync(kept, "utf8")).privateKey).toBe("");
      await world.recover();
      expect(world.kept()).toEqual([kept]);
      list();
      await world.recover();
      const older = () => world.runs().find(({ id }) => id === 1001);
      await expect.poll(() => older()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.kept()).toEqual([]);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 75 }]);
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
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 37.5 }]);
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
      expect(words()).toMatchObject({ cloud: { state: "finished" }, usd: 37.5 });
    },
    SLOW,
  );

  it(
    "goes on looking until it has found as many as GitHub was asked for",
    async () => {
      world = await cloudWorld({ plan: ["hangs", "hangs"] });
      const [deaf, unlisted] = [deafFile(world.hub), unlistedFile(world.hub)];
      writeFileSync(deaf, "");
      writeFileSync(unlisted, "1001\n1002");
      world.faults.before = async (args) => {
        if (isAsk(args) && world.runs().length === 2) throw ghFails("gh: Forbidden (HTTP 403)");
      };
      await world.approve();
      await world.begin();
      const working = () => world.runs().map(({ status }) => status);
      const both = ["in_progress", "in_progress"];
      await expect.poll(working, { timeout: SLOW }).toEqual(both);
      expect(await world.runner.stopRun(KEY)).toBe(true);
      await world.runner.idle();
      rmSync(deaf);
      const ended = (id: number) => () => world.runs().find((run) => run.id === id)?.conclusion;
      for (const [id, still, usd] of [
        [1002, "1001", 37.5],
        [1001, "", 75],
      ] as const) {
        writeFileSync(unlisted, still);
        await world.recover();
        await expect.poll(ended(id), { timeout: SLOW }).toBe("cancelled");
        expect(words()).toMatchObject({ cloud: { state: still ? "unlisted" : "finished" }, usd });
        expect(world.kept()).toHaveLength(still ? 1 : 0);
      }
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
    },
    SLOW,
  );
});

describe("a run GitHub named and doesn't show", () => {
  const isAbout = (args: string[]) => args.some((arg) => /runs\/1001(\/cancel)?$/.test(arg));
  const isCancel = (args: string[]) => args.some((arg) => arg.endsWith("/cancel"));
  const gone = () => ghFails("gh: Not Found (HTTP 404)");
  const newest = () => world.runs()[0];
  /** GitHub shows nothing of it, for as long as `hidden` says of a call. */
  const hide = (hidden: (args: string[]) => boolean) => {
    world.faults.before = async (args) => {
      if (isAbout(args) && hidden(args)) throw gone();
    };
  };

  it(
    "goes on, and its work is taken in once GitHub shows it again",
    async () => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      let looked = 0;
      hide(() => ++looked <= 12);
      await world.approve();
      await world.go(2);
      expect(looked).toBeGreaterThan(12);
      expect(world.attempts()).toMatchObject([{ outcome: "pr", usd: 37.5 }]);
      expect(world.runs()).toHaveLength(1);
      expect(await world.calls()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "is sent the user's stop all the same",
    async () => {
      world = await cloudWorld({ plan: ["hangs"] });
      hide((args) => !isCancel(args));
      await world.approve();
      await world.begin();
      await expect.poll(() => newest()?.status, { timeout: SLOW }).toBe("in_progress");
      expect(await world.runner.stopRun(KEY)).toBe(true);
      await expect.poll(() => newest()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      await world.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "stopped", usd: 37.5 }]);
    },
    SLOW,
  );

  it(
    "is stopped once GitHub shows it again, also after it was given up on",
    async () => {
      world = await cloudWorld({ plan: ["hangs"] });
      let shown = false;
      hide(() => !shown);
      await world.approve();
      const engine = world.timed({ goneMs: 1000 });
      await world.begin(engine);
      await expect.poll(() => newest()?.status, { timeout: SLOW }).toBe("in_progress");
      await engine.runner.idle();
      expect(world.attempts()).toMatchObject([{ outcome: "outside", usd: 37.5 }]);
      expect(world.place()).toMatchObject({ state: "unlisted" });
      await world.recover(); // GitHub still doesn't show it
      expect(world.kept()).toHaveLength(1);
      expect(newest()?.status).toBe("in_progress");
      shown = true;
      await world.recover(world.engine()); // another engine, after a restart
      await expect.poll(() => newest()?.conclusion, { timeout: SLOW }).toBe("cancelled");
      expect(world.kept()).toEqual([]);
      expect(world.place()).toMatchObject({ state: "finished" });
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

  it.each(cases)(
    "has a high-risk ticket planned on the Mac, and built only after the okay: %s",
    async (_name, _why, make) => {
      world = await cloudWorld({ plan: ["plans", "pr"] });
      make();
      const high = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
      world.github.issue = issue(KEY.number, high);
      await world.sync();
      await world.approve();
      await world.go(3);
      expect(world.attempts()).toMatchObject([{ attempt: 1, outcome: "planned" }]);
      const [ticket] = (await world.board()).tickets;
      expect(ticket).toMatchObject({ state: "awaiting_approval", plan: { step: "waits" } });
      expect(world.place()).toBeUndefined();
    },
    SLOW,
  );
});
