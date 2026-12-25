// "Clean up old leftovers" (leftovers.ts) and the user's word on a copy, through the engine's own HTTP
// routes, over real runs with real git: what is listed, that only what is clean goes without a yes to
// it, that nothing goes that isn't iStack's or wasn't shown, and that a failure doesn't stop the rest.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  type CleanupWorld,
  cleanupWorld,
  HOLDS,
  LATER,
  REFUSED,
} from "../../test-support/cleanup-world.ts";
import { ghUnused } from "../../test-support/github-fake.ts";
import { lock } from "../../test-support/lock.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import {
  type Board,
  type CleanedLeftovers,
  type LeftoverItem,
  type Leftovers,
  ROUTES,
  SHIPPED_SHOWN,
} from "../src/api.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";
import { cleanLeftovers, findLeftovers, OLD_MS } from "../src/conductor/leftovers.ts";
import { startEngine } from "../src/server.ts";
import * as still from "../src/try/left.ts";
import { locked } from "../src/try/lock.ts";
import { newTry, removeTry } from "../src/try/owner.ts";

vi.mock("../src/try/left.ts", { spy: true });

const RUNS = { timeout: 60_000 };
const PS = String(execFileSync("which", ["ps"])).trim();

let w: CleanupWorld;
let x: CleanupWorld["x"];
let server: Server | undefined;
beforeEach(async () => {
  w = await cleanupWorld();
  x = w.x;
});
afterEach(async () => {
  server?.close();
  server = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await x.close();
});

const deps = (simctl = async () => "{}") => ({
  runner: x.runner,
  temp: w.temp,
  simctl,
});
const find = async () => (await findLeftovers(deps())).items;
const clean = (shown: LeftoverItem[], yes: LeftoverItem[] = []) =>
  cleanLeftovers(deps(), { shown: shown.map(({ id }) => id), yes: yes.map(({ id }) => id) });
const names = (items: LeftoverItem[]) =>
  items.map(({ what, state, holds }) => [what, state, holds]);
const COPY = "Ticket #7, try 1: its copy of the project";
/** Makes a folder with a file in it, last changed longer ago than what may still be in use. */
async function old(path: string, ago = OLD_MS + 60_000) {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "file.txt"), "x\n");
  const at = new Date(Date.now() - ago);
  await utimes(path, at, at);
  return path;
}

/** Leaves four more things: the rest of a copy, and what three reviews were stopped in. */
async function leaveMore() {
  await w.leaveMore();
  for (const kind of ["review", "reviewer", "done-check"])
    await old(join(w.temp, `istack-${kind}-abc123`));
}

/** Has one more thing to list, which is all that is listed, and cleans that up. */
async function cleansReview() {
  await old(join(w.temp, "istack-review-abc123"));
  const found = await find();
  expect(names(found)).toEqual([["A review: temp files", "clean", null]]);
  await clean(found, found);
}

