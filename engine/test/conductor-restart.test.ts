// An engine that stops mid-run leaves no worker running and no ticket stuck in `running`. Real
// engines (engine/src/main.ts) in child processes, with the fake gh and claude on their PATH.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issue, writeWorld } from "../../test-support/github-fake.ts";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGhBin,
  REGISTRY,
  type RunWorld,
  runWorld,
} from "../../test-support/worker-fake.ts";
import { type ApprovalQueue, ROUTES } from "../src/api.ts";
import { openStore } from "../src/conductor/store.ts";
import { readRepo } from "../src/registry.ts";

const MAIN = join(import.meta.dirname, "..", "src", "main.ts");

let w: RunWorld;
let repo: string;
let port: number;
let env: NodeJS.ProcessEnv;
const engines: ChildProcess[] = [];

beforeEach(async () => {
  w = await runWorld();
  repo = await readRepo(REGISTRY);
  port = await freePort();
  const worldFile = join(w.dir, "world.json");
  await writeWorld(worldFile, issue(7, DOCS_TICKET));
  await fakeRunGhBin(w.bin, worldFile, w.prsFile, repo);
  await w.plan({ 7: ["slow"] });
  env = engineEnv(w, port);
});

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.kill("SIGKILL");
  for (const pid of await w.pids()) {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What each engine printed, by pid. */
const printed = new Map<number, string>();

async function startEngine(on = port): Promise<ChildProcess> {
  const engine = spawn(process.execPath, [MAIN], {
    env: { ...env, ISTACK_ENGINE_PORT: String(on) },
    stdio: ["ignore", "pipe", "ignore"],
  });
  engines.push(engine);
  printed.set(engine.pid as number, "");
  engine.stdout?.on("data", (chunk) => {
    const pid = engine.pid as number;
    printed.set(pid, `${printed.get(pid)}${chunk}`);
  });
  await expect
    .poll(async () => (await engineHealth(on))?.pid, { timeout: 10_000 })
    .toBe(engine.pid);
  return engine;
}

const url = (path: string) => `http://127.0.0.1:${port}${path}`;
const post = (path: string, body: object = {}) =>
  fetch(url(path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Approves #7 and starts its run, which hangs; answers the worker's pids once it is running. */
async function startRun(): Promise<number[]> {
  await startEngine();
  await post(ROUTES.conductorSync);
  await post(ROUTES.conductorRoute);
  const queue = (await (await fetch(url(ROUTES.conductorQueue))).json()) as ApprovalQueue;
  await post(ROUTES.conductorApprove, {
    repo,
    number: 7,
    version: queue.awaiting_approval[0]?.version,
  });
  expect((await post(ROUTES.conductorDispatch, { repo, number: 7 })).status).toBe(200);
  await expect.poll(async () => (await w.pids()).length, { timeout: 10_000 }).toBe(2);
  return w.pids();
}

function stored() {
  const store = openStore(env.ISTACK_DB as string);
  try {
    return { ...store.routedTicket(repo, 7), attempts: store.attempts(repo, 7) };
  } finally {
    store.close();
  }
}

/**
 * The next engine records the run as orphaned and routes a retry, at the route's own effort (an
 * orphaned run isn't a failure); nothing is left running.
 */
async function expectRecovered(pids: number[]) {
  await startEngine();
  // The attempt's end is recorded first, then the ticket moves on.
  await expect.poll(() => stored().state, { timeout: 10_000 }).toBe("awaiting_approval");
  expect(pids.filter(isAlive)).toEqual([]);
  const ticket = stored();
  expect(ticket).toMatchObject({ attempts: [{ outcome: "orphaned" }], route: { effort: "low" } });
  expect(ticket.route?.reason).toMatch(
    /^retry after attempt 1 orphaned: the engine stopped or restarted mid-run/,
  );
}

describe("an engine restart mid-run", () => {
  it("after a crash: the next engine kills the surviving worker and its children", async () => {
    const first = await startRun();
    engines[0]?.kill("SIGKILL"); // no chance to clean up
    await expect.poll(() => engineHealth(port)).toBeNull();
    expect(first.filter(isAlive)).toEqual(first); // the worker outlived its engine
    expect(stored()).toMatchObject({ state: "running", attempts: [{ outcome: "running" }] });
    await expectRecovered(first);
  }, 30_000);

  it("after a clean stop: the engine stops its workers and records them before it exits", async () => {
    const first = await startRun();
    const engine = engines[0] as ChildProcess;
    const exited = new Promise((done) => engine.once("exit", done));
    engine.kill("SIGTERM");
    await exited;
    // No other engine has run: the stopped engine recorded its run itself.
    expect(first.filter(isAlive)).toEqual([]);
    const ticket = stored();
    expect(ticket).toMatchObject({
      state: "awaiting_approval",
      route: { effort: "low" },
      attempts: [{ outcome: "orphaned", reason: "the engine stopped" }],
    });
    await startEngine(); // finds no open run
    expect(stored()).toEqual(ticket);
  }, 30_000);
});

describe("a second engine on the same store", () => {
  it("leaves the runs of an engine that is still running alone", async () => {
    const first = await startRun();
    const second = await startEngine(await freePort());
    const said = () => printed.get(second.pid as number);
    await expect.poll(said, { timeout: 10_000 }).toContain("open runs: took over 0 of 1;");
    expect(first.filter(isAlive)).toEqual(first);
    expect(stored()).toMatchObject({ state: "running", attempts: [{ outcome: "running" }] });
  }, 30_000);
});

describe("an engine start", () => {
  it("still starts when the ticket store can't be opened, as before runs existed", async () => {
    const newer = new DatabaseSync(env.ISTACK_DB as string);
    newer.exec("PRAGMA user_version = 99"); // a store from newer code: openStore refuses it
    newer.close();
    await startEngine();
  }, 30_000);
});
