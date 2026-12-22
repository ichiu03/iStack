// Everything that stops Alfred leaves no process running: cancel, his limits, the engine's stop, and
// the next engine after one that was killed.
import { type ChildProcess, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  fakes,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { isAlive } from "../../test-support/alive.ts";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import { engineEnv, REGISTRY, type RunWorld } from "../../test-support/worker-fake.ts";
import { type AlfredState, ROUTES } from "../src/api.ts";
import { readRepo } from "../src/registry.ts";

const MAIN = join(import.meta.dirname, "../src/main.ts");
const SLOW = { timeout: 20_000 };

/** The pids noted by what the fakes started, once there are `least`. */
async function running(w: RunWorld, least: number): Promise<number[]> {
  await expect.poll(async () => (await w.pids()).length, SLOW).toBeGreaterThanOrEqual(least);
  const pids = await w.pids();
  expect(pids.map(isAlive)).toEqual(pids.map(() => true));
  return pids;
}
const allGone = (pids: number[]) => expect.poll(() => pids.filter(isAlive), SLOW).toEqual([]);

describe("in one engine", () => {
  let a: AlfredWorld;
  afterEach(async () => {
    vi.restoreAllMocks();
    await a.close();
    for (const pid of await a.w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  const begin = async () => (await a.call(ROUTES.alfredSend, { text: "a thing" })).body;
  const cancel = (request: string | null) => a.call(ROUTES.alfredCancel, { request });

  it("cancel stops him while he thinks, and another request can start", async () => {
    a = await alfredWorld([{ hang: true }, { answer: drafts("One") }]);
    const { request, phase } = await begin();
    expect(phase).toBe("thinking");
    const pids = await running(a.w, 2);
    expect(await cancel(request)).toMatchObject({ status: 200, body: { phase: "cancelled" } });
    await a.alfred.idle();
    await allGone(pids);
    // What he cost can't be known, so his whole budget counts.
    expect(await a.state()).toMatchObject({ phase: "cancelled", usd: 3, error: null });
    expect(await a.say("another thing")).toMatchObject({ phase: "drafted" });
    expect((await cancel(request)).status).toBe(409);
  });

  it("cancel stops gh while he is being set up", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], { hang: "api" });
    const { request } = await begin();
    const pids = await running(a.w, 1);
    await cancel(request);
    await a.alfred.idle();
    await allGone(pids);
    expect(await a.claudeCalls()).toEqual([]);
    expect(await a.state()).toMatchObject({ phase: "cancelled", usd: 0 });
  });

  it("cancel stops git, and what git started, while the repo is copied", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    const hang = `#!/bin/sh\nsleep 1000 &\necho "$$ $!" >> '${a.file("pids.txt")}'\nwait\n`;
    await writeFile(join(a.w.bin, "git"), hang, { mode: 0o755 });
    const { request } = await begin();
    const pids = await running(a.w, 2);
    await cancel(request);
    await a.alfred.idle();
    await allGone(pids);
    expect(await a.claudeCalls()).toEqual([]);
  });

  it("stops at 10 minutes", async () => {
    a = await alfredWorld([{ hang: true }]);
    // The clock's part, played by the test once he is running.
    const time = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(time.signal);
    await begin();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(600_000);
    const pids = await running(a.w, 2);
    time.abort();
    await a.alfred.idle();
    await allGone(pids);
    expect(await a.state()).toMatchObject({
      phase: "failed",
      error: "Alfred stopped at his limit of 10 minutes for one request.",
    });
  });

  it("stops at $3 for a request, whatever its answers cost, and leaves no child behind", async () => {
    const result = { subtype: "error_max_budget_usd", is_error: true };
    a = await alfredWorld([
      { answer: question("Which?"), usd: 1.25 },
      { result, usd: 1.8, leave: true },
    ]);
    await a.say("a thing");
    const now = await a.more("the first");
    expect(now).toMatchObject({ phase: "failed", usd: 3.05 });
    expect(now.error).toBe("Alfred reached his dollar limit for one request and stopped.");
    const budgets = (await a.claudeCalls()).map(
      ({ args }) => args[args.indexOf("--max-budget-usd") + 1],
    );
    expect(budgets).toEqual(["3.00", "1.75"]);
    await allGone((await a.w.pids()).slice(1));
  });

  it("a request that has used its dollars takes no more words, but can still be filed", async () => {
    a = await alfredWorld([{ answer: drafts("One"), usd: 2.99 }]);
    const { request } = await a.say("a thing");
    const more = await a.call(ROUTES.alfredSend, { text: "and another", request });
    expect(more.status).toBe(409);
    expect(more.body.error).toContain("used up what one request may take ($3.00 or 10 minutes)");
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed" });
  });

  it("the engine's stop ends him, and takes no more", async () => {
    a = await alfredWorld([{ hang: true }]);
    await begin();
    const pids = await running(a.w, 2);
    await a.alfred.stop();
    await allGone(pids);
    expect(await a.state()).toMatchObject({
      phase: "failed",
      error: "The iStack engine stopped while Alfred was working. Ask him again.",
    });
    expect((await a.call(ROUTES.alfredSend, { text: "again" })).status).toBe(503);
  });

  it("the engine's stop while filing ends gh, and the next engine files nothing twice", async () => {
    a = await alfredWorld([{ answer: drafts("One", "Two") }], { fail: { create: 1, after: true } });
    const { request, version } = await a.say("two things");
    await a.fileIt(); // GitHub has the first, and never said so
    await a.setGithub({ hang: "issue create" });
    await a.call(ROUTES.alfredFile, { request, version });
    const pids = await running(a.w, 1);
    expect((await cancel(request)).status).toBe(409);
    await a.alfred.stop();
    await allGone(pids);
    expect(await a.state()).toMatchObject({
      ...{ phase: "drafted", filed: [41] },
      error: "The iStack engine stopped while filing. Press File it again: nothing is filed twice.",
    });
    await a.setGithub({ hang: undefined });
    const next = a.newAlfred();
    await next.file({ request, version });
    await next.idle();
    expect(await a.state()).toMatchObject({ phase: "filed", filed: [41, 42] });
    expect((await a.github()).issues).toHaveLength(2);
  });

  it("leaves another engine's work alone while that engine runs", async () => {
    a = await alfredWorld([{ hang: true }]);
    await begin();
    await running(a.w, 2);
    await a.newAlfred().start();
    expect(await a.state()).toMatchObject({ phase: "thinking" });
  });
});