describe("looking for leftovers", RUNS, () => {
  it("lists what iStack left, with sizes, and what each holds that is nowhere else", async () => {
    await x.run(REFUSED);
    await w.outOfMoney();
    await leaveMore();
    const found = await findLeftovers(deps());
    expect(names(found.items)).toEqual(
      expect.arrayContaining([
        [COPY, "unsaved", HOLDS],
        ["Ticket #7, try 1: what is left of its copy", "clean", null],
        ["A review: temp files", "clean", null],
      ]),
    );
    expect(found.items.filter(({ what }) => what === "A review: temp files")).toHaveLength(3);
    expect(found.items).toHaveLength(5);
    const sizes = found.items.map(({ kb }) => kb);
    expect(sizes[0]).toBeGreaterThan(100); // the copy's git folder
    expect(sizes).toEqual(sizes.toSorted((a, b) => b - a));
    expect(found.free_kb).toBeGreaterThan(0);
    expect(found.simulators).toEqual([]);
  });

  it("lists what an engine was stopped in as it took in what a run on GitHub sent", async () => {
    await old(join(w.temp, "istack-sent-abc123"));
    expect(names(await find())).toEqual([["A run on GitHub: temp files", "clean", null]]);
  });

  it("lists nothing that isn't iStack's, that is in use, or that is its record", async () => {
    await w.twoRuns();
    await old(x.file(`work/${KEY.repo}/mine`));
    await old(join(w.temp, "my-folder"));
    await old(join(w.temp, "istack-try-page-abc123")); // the user was told that it stays
    await old(join(w.temp, "istack-review-abc123"), 0); // a review going on now
    await old(w.copyOf(9), 0); // a run this store doesn't know, maybe another's
    expect(names(await find())).toEqual([]);
    await old(join(w.temp, "istack-review-abc123"));
    await old(w.copyOf(9));
    expect(names(await find())).toEqual(
      expect.arrayContaining([
        ["A review: temp files", "clean", null],
        [
          COPY.replace("try 1", "try 9"),
          "unsaved",
          "work iStack can't list, because its git folder is gone",
        ],
      ]),
    );
  });

  it("lists an old try-it copy, which said nothing of whose it was, and it needs a yes", async () => {
    const [mine, tried] = [join(w.temp, "try-mine12"), join(w.temp, "try-abc123")];
    await old(mine); // someone else's, of such a name
    await old(join(tried, "clone"));
    await writeFile(join(tried, "app.log"), "x\n");
    expect(names(await find())).toEqual([]); // it may be in use
    await old(tried);
    const found = await find();
    expect(names(found)).toEqual([
      [
        "An old copy to try a pull request in",
        "unsaved",
        "what you may have changed in it by hand",
      ],
    ]);
    await clean(found);
    expect(existsSync(tried)).toBe(true);
    await writeFile(join(tried, "clone/file.txt"), "changed\n");
    await clean(found, found); // not what was shown any more
    expect(existsSync(tried)).toBe(true);
    const now = await find();
    await clean(now, now);
    expect([existsSync(tried), existsSync(mine)]).toEqual([false, true]);
  });

  it("lists nothing of Alfred's rough versions, the pstacks or the browser, and cleaning up leaves them", async () => {
    await w.twoRuns();
    const [roughs, fetched] = [await w.roughs(), await w.fetched()];
    await cleansReview();
    expect(fetched()).toEqual(Array(6).fill(true));
    expect([await find(), roughs()]).toEqual([[], [true, true, true, true, true]]);
  });

  it.each([
    ["goes on", async () => await x.start("exec sleep 1000\n")],
    ["is over", async () => await x.run("exit 1\n")],
  ])(
    "lists nothing of what a run showed when that %s, and cleaning up leaves it",
    async (_, run) => {
      await run();
      const [waiting, kept] = [await w.waitingProofs(1), await w.keptProofs()];
      await cleansReview();
      expect([waiting(), kept()].flat()).toEqual(Array(9).fill(true));
    },
  );

  it("counts work that is only in the mirror as not on GitHub", async () => {
    await w.outOfMoney(); // its copy went, its work is saved; an engine that stopped left it
    const git = (...args: string[]) => execFileSync("git", args, { stdio: "ignore" });
    git("init", "--template=", w.copyOf());
    git("-C", w.copyOf(), "fetch", x.mirror, "refs/istack/saved/7-1");
    git("-C", w.copyOf(), "checkout", "--detach", "FETCH_HEAD");
    expect(names(await find())).toEqual([[COPY, "unsaved", "2 commits"]]);
  });

  it("has nothing of a run that is going on", async () => {
    await x.start(`exec sleep 1000\n`);
    await vi.waitFor(() =>
      expect(existsSync(claudeTemp(x.attempts()[0]?.session ?? ""))).toBe(true),
    );
    expect(names(await find())).toEqual([]);
  });

  it("says that it couldn't check a copy while GitHub can't be asked", async () => {
    await x.run(REFUSED);
    const online = await w.offline();
    const [item] = await find();
    expect(names(item ? [item] : [])).toEqual([[COPY, "unknown", null]]);
    // A yes to that isn't one to what it turns out to hold.
    await online();
    expect(await clean([], item ? [item] : [])).toMatchObject({ deleted: 0 });
    expect(existsSync(w.copyOf())).toBe(true);
  });

  it("says of one it couldn't check what a yes to it covers unseen", async () => {
    await x.run(REFUSED);
    await w.offline();
    const notes = join(w.copyOf(), "notes");
    await mkdir(notes);
    await chmod(notes, 0o300);
    const shut = `1 folder iStack can't open (notes; ${LATER})`;
    expect(names(await find())).toEqual([[COPY, "unknown", shut]]);
    await chmod(notes, 0o700);
  });

  it("takes a yes to one it couldn't check only for what was in it then", async () => {
    await x.run(REFUSED);
    await w.offline();
    const shown = await find();
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    expect(await clean([], shown)).toMatchObject({ deleted: 0 });
    expect(existsSync(join(w.copyOf(), "more.txt"))).toBe(true);
    expect(await clean([], await find())).toMatchObject({ deleted: 1 });
    expect(existsSync(w.copyOf())).toBe(false);
  });

  it("checks the folder it would delete, not the one the store names", async () => {
    await x.run(REFUSED);
    await writeFile(join(w.copyOf(), "new.txt"), "new\n");
    const db = new DatabaseSync(x.file("conductor.db"));
    db.prepare("UPDATE attempts SET worktree = ?").run(x.file("moved"));
    db.close();
    await w.cleanCopy(x.file("moved"));
    const all = await find();
    const holds = "1 commit and 1 changed or new file (new.txt)";
    expect(names(all)).toEqual([[COPY, "unsaved", holds]]);
    expect(await clean(all)).toMatchObject({ deleted: 0 });
    // Nor is the question about the other one settled with it.
    expect(await clean([], all)).toMatchObject({ deleted: 1 });
    expect([existsSync(w.copyOf()), existsSync(x.file("moved"))]).toEqual([false, true]);
    expect(w.kept()).toHaveLength(1);
  });

  it("says that the user kept a copy, also once it holds nothing, and it needs a yes", async () => {
    await x.run(REFUSED);
    w.answer("keep");
    expect(names(await find())).toEqual([[COPY, "kept", HOLDS]]);
    execFileSync("git", ["-C", w.copyOf(), "push", "-q", x.w.origin, "HEAD:refs/heads/by-hand"]);
    const all = await find();
    expect(names(all)).toEqual([[COPY, "kept", null]]);
    expect(await clean(all)).toMatchObject({ deleted: 0 });
    expect(await clean([], all)).toMatchObject({ deleted: 1, now: { items: [] } });
  });

  it("lists a copy that was moved out of a later run's way, whose own run may go on", async () => {
    await x.run(REFUSED);
    const aside = `${w.copyOf()}.kept-${"0".repeat(36)}`;
    await rename(w.copyOf(), aside);
    const older = COPY.replace("its copy", "an older copy");
    expect(names(await find())).toEqual([[older, "unsaved", HOLDS]]);
    await new Cleanups({ runner: x.runner, temp: w.temp }).look();
    expect(existsSync(aside)).toBe(true);
    const db = new DatabaseSync(x.file("conductor.db"));
    db.exec("UPDATE attempts SET ended_at = NULL");
    db.close();
    expect(names(await find())).toEqual([[older, "unsaved", HOLDS]]);
  });

  it("lists the Mac's simulators, the largest first, for the user to delete themselves", async () => {
    const at = (name: string, dataPathSize?: number) => ({ name, dataPathSize, udid: "x" });
    const devices = {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-1": [at("iPhone 17", 2048), at("iPad", 4096)],
      "com.apple.CoreSimulator.SimRuntime.watchOS-26-0": [at("Watch")],
    };
    const { items, simulators } = await findLeftovers(
      deps(async () => JSON.stringify({ devices })),
    );
    expect(simulators).toEqual([
      { name: "iPad, iOS 26.1", kb: 4 },
      { name: "iPhone 17, iOS 26.1", kb: 2 },
      { name: "Watch, watchOS 26.0", kb: 0 },
    ]);
    expect(items).toEqual([]);
    const none = await findLeftovers(deps(() => Promise.reject(new Error("no Xcode"))));
    expect(none.simulators).toEqual([]);
  });
});

