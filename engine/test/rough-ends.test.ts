// What is left of a rough version once it is over, however that came: no program of his, none of his
// folders, no run still open in the store, and no file of one the user stopped.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import type { Turn } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { newFolder } from "../src/alfred/leftovers.ts";
import { descendants } from "../src/conductor/claude-adapter.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { processStart } from "../src/conductor/run.ts";
import { ROUGH_LIMITS } from "../src/rough/rough.ts";
import type { Rough } from "../src/rough/rows.ts";

/** What happens once his files are written where they stay. */
const during = vi.hoisted(() => ({ kept: () => {} }));
vi.mock("../src/rough/kept.ts", async (real) => {
  const kept = await real<typeof import("../src/rough/kept.ts")>();
  const keepFiles: typeof kept.keepFiles = async (...what) => {
    await kept.keepFiles(...what);
    during.kept();
  };
  return { ...kept, keepFiles };
});

let x: RoughWorld;
/** Programs a test started, ended after it whatever it came to. */
let pids: number[] = [];
afterEach(async () => {
  during.kept = () => {};
  vi.restoreAllMocks();
  await x.close();
  for (const pid of [...pids, ...(await x.claude.pids())]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {} // it is over, as it should be
  }
  pids = [];
});

/** Ends the time the one being made has. */
let timeOut = () => {};

/** How many of his runs are still open in the store. */
const open = () => {
  const db = new DatabaseSync(x.file("conductor.db"), { readOnly: true });
  const row = db.prepare("SELECT count(*) AS n FROM alfred_runs WHERE ended_at IS NULL").get();
  db.close();
  return row?.n;
};
const HANG: Turn = { hang: true, away: "bare" };

it.each<[string, Turn, number, (id: string) => unknown]>([
  ["it runs out of time", HANG, 4, () => timeOut()],
  ["the user stops it", HANG, 4, (id) => x.rough.say("stop", { id })],
  ["iStack closes", HANG, 4, () => x.rough.stop()],
  ["it is done", { away: "marked" }, 1, () => {}],
])("leaves none of its programs running when %s", async (_, turn, programs, end) => {
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (ms !== ROUGH_LIMITS.ms) return real(ms);
    const time = new AbortController();
    timeOut = () => time.abort(new DOMException("out of time", "TimeoutError"));
    return time.signal;
  });
  x = await roughWorld([turn]);
  const id = await x.ask();
  await x.rough.poll();
  await vi.waitFor(async () => expect(await x.claude.pids()).toHaveLength(programs), 10_000);
  await end(id);
  await x.rough.idle();
  expect((await x.claude.pids()).filter(isAlive)).toEqual([]);
  const { args, cwd } = (await x.claude.calls())[0] ?? { args: [], cwd: "" };
  const session = args[args.indexOf("--session-id") + 1] ?? "";
  expect([existsSync(cwd), existsSync(claudeTemp(session)), open()]).toEqual([false, false, 0]);
});

/** One that an engine was at when it died: claude goes on, and so do its commands. */
async function crashed(): Promise<{ id: string; work: string; dir: string }> {
  const id = x.rough.askFor({ kind: "measure", title: "It", ask: "How long?" }) as string;
  const [dir, work] = [await newFolder(), randomUUID()];
  await mkdir(join(dir, "desk"), { recursive: true });
  await mkdir(claudeTemp(work));
  const away = '{ detached: true, stdio: "ignore", cwd: "/", env: {} }';
  const code = `require("child_process").spawn("/bin/sleep", ["1000"], ${away}); setInterval(() => {}, 1000)`;
  const own = { detached: true, stdio: "ignore" } as const;
  const claude = spawn(process.execPath, ["-e", code], own).pid as number;
  // One whose parent is gone already: node, as macOS doesn't show the environment of Apple's own programs.
  const env = { ...process.env, CLAUDE_CODE_TMPDIR: claudeTemp(work) };
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { ...own, env })
    .pid as number;
  pids = [claude, orphan];
  const below = await vi.waitFor(async () => {
    const found = await descendants(claude);
    expect(found).toHaveLength(1);
    return found;
  }, 10_000);
  pids.push(...below);
  const pid_started = await processStart(claude);
  const by = { owner_pid: 999_999, owner_started: "then", pid: claude, pid_started, work, dir };
  x.store((s) => {
    s.startAlfredRun(`${id}/1`, 0, "2026-12-24T00:00:00.000Z");
    s.putRough({ ...(s.rough(id) as Rough), state: "building", tries: 1, ...by }, "now");
  });
  expect(open()).toBe(1);
  return { id, work, dir };
}

it.each<[string, string, (id: string) => unknown]>([
  ["is made again", "done", () => {}],
  ["is over when the user stops it on a call", "stopped", (id) => x.say("--stop", id)],
  ["is over when the user stops it in the window", "stopped", (id) => x.rough.say("stop", { id })],
])("one an engine died at leaves nothing, and %s", async (_, state, says) => {
  x = await roughWorld();
  const { id, work, dir } = await crashed();
  await says(id);
  await x.look();
  expect(pids.filter(isAlive)).toEqual([]);
  expect([existsSync(dir), existsSync(claudeTemp(work)), open()]).toEqual([false, false, 0]);
  expect(x.row(id)).toMatchObject({ state, work: null, pid: null, dir: null });
});

it("stops one that another engine is making, which ends it", async () => {
  x = await roughWorld([{ hang: true }], {});
  const mine = { pid: process.pid, started: (await processStart(process.pid)) ?? "" };
  const maker = x.engine({ owner: async () => mine });
  const other = x.engine({ owner: async () => ({ pid: 999_999, started: "then" }) });
  const id = await x.ask();
  await maker.poll();
  await vi.waitFor(async () => expect(await x.claude.pids()).toHaveLength(2), 10_000);
  other.say("stop", { id });
  await other.poll();
  expect((await x.claude.pids()).filter(isAlive)).toHaveLength(2);
  await maker.poll();
  await maker.idle();
  expect((await x.claude.pids()).filter(isAlive)).toEqual([]);
  expect(x.row(id)).toMatchObject({ state: "stopped", work: null });
});

it("keeps no file of one the user stops as they are being kept", async () => {
  x = await roughWorld();
  const id = await x.ask();
  let there: string[] | null = null;
  during.kept = () => {
    there = existsSync(x.file(`rough/${id}/open.html`)) ? ["open.html"] : null;
    x.rough.say("stop", { id });
  };
  await writeFile(x.file("go"), "");
  await x.look();
  expect(there).toEqual(["open.html"]);
  expect(x.row(id)?.state).toBe("stopped");
  expect(await x.kept(id)).toBeNull();
});
