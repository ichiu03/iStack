// The one temp folder of a test run (test-support/run-temp.ts), by small Vitest runs of their own with
// this repo's config and a temp folder made for the test: what they leave there, killed or not.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const REPO = resolve(import.meta.dirname, "../..");
const CACHE = "istack-test-compile-cache";
const TIMEOUT = 60_000;

let dir = "";
/** The temp folder the small runs share. */
let temp = "";
const started: ChildProcess[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-runs-"));
  temp = join(dir, "t");
  await mkdir(temp);
});
afterEach(async () => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
  for (const pid of notes("pids").map(Number)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {} // it has ended
  }
});

/** What the small runs' tests noted in this file, a line each. */
const notes = (name: string) =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").split("\n").slice(0, -1) : [];
/** What says that a folder's maker has ended: this process's id, with the start of one that had it before. */
const GONE = {
  pid: process.pid,
  started: "long ago",
  place: process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : process.platform,
};
/** Says of a folder in the temp folder who made it. */
const mark = (name: string, maker: object) =>
  writeFile(join(temp, name, "istack-test-run.json"), JSON.stringify(maker));
/** What is in the temp folder but the shared cache. */
const left = () => readdirSync(temp).filter((name) => name !== CACHE);

const TOP = `
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
const mine = () => fs.mkdtempSync(join(tmpdir(), "istack-small-"));
const note = (name, text) => fs.appendFileSync(join(${JSON.stringify("DIR")}, name), text + "\\n");
`;

/** Starts a run of one file with this code, in the shared temp folder. */
async function start(name: string, code: string): Promise<ChildProcess> {
  const root = join(dir, name);
  await mkdir(join(root, "engine/test"), { recursive: true });
  await symlink(join(REPO, "node_modules"), join(root, "node_modules"));
  await writeFile(join(root, "engine/test/small.test.ts"), TOP.replace("DIR", dir) + code);
  const vitest = join(REPO, "node_modules/vitest/vitest.mjs");
  const args = [vitest, "run", "--root", root, "--config", join(REPO, "vitest.config.ts")];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, TMPDIR: temp },
    stdio: ["ignore", "pipe", "pipe"],
  });
  started.push(child);
  return child;
}

/** Runs it to its end; answers its exit code and what it said. */
async function run(name: string, code: string) {
  const child = await start(name, code);
  let said = "";
  for (const out of [child.stdout, child.stderr]) out?.on("data", (text) => (said += text));
  const [exit] = await once(child, "close");
  return { exit, said: stripVTControlCharacters(said) }; // GitHub has it write in color
}

/** A test that waits until this file is there. */
const waits = (file: string) => `
it("waits", async () => {
  const own = mine();
  fs.writeFileSync(join(own, "mine"), "");
  note("own", own);
  while (!fs.existsSync(${JSON.stringify(file)})) await new Promise((done) => setTimeout(done, 20));
  expect(fs.existsSync(join(own, "mine"))).toBe(true);
  expect(fs.existsSync(tmpdir())).toBe(true);
}, 50_000);`;

const seen = (name: string, count: number) =>
  vi.waitFor(() => expect(notes(name)).toHaveLength(count), 30_000);