describe("cleaning them up", RUNS, () => {
  it("deletes what is clean, and what isn't only on a yes to it", async () => {
    await x.run(REFUSED);
    await leaveMore();
    const all = await find();
    const first = await clean(all);
    expect(first).toMatchObject({ deleted: 4, failed: [], now: { items: [{ what: COPY }] } });
    expect(first.freed_kb).toBeGreaterThan(0);
    expect(existsSync(w.copyOf())).toBe(true);
    const second = await clean(
      [],
      all.filter(({ state }) => state === "unsaved"),
    );
    expect(second).toMatchObject({ deleted: 1, now: { items: [] } });
    expect([existsSync(w.copyOf()), w.kept()]).toEqual([false, []]);
    expect(existsSync(w.logOf())).toBe(true); // its record
  });

  it("takes nothing that the user wasn't shown, or that changed since", async () => {
    await x.run(REFUSED);
    const shown = await find();
    await leaveMore();
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    expect(await clean(shown, shown)).toMatchObject({ deleted: 0, now: { items: { length: 5 } } });
    expect(existsSync(join(w.copyOf(), "more.txt"))).toBe(true);
  });

  it("takes nothing that was saved in one as it was looked at", async () => {
    await x.run(REFUSED);
    const shown = await find();
    const { holds } = x.runner;
    vi.spyOn(x.runner, "holds").mockImplementationOnce(async (...args) => {
      const held = await holds.apply(x.runner, args);
      await writeFile(join(w.copyOf(), "more.txt"), "more\n");
      return held;
    });
    expect(await clean([], shown)).toMatchObject({ deleted: 0, failed: [] });
    expect(existsSync(join(w.copyOf(), "more.txt"))).toBe(true);
    expect(w.kept()).toHaveLength(1);
  });

  it("takes only the ones it is told of", async () => {
    await x.run(REFUSED);
    await leaveMore();
    const [one, ...others] = (await find()).filter(({ state }) => state === "clean");
    if (!one) throw new Error("nothing clean");
    expect((await clean([one])).deleted).toBe(1);
    expect((await find()).map(({ id }) => id)).toEqual(
      expect.arrayContaining(others.map(({ id }) => id)),
    );
  });

  it("goes on after one that fails, and says why", async () => {
    await x.run(REFUSED);
    await leaveMore();
    const unlock = lock(join(w.temp, "istack-review-abc123"));
    try {
      const { deleted, failed } = await clean(await find());
      expect(deleted).toBe(3);
      expect(failed).toEqual([
        expect.stringMatching(
          /^couldn't delete .*istack-review-abc123: .*(?:not permitted|denied)$/,
        ),
      ]);
    } finally {
      const [half = ""] = readdirSync(w.temp).filter((name) => /^istack-review-/.test(name));
      unlock(join(w.temp, half));
    }
  });

  it("does no harm twice at once", async () => {
    await x.run(REFUSED);
    await leaveMore();
    const all = await find();
    const both = await Promise.all([clean(all, all), clean(all, all)]);
    expect(both.flatMap(({ failed }) => failed)).toEqual([]);
    expect(await find()).toEqual([]);
  });
});

