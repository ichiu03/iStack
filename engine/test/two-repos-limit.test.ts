// The one daily limit over two repos, and what a run it pauses leaves of either: the limit counts what both
// cost, both are paused at it, and what is saved and said of one never names the other.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { cantDoWorld, KEY, OUT_OF_MONEY } from "../../test-support/cant-do-world.ts";
import { faultyGit } from "../../test-support/faulty-git.ts";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { approvedWorld } from "../../test-support/one-owner-world.ts";
import { seededReview, seedInReview, seedRun } from "../../test-support/review-seed.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, REGISTRY } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { approve, waitingOn } from "../src/conductor/approval.ts";
import { claudesAtWork } from "../src/conductor/at-work.ts";
import { isReached } from "../src/conductor/check-limit.ts";
import { routeTickets, routingInput } from "../src/conductor/route.ts";
import { Starts } from "../src/conductor/starts.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";
import { apart } from "../src/private-names.ts";

const SECOND = "octo/second";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const wait = { timeout: 15_000, interval: 20 };
/** The guard of an engine on iStack's own repo, with GitHub saying that the other is private. */
const names = apart(
  async () => "private\n",
  async () => ({ own: FAKE_REPO, others: [{ repo: SECOND, on: true }] }),
);
const SECOND_NAMED = /octo\W{0,3}second/i;

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await close?.();
  close = undefined;
});

describe("the daily limit", () => {
  /** The other repo: the same person's, whose issues the pretend GitHub has. */
  const OTHER = "owner/second";
  let w: StartsWorld;
  /** #7 of iStack's own repo at work, the look at it to come. */
  async function own() {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    w = await startsWorld(issue(7, DOCS_TICKET));
    close = () => w.close();
    await w.start(7);
  }
  const outcome = (repo: string) =>
    w.inStore((store) => store.attempts(repo, 7).map((one) => one.outcome));
  const looked = (check: () => void | Promise<void>) =>
    vi.waitFor(() => {
      vi.advanceTimersByTime(MINUTE);
      return check();
    }, wait);

  it("pauses what is going in either repo once both have spent it, and both go on the next day", async () => {
    await own();
    // The second repo's own #7, on a GitHub that has the same issue, with its own watch in the one engine.
    const { runner } = w;
    const { gh } = runner.deps;
    runner.deps.gh = (args, ...rest) =>
      gh(
        args.map((arg) => (arg === OTHER ? FAKE_REPO : arg)),
        ...rest,
      );
    const input = await routingInput(REGISTRY, w.file("settings"), runner.agents);
    const store = openStore(w.file("conductor.db"));
    await syncTickets(store, runner.deps.gh, OTHER, w.clock.now);
    routeTickets(store, OTHER, input, w.clock.now);
    const ticket = store.routedTicket(OTHER, 7);
    const version = ticket && waitingOn(store, ticket, input).version;
    approve(store, { repo: OTHER, number: 7 }, version ?? "", input, w.clock.now, true);
    store.close();
    const places = { workDir: w.file("work"), runsDir: w.file("runs") };
    const second = new Starts({ runner, places, repo: OTHER });
    w.pass(MINUTE);
    await w.poll(second);
    expect([outcome(FAKE_REPO), outcome(OTHER)]).toEqual([["running"], ["running"]]);

    for (const { context } of w.runs) context.spent(100);
    await looked(() => {
      expect([outcome(FAKE_REPO), outcome(OTHER)]).toEqual([["paused"], ["paused"]]);
    });
    await runner.idle();
    // The pretend worker says $1 as it ends, whatever it was seen to spend.
    for (const repo of [FAKE_REPO, OTHER])
      w.inStore((s) => s.setAttemptUsd({ repo, number: 7, attempt: 1 }, 100));
    await w.poll();
    await w.poll(second);
    expect(w.runs).toHaveLength(2);
    for (const { reason } of w.inStore((s) => s.attempts(FAKE_REPO, 7)))
      expect(reason).toBe("the daily limit is reached: $200.00 of $200 is spent today");
    w.pass(DAY);
    await w.poll();
    await w.poll(second);
    expect([outcome(FAKE_REPO), outcome(OTHER)]).toEqual([
      ["paused", "running"],
      ["paused", "running"],
    ]);
  });

  const at = () => w.clock.now.toISOString();
  const theirs = () => ({ owner_pid: process.pid, owner_started: "now", started_at: at() });
  const plant = () => ({
    ...{ repo: OTHER, cheat: "hidden_error" as const, title: "A change", wrong: "It lies." },
    ...{ adapter: "claude", ...theirs() },
  });
  it.each<[string, (store: TicketStore) => void]>([
    [
      "a run",
      (store) => {
        const ticket = { repo: OTHER, number: 7, title: "Another's", at: w.clock.now };
        seedRun(store, ticket, w.file(""), { usd: 200 });
      },
    ],
    [
      "a check",
      (store) => {
        seedInReview(store, OTHER, w.file(""), 7, "Another's");
        store.startReview({ ...seededReview(OTHER, 7, "d".repeat(40)), ...theirs() }, 200);
      },
    ],
    ["a planted check", (store) => store.startPlant(plant(), 200)],
    ["an answer of Alfred's", (store) => store.startAlfredRun(`${OTHER}/1`, 200, at())],
  ])(
    "counts %s of the other repo's: at it this one's run is paused, and a check stops",
    async (_what, spend) => {
      await own();
      const deps = { ...w.runner.deps, now: () => w.clock.now };
      expect(await isReached(deps)).toBe(false);
      w.inStore(spend);
      expect(await isReached(deps)).toBe(true);
      await looked(() => expect(outcome(FAKE_REPO)).toEqual(["paused"]));
    },
  );
});