describe("a test run's temp folder", { timeout: TIMEOUT }, () => {
  it("is gone after a run, failed tests, read-only folders and all", async () => {
    const { exit, said } = await run(
      "one",
      `
it("makes some, read-only too", () => {
  const own = mine();
  fs.mkdirSync(join(own, "a/b"), { recursive: true });
  fs.writeFileSync(join(own, "a/b/file"), "", { mode: 0o400 });
  fs.mkdirSync(join(own, "shut"), { mode: 0 });
  fs.chmodSync(join(own, "a/b"), 0o500);
  fs.chmodSync(join(own, "a"), 0o500);
});
it("fails", () => { mine(); expect(1).toBe(2); });`,
    );
    expect(exit, said).toBe(1);
    expect(said).toContain("1 failed | 1 passed");
    expect(left()).toEqual([]);
  });

  it("is gone though a program a test started still runs there", async () => {
    const writes = `
      const fs = require("node:fs");
      const open = fs.openSync("held", "w");
      setInterval(() => {
        fs.writeSync(open, "x");
        try { fs.writeFileSync("new" + Date.now(), ""); } catch {}
      }, 1);`;
    const { exit, said } = await run(
      "one",
      `
it("leaves one running", async () => {
  const cwd = mine();
  const args = ["-e", ${JSON.stringify(writes)}];
  const child = spawn(process.execPath, args, { cwd, detached: true, stdio: "ignore" });
  child.unref();
  note("pids", child.pid);
  while (!fs.existsSync(join(cwd, "held"))) await new Promise((done) => setTimeout(done, 20));
});`,
    );
    expect(exit, said).toBe(0);
    expect(process.kill(Number(notes("pids")[0]), 0)).toBe(true);
    expect(left()).toEqual([]);
  });

  it("deletes a link in it, not what the link names", async () => {
    const theirs = join(dir, "theirs");
    mkdirSync(theirs, { mode: 0o500 });
    const { exit, said } = await run(
      "one",
      `
it("links out", () => {
  const own = mine();
  fs.symlinkSync(${JSON.stringify(theirs)}, join(own, "link"));
  fs.chmodSync(own, 0o500);
});`,
    );
    expect(exit, said).toBe(0);
    expect(left()).toEqual([]);
    expect(statSync(theirs).mode & 0o777).toBe(0o500);
  });

  it("is all that a killed run leaves, and the next run deletes it, and nothing else", async () => {
    const others = ["istack-try-Ab12Cd", "it-Ab12Cd", "it-notmine", "istack-test-Ab12Cd"];
    for (const name of others) await mkdir(join(temp, name));
    const killed = await start("killed", waits(join(dir, "never")));
    await seen("own", 1);
    killed.kill("SIGKILL");
    await once(killed, "close");
    const gone = () => left().filter((name) => !others.includes(name));
    // Vitest's own copies of the tests go by its watchdog, a moment later.
    await vi.waitFor(() => expect(gone()).toHaveLength(1), 10_000);
    expect(notes("own")[0]).toContain(join(temp, gone()[0] ?? "none"));
    const { exit, said } = await run("next", `it("passes", () => { mine(); });`);
    expect(exit, said).toBe(0);
    expect(left().sort()).toEqual(others.sort());
  });

  it("is left by a run stopped with Ctrl-C, for the next run to delete", async () => {
    const stopped = await start("stopped", waits(join(dir, "never")));
    await seen("own", 1);
    const [name = ""] = left();
    stopped.kill("SIGINT");
    await once(stopped, "close");
    expect(left()).toContain(name);
    expect(existsSync(join(temp, name, "istack-test-run.json"))).toBe(true);
    const { exit, said } = await run("next", `it("passes", () => {});`);
    expect(exit, said).toBe(0);
    expect(left()).toEqual([]);
  });

  it("isn't disturbed by a run beside it, and both keep one compile cache", async () => {
    const go = join(dir, "go");
    const first = await start("first", waits(go));
    await seen("own", 1);
    const mid = await run(
      "mid",
      `it("passes", () => { note("cache", process.env.NODE_COMPILE_CACHE); });`,
    );
    expect(mid.exit, mid.said).toBe(0);
    expect(left()).toHaveLength(1);
    const own = notes("own")[0] ?? "";
    // Short, and spelled as the temp folder is, which on a Mac goes through a link.
    expect(own.slice(temp.length)).toMatch(/^\/it-\w{6}\/istack-small-\w{6}$/);
    expect(existsSync(join(own, "mine"))).toBe(true);
    expect(readlinkSync(join(temp, left()[0] ?? "", CACHE))).toBe(join(temp, CACHE));
    await writeFile(go, "");
    const [exit] = await once(first, "close");
    expect(exit).toBe(0);
    expect(left()).toEqual([]);
    expect(notes("cache")).toEqual([join(temp, CACHE)]);
    expect(existsSync(join(temp, CACHE))).toBe(true);
  });

  it("is deleted later when its maker's process id is another program's now, if that is sure", async () => {
    // This process's id, with the start of one that had it before; and one from another container.
    const folders = {
      "it-gone11": GONE,
      "it-apart1": { ...GONE, place: "" },
      "it-nobody": { ...GONE, started: "" },
    };
    for (const [name, maker] of Object.entries(folders)) {
      await mkdir(join(temp, name));
      await mark(name, { ...maker, name });
    }
    const { exit, said } = await run("next", `it("passes", () => {});`);
    expect(exit, said).toBe(0);
    expect(left().sort()).toEqual(["it-apart1", "it-nobody"]);
  });

  it("is all that is deleted: no folder of someone else's beside it, linked or copied from it", async () => {
    const theirs = join(dir, "theirs");
    await mkdir(theirs);
    await writeFile(join(theirs, "keep"), "");
    const dead = (name: string) => ({ ...GONE, name });
    for (const name of ["it-linked", "it-copied", "it-plain1", "it-plain1-gone", "it-back11-gone"])
      await mkdir(join(temp, name));
    await symlink(theirs, join(temp, "it-linked-gone"));
    await symlink(theirs, join(temp, "it-back11"));
    await writeFile(join(temp, "it-plain1-gone/keep"), "");
    await mark("it-linked", dead("it-linked"));
    await mark("it-back11-gone", dead("it-back11"));
    await mark("it-plain1", dead("it-plain1"));
    await mark("it-copied", dead("it-other1")); // cp -R of a run's folder
    const { exit, said } = await run("next", `it("passes", () => {});`);
    expect(exit, said).toBe(0);
    expect(readdirSync(theirs)).toEqual(["keep"]);
    expect(readdirSync(join(temp, "it-plain1-gone"))).toEqual(["keep"]);
    expect(left().sort()).toEqual(["it-back11", "it-copied", "it-linked-gone", "it-plain1-gone"]);
  });
});