describe("a copy to try a pull request in", RUNS, () => {
  /** A copy whose command has gone: it says so of a process that never was this one. */
  async function deadTry() {
    vi.stubEnv("TMPDIR", w.temp);
    try {
      const made = await newTry();
      await mkdir(claudeTemp(made.session));
      return made;
    } finally {
      vi.unstubAllEnvs();
    }
  }
  const GONE = JSON.stringify({ pid: process.pid, started: "Thu Jan  1 00:00:00 1970" });
  const owner = (dir: string, said: string) => writeFile(join(dir, "owner.json"), said);
  const look = () => new Cleanups({ runner: x.runner, temp: w.temp }).look();

  it("stays while its command runs, and goes by itself once that has gone", async () => {
    const { dir, session } = await deadTry();
    await look();
    expect([await find(), existsSync(dir)]).toEqual([[], true]);
    await owner(dir, GONE);
    expect(names(await find())).toEqual([["A copy to try a pull request in", "clean", null]]);
    await look();
    expect([existsSync(dir), existsSync(claudeTemp(session))]).toEqual([false, false]);
  });

  /** Has every `ps` do this from now on. */
  async function psDoes(script: string) {
    await mkdir(x.file("ps-bin"), { recursive: true });
    await writeFile(x.file("ps-bin/ps"), `#!/bin/sh\n${script}`, { mode: 0o755 });
    vi.stubEnv("PATH", `${x.file("ps-bin")}:${process.env.PATH}`);
  }
  /** As `ps` does for a user whose Mac is in another language. */
  const FOREIGN = `[ "$LC_ALL" = C ] || { echo "Do 24 Dez 09:38:12 2026"; exit 0; }\nexec ${PS} "$@"\n`;

  it.each([
    ["ps fails", "exit 1\n"],
    ["ps says nothing", "exit 0\n"],
    ["ps speaks another language", FOREIGN],
  ])("stays while its command runs, though %s", async (_, script) => {
    const { dir } = await deadTry();
    await psDoes(script);
    await look();
    expect([await find(), existsSync(dir)]).toEqual([[], true]);
  });

  it("stays while its command runs, though that noted its start in another language", async () => {
    const { dir } = await deadTry();
    for (const started of ["Do 24 Dez 09:38:12 2026", "Thu 24 Dec 09:38:12 2026", ""]) {
      await owner(dir, JSON.stringify({ pid: process.pid, started }));
      await look();
      expect([await find(), existsSync(dir)]).toEqual([[], true]);
    }
    await owner(dir, JSON.stringify({ pid: 2 ** 30, started: "Do 24 Dez 09:38:12 2026" }));
    await look();
    expect(existsSync(dir)).toBe(false);
  });

  it("has what its command left running ended first, as when that was killed", async () => {
    const { dir } = await deadTry();
    await writeFile(join(dir, "mark"), "");
    await mkdir(join(dir, "app"));
    const own = [join(dir, "app")];
    const app = locked(["/bin/sleep", "60"], { env: {}, own, mark: join(dir, "mark") });
    const [file = "", ...args] = app;
    const child = spawn(file, args, { env: { HOME: dir }, stdio: "ignore" });
    const ended = once(child, "exit");
    await owner(dir, GONE);
    await look();
    expect(await ended).toEqual([null, "SIGKILL"]);
    expect(existsSync(dir)).toBe(false);
  });

  it("stays while something it started can't be ended, and is tried again an hour later", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { dir } = await deadTry();
    await writeFile(join(dir, "mark"), "");
    await owner(dir, GONE);
    const said = "what it started is still running and couldn't be ended: sleep (12).";
    const end = vi.mocked(still.endLeft).mockClear().mockResolvedValue(said);
    const cleanups = new Cleanups({ runner: x.runner, temp: w.temp });
    await cleanups.look();
    await cleanups.look();
    expect([existsSync(dir), end.mock.calls.length]).toEqual([true, 1]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(said));
    const { failed, deleted } = await clean(await find());
    expect([failed, deleted]).toEqual([[`${said} Its copy is still in ${dir}.`], 0]);
    end.mockResolvedValue(null);
    const later = Date.now() + 61 * 60_000;
    vi.spyOn(x.runner, "now").mockReturnValue(new Date(later));
    await cleanups.look();
    expect(existsSync(dir)).toBe(false);
  });

  it("that doesn't say whose it is stays for an hour", async () => {
    const { dir, session } = await deadTry();
    await owner(dir, "nonsense");
    await look();
    expect(existsSync(dir)).toBe(true);
    const at = new Date(Date.now() - 61 * 60_000);
    await utimes(dir, at, at);
    await look();
    expect([existsSync(dir), existsSync(claudeTemp(session))]).toEqual([false, false]);
  });

  it("whose delete was cut short goes, whoever it says it is of", async () => {
    const { dir, session } = await deadTry();
    await rename(dir, `${dir}.gone-${"0".repeat(36)}`);
    await look();
    expect(readdirSync(w.temp)).toEqual([]);
    expect(existsSync(claudeTemp(session))).toBe(false);
  });

  it("is only ever a folder with a try's own name", async () => {
    const mine = await mkdtemp(join(w.temp, "try-"));
    await look();
    expect(existsSync(mine)).toBe(true);
    await expect(removeTry(mine, w.temp)).rejects.toThrow(/so it isn't deleted$/);
    await rm(mine, { recursive: true });
  });
});