describe("what is saved and said of a run, beside another repo", { timeout: 60_000 }, () => {
  it("at the limit leaves out what names it, and says that of no name to its next agent", async () => {
    const w = await approvedWorld("hangs", "pr");
    close = () => w.close();
    Object.assign(w.runner.deps.isolation, { apart: names });
    w.pass(MINUTE);
    await w.starts.poll();
    await w.starts.idle();
    const first = () => w.attempts()[0] as Attempt;
    await expect.poll(async () => (await w.calls()).length, wait).toBe(1);
    const clone = first().worktree;
    await mkdir(join(clone, "docs", SECOND), { recursive: true });
    await writeFile(join(clone, "docs", SECOND, "a.md"), "its page\n");
    await writeFile(join(clone, "notes.md"), `As ${SECOND} has it.\n`);
    await writeFile(join(clone, "mine.md"), "my page\n");
    w.read((store) => store.startAlfredRun(`${SECOND}/1`, 200, w.clock.now.toISOString()));
    await expect.poll(() => first().outcome, wait).toBe("paused");
    await w.runner.idle();
    const { left = [] } = w.read((store) => store.savedBy(first())) ?? {};
    expect(left.map(({ path, why }) => `${path} ${why}`).toSorted()).toEqual([
      "notes.md named",
      "null named",
    ]);
    const paused = JSON.stringify(await w.shown());

    w.pass(DAY);
    await w.starts.poll();
    await w.starts.idle();
    await w.runner.idle();
    expect(w.attempts().map((one) => one.outcome)).toEqual(["paused", "pr"]);
    w.git("fetch", "-q", "origin", `refs/heads/${w.attempts()[1]?.branch}`);
    const pushed = w.git("ls-tree", "-r", "--name-only", "FETCH_HEAD");
    expect(pushed).toContain("mine.md");
    expect(pushed).not.toMatch(/notes|second/);
    const brief = (await w.calls())[1]?.brief ?? "";
    expect(brief).toContain("notes.md (it names another of your repos)");
    const said = [paused, JSON.stringify(w.attempts()), brief, await w.log(1), await w.log(2)];
    expect(said.join("\n")).not.toMatch(SECOND_NAMED);
  });

  it("leaves it out too when another engine, or a later look, saves it", async () => {
    const x = await cantDoWorld();
    close = () => x.close();
    Object.assign(x.runner.deps.isolation, { apart: names });
    const git = faultyGit(x.w.bin);
    git.fails("refs/istack/saved/7-1:"); // nothing can be saved, so the clone is kept
    await x.run(`echo mine > mine.md\necho 'As ${SECOND}.' > notes.md\n${OUT_OF_MONEY}`);
    const saved = () => x.read((store) => store.savedBy({ ...KEY, attempt: 1 }));
    expect(saved()).toMatchObject({ saved: null, kept: true });
    git.works();
    await x.runner.recover();
    expect(x.saved()).toContain("mine.md");
    expect(x.saved()).not.toContain("notes.md");
    expect(saved()?.left).toEqual([{ path: "notes.md", why: "named" }]);
    const log = await readFile(x.attempts()[0]?.log ?? "", "utf8");
    expect(log).not.toMatch(SECOND_NAMED);
  });
});

it.each([
  ["at the daily limit", "paused"],
  ["for its silence", "quiet"],
])(
  "a claude stopped %s is at work until it ends, and what it left running is ended",
  {
    timeout: 60_000,
  },
  async (_why, outcome) => {
    const w = await approvedWorld("hangs");
    const engine = w.newEngine(outcome === "quiet" ? 50 : MINUTE);
    close = async () => {
      await engine.runner.stopAll();
      await engine.runner.idle();
      await engine.starts.stop();
      await w.close();
    };
    const { stop } = engine.runner;
    const listed: boolean[] = [];
    const pid = () => w.attempts()[0]?.pid ?? 0;
    engine.runner.stop = async (...args) => {
      listed.push(claudesAtWork().includes(pid()) && isAlive(pid()));
      return stop.apply(engine.runner, args);
    };
    w.pass(MINUTE);
    await engine.starts.poll();
    await engine.starts.idle();
    // One that left its claude's tree and dropped its environment: only what it holds tells whose it is.
    const cwd = w.attempts()[0]?.worktree ?? "";
    const left = spawn("sleep", ["600"], { cwd, env: {}, detached: true, stdio: "ignore" });
    if (outcome === "paused")
      w.read((store) => store.startAlfredRun("other", 200, w.clock.now.toISOString()));
    try {
      await expect.poll(() => w.attempts()[0]?.outcome, wait).toBe(outcome);
      await engine.runner.idle();
      expect(listed).toEqual([true]);
      expect([claudesAtWork().includes(pid()), isAlive(pid())]).toEqual([false, false]);
      await expect.poll(() => isAlive(left.pid as number), wait).toBe(false);
    } finally {
      left.kill("SIGKILL");
    }
  },
);