describe("in engines of their own (main.ts)", () => {
  const engines: ChildProcess[] = [];
  let fake: Awaited<ReturnType<typeof fakes>>;
  afterEach(async () => {
    for (const engine of engines.splice(0)) engine.kill("SIGKILL");
    for (const pid of await fake.w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });

  async function engineOn(port: number): Promise<ChildProcess> {
    const env = engineEnv(fake.w, port);
    const engine = spawn(process.execPath, [MAIN], { env, stdio: "ignore" });
    engines.push(engine);
    const pid = async () => (await engineHealth(port))?.pid;
    await expect.poll(pid, SLOW).toBe(engine.pid);
    return engine;
  }
  const stopped = async (engine: ChildProcess, signal: NodeJS.Signals) => {
    const exited = new Promise((done) => engine.once("exit", done));
    engine.kill(signal);
    await exited;
  };
  const state = async (port: number) =>
    (await (await fetch(`http://127.0.0.1:${port}${ROUTES.alfred}`)).json()) as AlfredState;
  const send = (port: number) =>
    fetch(`http://127.0.0.1:${port}${ROUTES.alfredSend}`, {
      ...{ method: "POST", headers: { "content-type": "application/json" } },
      body: JSON.stringify({ text: "a thing" }),
    });

  it("a stopped engine leaves none of him, and the next one says what happened", async () => {
    fake = await fakes([{ hang: true }]);
    const port = await freePort();
    const engine = await engineOn(port);
    expect((await send(port)).status).toBe(200);
    const pids = await running(fake.w, 2);
    await stopped(engine, "SIGTERM");
    await allGone(pids);
    await engineOn(port);
    expect(await state(port)).toMatchObject({
      phase: "failed",
      error: "The iStack engine stopped while Alfred was working. Ask him again.",
    });
  }, 60_000);

  it("a killed engine's Alfred is stopped by the next one, and his request shown as failed", async () => {
    fake = await fakes([{ hang: true }]);
    const port = await freePort();
    const engine = await engineOn(port);
    await send(port);
    const pids = await running(fake.w, 2);
    const repo = await readRepo(REGISTRY);
    expect(repo).not.toBe(REPO);
    const noted = () =>
      storeAt(fake.file("conductor.db"), (store) => store.alfredRequest(repo)?.pid_started);
    await expect.poll(noted, SLOW).toBeTruthy();
    await stopped(engine, "SIGKILL");
    expect(pids.map(isAlive)).toEqual([true, true]);
    await engineOn(port);
    await allGone(pids);
    await expect.poll(async () => (await state(port)).phase, SLOW).toBe("failed");
    expect((await state(port)).error).toContain("engine stopped while Alfred was working");
  }, 60_000);
});