describe("the engine's routes", RUNS, () => {
  async function engine() {
    const files = { settingsFile: x.file("settings"), ledgerFile: x.file("ledger.jsonl") };
    server = await startEngine({
      ...{ ...files, port: 0, registryFile: REGISTRY, ticketsFile: x.file("conductor.db") },
      ...{ repo: KEY.repo, build: "test", gh: ghUnused },
      dispatch: { runner: x.runner, places: { workDir: x.file("work"), runsDir: x.file("runs") } },
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return async (path: string, body?: object) => {
      const headers = { "content-type": "application/json" };
      const init = body && { method: "POST", headers, body: JSON.stringify(body) };
      const res = await fetch(`${base}${path}`, init);
      return { status: res.status, body: await res.json() };
    };
  }

  it("show the question on its ticket, and take the user's word on what it showed", async () => {
    await x.run(REFUSED);
    const call = await engine();
    const ticket = async () => ((await call(ROUTES.conductorBoard)).body as Board).tickets[0];
    const print = w.kept()[0]?.print;
    const question = { attempt: 1, holds: HOLDS, print, path: w.copyOf(), going: false };
    expect((await ticket())?.copies).toEqual([question]);
    const answer = (more: object) => call(ROUTES.conductorCopy, { ...KEY, attempt: 1, ...more });
    expect((await answer({ print, choice: "burn" })).status).toBe(400);
    expect((await answer({ choice: "delete" })).status).toBe(400);
    expect((await answer({ print: HOLDS, choice: "delete" })).status).toBe(409);
    expect((await ticket())?.copies).toEqual([question]);
    expect((await answer({ print, choice: "delete" })).status).toBe(200);
    expect((await ticket())?.copies).toEqual([{ ...question, going: true }]);
    expect((await answer({ print, choice: "keep" })).status).toBe(409);
  });

  it("say nothing more of a copy the user keeps, and tell of a failed delete", async () => {
    await x.run(REFUSED);
    w.answer("keep");
    x.read((store) => store.setCleanupFailure(KEY, "couldn't delete /x"));
    const [ticket] = ((await (await engine())(ROUTES.conductorBoard)).body as Board).tickets;
    expect(ticket).not.toHaveProperty("copies");
    expect(ticket?.not_deleted).toBe("couldn't delete /x");
  });

  it("tell of a failed delete on a ticket that was closed without a merge", async () => {
    await x.run(REFUSED);
    const db = new DatabaseSync(x.file("conductor.db"));
    db.exec("UPDATE tickets SET state = 'new', github = 'closed'; DELETE FROM left_copies");
    db.close();
    const call = await engine();
    const read = async () => (await call(ROUTES.conductorBoard)).body as Board;
    expect((await read()).tickets).toEqual([]);
    x.read((store) => store.setCleanupFailure(KEY, "couldn't delete /x"));
    const { tickets, waiting } = await read();
    const it = { number: 7, category: "working", not_deleted: "couldn't delete /x" };
    expect([tickets, waiting]).toEqual([[expect.objectContaining(it)], []]); // nothing to do for the user
  });

  it("still show a ticket merged long ago while it has something to tell", async () => {
    await w.twoRuns();
    w.merged();
    x.read((store) => {
      const later = new Date(Date.now() + 60_000);
      const facts = { type: "docs", risk: "low", size: "S", complexity: "low" };
      const states = ["awaiting_approval", "approved", "running", "in_review", "merged"] as const;
      for (let number = 100; number < 100 + SHIPPED_SHOWN; number++) {
        const own = { repo: KEY.repo, number, title: "t", filed_at: "", github: "closed" as const };
        store.upsert({ ...facts, ...own }, later);
        for (const state of states) store.setState(KEY.repo, number, state, later);
      }
    });
    const call = await engine();
    const seven = async () =>
      ((await call(ROUTES.conductorBoard)).body as Board).tickets.find((one) => one.number === 7);
    expect(await seven()).toBeUndefined();
    x.read((store) => store.setCleanupFailure(KEY, "couldn't delete /x"));
    expect(await seven()).toMatchObject({ not_deleted: "couldn't delete /x" });
  });

  it("list the leftovers and clean them up", async () => {
    await x.run(REFUSED);
    const call = await engine();
    const { items } = (await call(ROUTES.leftovers)).body as Leftovers;
    const [copy] = items.filter(({ path }) => path === w.copyOf());
    expect(copy).toMatchObject({ what: COPY, state: "unsaved" });
    expect((await call(ROUTES.leftovers, { shown: [copy?.id] })).status).toBe(400);
    const kept = await call(ROUTES.leftovers, { shown: [copy?.id], yes: [] });
    expect((kept.body as CleanedLeftovers).deleted).toBe(0);
    const done = await call(ROUTES.leftovers, { shown: [], yes: [copy?.id] });
    expect((done.body as CleanedLeftovers).deleted).toBe(1);
    expect(existsSync(w.copyOf())).toBe(false);
  });
});
