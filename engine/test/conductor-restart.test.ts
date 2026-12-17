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

async function startEngine(): Promise<ChildProcess> {
  const engine = spawn(process.execPath, [MAIN], {
    env,
    stdio: "ignore",
  });
  engines.push(engine);
  await expect
    .poll(async () => (await engineHealth(port))?.pid, { timeout: 10_000 })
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

/** The next engine records the run as orphaned and routes a retry; nothing is left running. */
async function expectRecovered(pids: number[]) {
  await startEngine();
  await expect.poll(() => stored().attempts[0]?.outcome, { timeout: 10_000 }).toBe("orphaned");
  expect(pids.filter(isAlive)).toEqual([]);
  const ticket = stored();
  expect(ticket).toMatchObject({ state: "awaiting_approval", route: { effort: "high" } });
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

  it("after a clean stop: the engine stops its workers, and the next one records them", async () => {
    const first = await startRun();
    engines[0]?.kill("SIGTERM");
    await expect.poll(() => engineHealth(port)).toBeNull();
    await expect.poll(() => first.filter(isAlive)).toEqual([]);
    await expectRecovered(first);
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
