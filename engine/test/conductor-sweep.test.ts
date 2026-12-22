// sweep (claude-adapter.ts) kills what a run left holding its folders, and nothing else. `lsof +D`
// matches open files by device and inode: a file deleted in a run's folder can hand its inode to
// another process's new file, which lsof then lists. sweep asks lsof again by pid for the paths
// each listed process has open, and kills only one with a path in a folder.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sweep } from "../src/conductor/claude-adapter.ts";

const made: string[] = [];
const started: ChildProcess[] = [];
const PATH = process.env.PATH;

afterEach(() => {
  process.env.PATH = PATH;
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

/** Sweeps `run`, which kills `daemon` and nothing else. */
async function expectKilled(run: string, daemon: ChildProcess): Promise<void> {
  const exit = once(daemon, "exit");
  expect(await sweep([run])).toBe(1);
  expect(await exit).toEqual([null, "SIGKILL"]);
}

/** Sweeps `run`, which kills nothing: `bystander` still runs. */
async function expectSpared(run: string, bystander: ChildProcess): Promise<void> {
  expect(await sweep([run])).toBe(0);
  expect(bystander.exitCode).toBeNull();
  expect(bystander.signalCode).toBeNull();
}

describe("sweep, with the real lsof", () => {
  // Linux only: macOS's lsof names a hard-linked file by whichever link it looked up last, so
  // after `+D` it names the bystander's file by the folder's link, and nothing can tell them
  // apart. The stand-in below covers this on both.
  it.runIf(process.platform === "linux")(
    "spares a process lsof lists only by an inode it shares with a file in the folder",
    async () => {
      const run = folder("istack-sweep-run-");
      const elsewhere = folder("istack-sweep-elsewhere-");
      writeFileSync(join(run, "x"), "x");
      linkSync(join(run, "x"), join(elsewhere, "y"));
      const bystander = await holder(elsewhere, join(elsewhere, "y"));
      expect(listed(run)).toContain(bystander.pid); // the match a reused inode makes
      await expectSpared(run, bystander);
    },
  );

  it.each([
    ["elsewhere that holds a file in the folder", "elsewhere", ""],
    ["in the folder, even once the file it holds there is deleted", "run", 'rm "$1";'],
  ])("kills a process %s", async (_, where, then) => {
    const run = folder("istack-sweep-run-");
    const cwd = where === "run" ? run : folder("istack-sweep-elsewhere-");
    writeFileSync(join(run, "held"), "x");
    const daemon = await holder(cwd, join(run, "held"), then);
    await expectKilled(run, daemon);
  });

  it("kills a process in a folder reached through a link above it, as macOS's /var is", async () => {
    const real = folder("istack-sweep-real-");
    const run = join(real, "run");
    mkdirSync(run);
    writeFileSync(join(run, "held"), "x");
    const link = join(folder("istack-sweep-link-"), "tmp");
    symlinkSync(real, link);
    const daemon = await holder(run, join(run, "held"));
    await expectKilled(join(link, "run"), daemon);
  });
});

describe("sweep, with a stand-in lsof", () => {
  /**
   * A running `sleep 30`, and an `lsof` first on PATH that lists it for `-t` (the `+D` search)
   * and answers `names(pid)` for any other call (the by-pid one).
   */
  function stand(names: (pid: number) => string): ChildProcess {
    const sleeper = spawn("sleep", ["30"]);
    started.push(sleeper);
    const bin = folder("istack-sweep-bin-");
    writeFileSync(join(bin, "listed"), `${sleeper.pid}\n`);
    writeFileSync(join(bin, "named"), names(sleeper.pid as number));
    const script = `#!/bin/sh\ncase " $* " in *" -t "*) cat "${bin}/listed" ;; *) cat "${bin}/named" ;; esac\n`;
    writeFileSync(join(bin, "lsof"), script);
    chmodSync(join(bin, "lsof"), 0o755);
    process.env.PATH = `${bin}${delimiter}${PATH}`;
    return sleeper;
  }

  it.each([
    ["only outside it", () => "/elsewhere/y"],
    ["only in a folder whose name starts with its name", (run: string) => `${run}x/y`],
  ])("spares a process lsof lists by the folder but names %s", async (_, name) => {
    const run = folder("istack-sweep-run-");
    const bystander = stand((pid) => `p${pid}\nn${name(run)}\n`);
    await expectSpared(run, bystander);
  });

  it.each([
    [
      "named in the folder after thousands of paths",
      "istack-sweep-run-",
      (run: string, pid: number) => {
        const outside = Array.from({ length: 50_000 }, (_, i) => `n/elsewhere/a-long-path/${i}`);
        return [`p${pid}`, ...outside, `n${run}/held`, ""].join("\n");
      },
    ],
    [
      "in a folder whose path lsof escapes (é as \\xc3\\xa9)",
      "istack-sweep-ré-",
      (run: string, pid: number) => `p${pid}\nn${run.replace("é", "\\xc3\\xa9")}/held\n`,
    ],
  ])("kills a process %s", async (_, prefix, names) => {
    const run = folder(prefix);
    const daemon = stand((pid) => names(run, pid));
    await expectKilled(run, daemon);
  });
});
