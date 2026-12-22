// Everything that stops Alfred leaves no process running: cancel, his limits, the engine's stop, and
// the next engine after one that was killed.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { clearFolder, newFolder } from "../src/alfred/leftovers.ts";
import { type AlfredState, ROUTES } from "../src/api.ts";
import { runGh } from "../src/gh.ts";
import { readRepo } from "../src/registry.ts";
import { runGroup } from "../src/review/claude.ts";

const MAIN = join(import.meta.dirname, "../src/main.ts");
const SLOW = { timeout: 20_000 };

/** The pids noted by what the fakes started, once there are `least`. */
async function running(w: RunWorld, least: number): Promise<number[]> {
  await expect.poll(async () => (await w.pids()).length, SLOW).toBeGreaterThanOrEqual(least);
  const pids = await w.pids();
  expect(pids.map(isAlive)).toEqual(pids.map(() => true));
  return pids;
}
/** A command that never ends, nor does its child; both noted in `pids.txt`. */
const hanging = (w: RunWorld) =>
  `#!/bin/sh\nsleep 1000 &\necho "$$ $!" >> '${join(w.dir, "pids.txt")}'\nwait\n`;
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
  /** The request's minutes are used up. */
  const useMinutes = () =>
    a.store((store) => {
      const now = store.alfredRequest(REPO);
      if (now) store.putAlfredRequest({ ...now, ms: 600_000 }, "");
    });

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
    await writeFile(join(a.w.bin, "git"), hanging(a.w), { mode: 0o755 });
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

  it("cancel while he changes the drafts stops only that, and they can be filed", async () => {
    a = await alfredWorld([
      { answer: drafts("One") },
      { answer: question("Smaller how?") },
      { hang: true },
    ]);
    const before = await a.say("a thing");
    const { question: asked, request } = await a.more("make it smaller");
    const answer = { text: "Yes", request, question: asked?.id };
    expect((await a.call(ROUTES.alfredSend, answer)).body.phase).toBe("thinking");
    const pids = await running(a.w, 2);
    expect(await cancel(request)).toMatchObject({ status: 200, body: { phase: "drafted" } });
    await a.alfred.idle();
    await allGone(pids);
    // As before he was asked: neither the change nor the talk about it is left to act on later.
    const now = await a.state();
    // It has a new id, which is also in its version and in the hidden mark of what it will file.
    const { request: id, version, usd } = now;
    const marked = (body: string) => body.replace(request ?? "", id ?? "");
    const same = before.drafts.map((one) => ({ ...one, body: marked(one.body) }));
    expect(now).toEqual({ ...before, request: id, version, usd, drafts: same });
    expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41] });
  });

  it("after a change is stopped he takes another, and what the first cost still counts", async () => {
    a = await alfredWorld([{ answer: drafts("One") }, { hang: true }, { answer: drafts("Two") }]);
    const { request } = await a.say("a thing");
    await a.call(ROUTES.alfredSend, { text: "make it smaller", request });
    await running(a.w, 2);
    await cancel(request);
    const now = await a.more("make it bigger");
    expect(now).toMatchObject({ phase: "drafted", drafts: [{ title: "Two" }] });
    expect(a.store((store) => store.spentSince(new Date(0).toISOString()))).toBeGreaterThanOrEqual(
      3,
    );
  });

  it("a cancel of a change he has finished keeps the drafts", async () => {
    a = await alfredWorld([{ answer: drafts("One") }, { answer: drafts("Two") }]);
    await a.say("a thing");
    const { request, version } = await a.more("make it smaller");
    const late = await a.call(ROUTES.alfredCancel, { request, changing: true });
    expect(late).toMatchObject({ status: 200, body: { phase: "drafted", version } });
  });

  it("a second cancel, after the change is stopped, ends the request", async () => {
    a = await alfredWorld([{ answer: drafts("One") }, { hang: true }]);
    const { request } = await a.say("a thing");
    await a.call(ROUTES.alfredSend, { text: "make it smaller", request });
    await running(a.w, 2);
    const kept = (await cancel(request)).body;
    expect(kept.phase).toBe("drafted");
    expect((await cancel(kept.request)).body).toMatchObject({ phase: "cancelled", drafts: [] });
  });

  it("a request that failed carries on with all that was said, and with new limits", async () => {
    const result = { subtype: "error_max_budget_usd", is_error: true };
    a = await alfredWorld([
      { answer: question("Which page?") },
      { result, usd: 2.9 },
      { answer: drafts("One") },
    ]);
    await a.say("a long request");
    const before = await a.more("Home");
    useMinutes();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const now = await a.more("try again");
    expect(now).toMatchObject({ phase: "drafted", usd: 0.25, error: null });
    expect(now.messages.map(({ text }) => text).slice(0, 4)).toEqual([
      ...["a long request", "Which page?", "Home", "try again"],
    ]);
    const { args, stdin } = (await a.claudeCalls())[2] ?? { args: [], stdin: "" };
    expect(stdin).toContain("a long request");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("3.00");
    expect(timeout.mock.calls).toEqual([[600_000]]);
    // The one that failed is over: nothing more can be said to it.
    const { request } = before;
    expect((await a.call(ROUTES.alfredSend, { text: "again", request })).status).toBe(409);
  });

  it("a request that failed can be cancelled, and is forgotten by the next", async () => {
    a = await alfredWorld([{ result: { is_error: true } }, { answer: drafts("One") }]);
    const { request, phase } = await a.say("a thing");
    expect(phase).toBe("failed");
    const cancelled = { status: 200, body: { phase: "cancelled", error: null } };
    expect(await cancel(request)).toMatchObject(cancelled);
    expect((await a.say("another thing")).messages[0]?.text).toBe("another thing");
  });

  it("10 minutes are for the whole request: each answer gets what is left of them", async () => {
    a = await alfredWorld([{ answer: question("Which?") }]);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await a.say("a thing");
    const used = () => a.store((store) => store.alfredRequest(REPO)?.ms ?? 0);
    const first = used();
    expect(first).toBeGreaterThan(0);
    await a.more("the first");
    expect(timeout.mock.calls).toEqual([[600_000], [600_000 - first]]);
    expect(used()).toBeGreaterThan(first);
  });

  it("a request that has used its minutes takes no more words", async () => {
    a = await alfredWorld([{ answer: question("Which?") }]);
    const { request } = await a.say("a thing");
    useMinutes();
    const more = await a.call(ROUTES.alfredSend, { text: "the first", request });
    expect(more.status).toBe(409);
    expect(more.body.error).toContain("used up what one request may take ($3.00 or 10 minutes)");
    expect(await a.claudeCalls()).toHaveLength(1);
  });

  it("the day's limit reached while he is being set up ends the request before he runs", async () => {
    a = await alfredWorld([{ answer: drafts("One") }], { hang: "api" });
    await begin();
    await running(a.w, 1);
    a.store((store) => store.startAlfredRun("other", 198, new Date().toISOString()));
    await writeFile(a.file("go"), "");
    await a.alfred.idle();
    const now = await a.state();
    expect(now).toMatchObject({ phase: "failed", usd: 0 });
    expect(now.error).toContain("$198.00 of today's $200.00 limit is spent");
    expect(await a.claudeCalls()).toEqual([]);
  });

  it("his whole budget counts while he runs, but isn't shown as spent", async () => {
    a = await alfredWorld([{ hang: true }]);
    await begin();
    await running(a.w, 2);
    expect(await a.state()).toMatchObject({ phase: "thinking", usd: 0 });
    expect(a.store((store) => store.spentSince("2000"))).toBe(3);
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

  /** The request as an engine left it that was killed while filing. */
  const killedFiling = () =>
    a.store((store) => {
      const now = store.alfredRequest(REPO);
      const dead = { owner_pid: 2 ** 30, owner_started: "long ago", work: "its work" };
      if (now) store.putAlfredRequest({ ...now, ...dead, phase: "filing" }, "");
    });

  it("another engine that dies while filing holds nothing up, without a restart here", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    const { request, version } = await a.say("a thing");
    killedFiling();
    expect(await a.state()).toMatchObject({
      phase: "drafted",
      error: "The iStack engine stopped while filing. Press File it again: nothing is filed twice.",
    });
    killedFiling();
    await a.alfred.file({ request, version });
    await a.alfred.idle();
    expect(await a.state()).toMatchObject({ phase: "filed", filed: [41] });
    killedFiling();
    expect(await a.alfred.cancel({ request })).toMatchObject({ phase: "cancelled" });
  });

  it("an end that couldn't be written down is written once it can be", async () => {
    a = await alfredWorld([{ answer: drafts("One") }]);
    const run = (sql: string) => {
      const db = new DatabaseSync(a.file("conductor.db"));
      db.exec(sql);
      db.close();
    };
    await begin();
    run(`CREATE TRIGGER full BEFORE UPDATE ON alfred_requests WHEN NEW.phase = 'drafted'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    await a.alfred.idle();
    expect(await a.state()).toMatchObject({ phase: "thinking" });
    run("DROP TRIGGER full");
    expect(await a.state()).toMatchObject({ phase: "drafted", drafts: [{ title: "One" }] });
  });
});

describe("a process nobody could note", () => {
  let seen: number[] = [];
  const unnoted = (pid: number) => {
    seen.push(pid);
    throw new Error("disk full");
  };
  afterEach(() => {
    for (const pid of seen) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    seen = [];
  });

  it("is killed: claude, and the script", async () => {
    const { w } = await fakes([]);
    const ask = runGroup({
      ...{ command: "sleep", args: ["1000"], cwd: w.dir, env: process.env, stdin: "" },
      ...{ signal: new AbortController().signal, started: unnoted },
    });
    await expect(ask).rejects.toThrow("disk full");
    expect(seen).toHaveLength(1);
    await allGone(seen);
  });

  it("is killed: gh", async () => {
    const { w } = await fakes([], { hang: "api" });
    vi.stubEnv("PATH", `${w.bin}:${process.env.PATH}`);
    const gh = runGh();
    vi.unstubAllEnvs();
    await expect(gh(["api", "x"], undefined, unnoted)).rejects.toThrow("disk full");
    expect(seen).toHaveLength(1);
    await allGone(seen);
  });
});

it("a temp folder left behind goes, with what still runs on it", async () => {
  const dir = await newFolder();
  await mkdir(join(dir, "clone"), { recursive: true });
  const left = spawn("sh", ["-c", "sleep 1000; :", join(dir, "clone")], { detached: true });
  try {
    await clearFolder(dir);
    await allGone([left.pid as number]);
    expect(existsSync(dir)).toBe(false);
  } finally {
    if (isAlive(left.pid as number)) process.kill(-(left.pid as number), "SIGKILL");
  }
});

it("only a temp folder of his is ever removed", async () => {
  // Folders this test made, so a broken guard loses nothing else.
  const { w } = await fakes([]);
  const nested = join(w.dir, "istack-alfred-00000000-0000-0000-0000-000000000000");
  await mkdir(nested);
  for (const other of [w.dir, nested]) {
    await expect(clearFolder(other)).rejects.toThrow("not a temp folder");
    expect(existsSync(other)).toBe(true);
  }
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

  const kept = async () => {
    const repo = await readRepo(REGISTRY);
    expect(repo).not.toBe(REPO);
    return storeAt(fake.file("conductor.db"), (store) => store.alfredRequest(repo));
  };

  it.each<[string, number, number]>([
    ["gh asks about the repo", 1, 0],
    ["git copies it", 2, 0],
    ["he thinks", 2, 3],
  ])(
    "an engine killed while %s: the next one stops it, clears up and says so",
    async (stage, least, usd) => {
      fake = await fakes([{ hang: true }], stage.startsWith("gh") ? { hang: "api" } : {});
      if (stage.startsWith("git")) {
        await writeFile(join(fake.w.bin, "git"), hanging(fake.w), { mode: 0o755 });
      }
      const port = await freePort();
      const engine = await engineOn(port);
      await send(port);
      const pids = await running(fake.w, least);
      // git's own pid is never noted: it is found by the folder's name. The one noted then is that of
      // a gh that has ended, whose start time may never be known.
      const noted = stage.startsWith("git") ? "dir" : "pid_started";
      await expect.poll(async () => (await kept())?.[noted], SLOW).toBeTruthy();
      const dir = (await kept())?.dir as string;
      expect(existsSync(dir)).toBe(true);
      await stopped(engine, "SIGKILL");
      expect(pids.map(isAlive)).toEqual(pids.map(() => true));
      await engineOn(port);
      await allGone(pids);
      await expect.poll(async () => (await state(port)).phase, SLOW).toBe("failed");
      const now = await state(port);
      expect(now.error).toContain("engine stopped while Alfred was working");
      // What he cost can't be known, so his whole budget counts.
      expect(now.usd).toBe(usd);
      expect(existsSync(dir)).toBe(false);
    },
    60_000,
  );
});
