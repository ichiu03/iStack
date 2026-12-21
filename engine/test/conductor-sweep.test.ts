// sweep (claude-adapter.ts) kills what a run left holding its folders, and nothing else, with the
// real lsof. `lsof +D` matches open files by device and inode: a file deleted in a run's folder
// can hand its inode to another process's new file, which lsof then lists. A hard link is the
// same match without the race, so these tests use one.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { linkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sweep } from "../src/conductor/claude-adapter.ts";

const made: string[] = [];
const started: ChildProcess[] = [];

afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const folder = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

/** A `sleep 30` in `cwd` holding `file` open on fd 3, once it holds it; then `then` runs in sh first. */
async function holder(cwd: string, file: string, then = ""): Promise<ChildProcess> {
  const script = `exec 3<"$1"; ${then} echo ready; exec sleep 30`;
  const child = spawn("sh", ["-c", script, "sh", file], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });
  started.push(child);
  await once(child.stdout as NodeJS.ReadableStream, "data");
  return child;
}

/** The pids `lsof +D dir` lists, asked as sweep asks it (lsof can exit 1 with an answer). */
const listed = (dir: string) => {
  const user = String(process.getuid?.());
  const args = ["-t", "-n", "-P", "-w", "-a", "-u", user, "+D", dir];
  return spawnSync("lsof", args, { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean)
    .map(Number);
};

describe("sweep", () => {
  it("spares a process lsof lists only by an inode it shares with a file in the folder", async () => {
    const run = folder("istack-sweep-run-");
    const elsewhere = folder("istack-sweep-elsewhere-");
    writeFileSync(join(run, "x"), "x");
    linkSync(join(run, "x"), join(elsewhere, "y"));
    const bystander = await holder(elsewhere, join(elsewhere, "y"));
    expect(listed(run)).toContain(bystander.pid); // the match a reused inode makes
    expect(await sweep([run])).toBe(0);
    expect(bystander.exitCode).toBeNull();
    expect(bystander.signalCode).toBeNull();
  });

  it.each([
    ["elsewhere that holds a file in the folder", "elsewhere", ""],
    ["in the folder, even once the file it holds there is deleted", "run", 'rm "$1";'],
  ])("kills a process %s", async (_, where, then) => {
    const run = folder("istack-sweep-run-");
    const cwd = where === "run" ? run : folder("istack-sweep-elsewhere-");
    writeFileSync(join(run, "held"), "x");
    const daemon = await holder(cwd, join(run, "held"), then);
    const exit = once(daemon, "exit");
    expect(await sweep([run])).toBe(1);
    expect(await exit).toEqual([null, "SIGKILL"]);
  });
});
