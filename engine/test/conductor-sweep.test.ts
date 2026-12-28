// sweep (claude-adapter.ts) kills what a run left holding its folders, and nothing else. On Linux it
// goes by /proc, never by lsof, which can abort the user's running Node programs (holders.ts). `lsof +D`
// matches open files by device and inode: a file deleted in a run's folder can hand its inode to
// another process's new file, which lsof then lists. sweep asks lsof again by pid for the paths
// each listed process has open, and kills only one with a path in a folder.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { atWork, claudesAtWork } from "../src/conductor/at-work.ts";
import { sweep } from "../src/conductor/claude-adapter.ts";
import { holders, lsofHolders } from "../src/conductor/holders.ts";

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

/** Sweeps `run`, which kills `daemon` and nothing else. */
async function expectKilled(run: string, daemon: ChildProcess, look = holders): Promise<void> {
  const exit = once(daemon, "exit");
  expect(await sweep([run], [], look)).toBe(1);
  expect(await exit).toEqual([null, "SIGKILL"]);
}

/** Sweeps `run`, which kills nothing: `bystander` still runs. */
async function expectSpared(run: string, bystander: ChildProcess, look = holders): Promise<void> {
  expect(await sweep([run], [], look)).toBe(0);
  expect(bystander.exitCode).toBeNull();
  expect(bystander.signalCode).toBeNull();
}

describe("sweep, by what this machine says", () => {
  // Linux only: macOS's lsof names a hard-linked file by whichever link it looked up last, so
  // after `+D` it names the bystander's file by the folder's link, and nothing can tell them
  // apart. The stand-in below covers this on both.
  it.runIf(process.platform === "linux")(
    "spares a process with only an inode that it shares with a file in the folder",
    async () => {
      const run = folder("istack-sweep-run-");
      const elsewhere = folder("istack-sweep-elsewhere-");
      writeFileSync(join(run, "x"), "x");
      linkSync(join(run, "x"), join(elsewhere, "y"));
      const bystander = await holder(elsewhere, join(elsewhere, "y"));
      expect(statSync(join(elsewhere, "y")).ino).toBe(statSync(join(run, "x")).ino); // as a reused one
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

describe("sweep, beside another run's claude", () => {
  it("spares it while it is at work, though it holds the folder", async () => {
    const run = folder("run-");
    writeFileSync(join(run, "file"), "");
    const claude = atWork(await holder(tmpdir(), join(run, "file")));
    await expectSpared(run, claude);
    expect(claudesAtWork()).toContain(claude.pid);
    const exit = once(claude, "exit");
    claude.kill("SIGKILL");
    await exit;
    expect(claudesAtWork()).not.toContain(claude.pid);
  });

  it("spares what it started, and kills what the run left there all the same", async () => {
    const run = folder("run-");
    writeFileSync(join(run, "file"), "");
    // The shell stays, holding nothing in the folder: what it started does.
    const child = spawn(
      "sh",
      ["-c", '(exec 3<"$1"; echo $$; exec sleep 30); true', "sh", join(run, "file")],
      {
        cwd: tmpdir(),
        stdio: ["ignore", "pipe", "inherit"],
        detached: true,
      },
    );
    atWork(child);
    started.push(child);
    await once(child.stdout as NodeJS.ReadableStream, "data");
    await expectSpared(run, child);
    await expectKilled(run, await holder(tmpdir(), join(run, "file")));
    expect(child.exitCode).toBeNull();
    process.kill(-(child.pid as number), "SIGKILL");
  });
});

describe("sweep of a run whose own claude hasn't ended", () => {
  it("kills it and what it started, which dropped its environment and holds the folder", async () => {
    const run = folder("run-");
    writeFileSync(join(run, "file"), "");
    const holds = `require("node:child_process").spawn("sh", ["-c", 'exec 3<"$1"; echo $$; exec sleep 30', "sh", ${JSON.stringify(join(run, "file"))}], { env: { PATH: process.env.PATH }, detached: true, stdio: ["ignore", "inherit", "inherit"] })`;
    const claude = atWork(
      spawn(process.execPath, ["-e", holds], {
        cwd: tmpdir(),
        env: { PATH, CLAUDE_CODE_TMPDIR: run },
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
    started.push(claude);
    const exit = once(claude, "exit");
    const [below] = await once(claude.stdout as NodeJS.ReadableStream, "data");
    // Its claude goes first, and what it started is found by what it holds.
    expect(await sweep([run])).toBe(2);
    expect(await exit).toEqual([null, "SIGKILL"]);
    await vi.waitFor(() => expect(isAlive(Number(below))).toBe(false));
  });
});

describe.runIf(process.platform === "linux")("sweep on Linux", () => {
  /** An `lsof` first on PATH that finds nothing; answers whether anyone has started it. */
  function watchedLsof(): () => boolean {
    const bin = folder("istack-sweep-bin-");
    writeFileSync(join(bin, "lsof"), `#!/bin/sh\n: > "${bin}/started"\nexit 1\n`);
    chmodSync(join(bin, "lsof"), 0o755);
    process.env.PATH = `${bin}${delimiter}${PATH}`;
    return () => existsSync(join(bin, "started"));
  }

  /** Starts a program that is ready once it says so. */
  async function ready(...[command, args, options]: Parameters<typeof spawn>) {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"], ...options });
    started.push(child);
    await once(child.stdout as NodeJS.ReadableStream, "data");
    return child;
  }

  const SAYS = ["-c", "echo ready; kill -STOP $$"];
  const LISTENS = `require("node:net").createServer().listen(process.argv[1], () => console.log("ready"))`;

  /** A library that this process has in memory, so that any program here can load it. */
  const library = () =>
    readFileSync("/proc/self/maps", "utf8").match(/\/\S*\/libm[.-]\S*/)?.[0] as string;

  // lsof reads /proc/<pid>/fdinfo of all the user's processes, and a Node program among them may abort.
  it.each<[string, (run: string) => Promise<ChildProcess>]>([
    ["holds a file there", (run) => holder(tmpdir(), join(run, "held"))],
    ["held a file there that is deleted", (run) => holder(tmpdir(), join(run, "held"), 'rm "$1";')],
    ["runs there", (run) => ready("sh", SAYS, { cwd: run })],
    [
      "is a program of the folder's",
      (run) => {
        copyFileSync("/bin/sh", join(run, "sh"));
        return ready(join(run, "sh"), SAYS, { cwd: tmpdir() });
      },
    ],
    [
      "has a library of the folder's in memory",
      (run) => {
        copyFileSync(library(), join(run, "library.so"));
        const env = { ...process.env, LD_PRELOAD: join(run, "library.so") };
        return ready("sh", SAYS, { cwd: tmpdir(), env });
      },
    ],
    [
      "listens on a socket there",
      (run) => ready(process.execPath, ["-e", LISTENS, join(run, "s")], { cwd: tmpdir() }),
    ],
  ])("kills a process that %s, without ever starting lsof", async (_, start) => {
    const run = folder("istack-sweep-ré-");
    writeFileSync(join(run, "held"), "x");
    const daemon = await start(run);
    const lsofStarted = watchedLsof();
    await expectKilled(run, daemon);
    expect(lsofStarted()).toBe(false);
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
    await expectSpared(run, bystander, lsofHolders);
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
    await expectKilled(run, daemon, lsofHolders);
  });
});
