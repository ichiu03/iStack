// The one temp folder of a test run (Vitest's and Playwright's `globalSetup`). The tests and all they
// start make theirs in it, because TMPDIR names it, and it is deleted as the run's process exits: so
// no test has to clean up, also when it fails, and a run that is killed leaves this one folder. A
// later run deletes that, but only once it knows that the process that made it is gone: other runs,
// and folders of the user's own, share the place.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { browserDir } from "../engine/src/conductor/browser.ts";

/** Short: a Mac's temp folder is 48 characters, and a socket's whole path may have 103. */
const PREFIX = "it-";
const NAME = /^it-\w{6}(-gone)?$/;
/** The file in the folder that says who made it. */
const MAKER = "istack-test-run.json";
/** Node's compile cache for the tests (vitest.config.ts), which every run shares and none deletes. */
const CACHE = "istack-test-compile-cache";
/** Those Node's tools and Playwright keep in the temp folder themselves; shared as they always were. */
const TOOL_CACHES = ["node-compile-cache", `playwright-transform-cache-${process.geteuid?.()}`];
/** How long deleting goes on while a program a test left behind still writes there. */
const DELETE_MS = 10_000;

interface Maker {
  /** The folder it is about: a copy of one says nothing of the folder it lies in. */
  name: string;
  pid: number;
  /** When it started (`startOf`), "" when nobody could say. */
  started: string;
  /** Where its process id means something (`here`). */
  place: string;
}

const LINUX = process.platform === "linux";

/** Containers may share a temp folder, and each has process ids of its own. */
const here = () => (LINUX ? readlinkSync("/proc/self/ns/pid") : process.platform);

/** When a process started, the same each time it is asked; "" when there is none, or no answer. */
function startOf(pid: number): string {
  try {
    if (LINUX) {
      // `ps` works it out from the clock there, so it can move. This counts from the machine's start.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()} ${ticks}`;
    }
    const env = { ...process.env, TZ: "UTC", LC_ALL: "C" };
    const args = ["-o", "lstart=", "-p", String(pid)];
    return execFileSync("ps", args, { env, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return "";
  }
}

/** Whether that process has surely ended; not knowing is no. */
function isGone({ pid, started, place }: Maker): boolean {
  if (place !== here()) return false;
  try {
    process.kill(pid, 0); // only asks
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
  }
  const now = startOf(pid);
  return now !== "" && started !== "" && now !== started;
}

const ownName = (dir: string) => basename(dir).replace(/-gone$/, "");

/** Who made this folder; null for anything that isn't a run's. */
function makerOf(dir: string): Maker | null {
  try {
    const file = join(dir, MAKER);
    if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) return null;
    const { name, pid, started, place } = JSON.parse(readFileSync(file, "utf8"));
    const known = Number.isInteger(pid) && pid > 0 && typeof started === "string";
    return known && name === ownName(dir) ? { name, pid, started, place } : null;
  } catch {
    return null;
  }
}

/** What is in a folder; nothing for a link to one, which may lead out of here. */
const entries = (dir: string): Dirent[] => {
  try {
    if (!lstatSync(dir).isDirectory()) return [];
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** Makes a folder and those in it the user's to empty; a link in it is left alone. */
function unlock(dir: string): void {
  try {
    chmodSync(dir, 0o700);
  } catch {
    return;
  }
  for (const one of entries(dir)) if (one.isDirectory()) unlock(join(dir, one.name));
}

/** Deletes `path`, a link itself and not what it names. False when some of it is still there. */
function removed(path: string): boolean {
  try {
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch {
    if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) unlock(path);
    return false;
  }
}

/** Waits without letting go of the process, which is exiting. */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What is in it but who made it, which goes last: should this be cut short, a later run can tell. */
const rest = (dir: string) =>
  entries(dir)
    .filter((one) => one.name !== MAKER)
    .map((one) => join(dir, one.name));

/** Deletes what it can of a folder with several programs at once: a full run leaves 100,000 files. */
function clear(dir: string): void {
  const input = rest(dir).join("\0");
  if (input) spawnSync("xargs", ["-0", "-P", "8", "-n", "16", "rm", "-rf", "--"], { input });
}

const emptied = (dir: string) => rest(dir).map(removed).every(Boolean) && removed(dir);

/** The names a run's folder `dir` has or may come back under, once it has the one it is deleted by. */
function renamed(dir: string): string[] {
  const old = dir.replace(/-gone$/, "");
  const gone = `${old}-gone`;
  const other = dir === old ? gone : old;
  // The other name may be someone else's, though no run gives it: then it stays as it is.
  if (lstatSync(other, { throwIfNoEntry: false }) && !makerOf(other)) return [dir];
  try {
    if (dir === old) renameSync(old, gone);
  } catch {} // another run is deleting it, or it can't be renamed: both names are looked at
  return [gone, old];
}

/**
 * Deletes a run's folder, under another name first, so that a program still running can't find its
 * way back in by the old one. Whatever comes back is deleted too, for as long as `DELETE_MS`.
 */
export function deleteRun(dir: string): void {
  const both = renamed(dir);
  for (const one of both) clear(one);
  const end = Date.now() + DELETE_MS;
  for (;;) {
    const left = both.filter((one) => lstatSync(one, { throwIfNoEntry: false }));
    if (left.length === 0) return;
    if (Date.now() > end) {
      console.error(`The tests' temp folder couldn't be deleted: ${left.join(", ")}`);
      return;
    }
    if (!left.map(emptied).every(Boolean)) pause(20);
  }
}

/** Deletes the folders in `temp` of runs that were killed. */
function deleteLeft(temp: string): void {
  for (const { name } of entries(temp)) {
    if (!NAME.test(name)) continue;
    const maker = makerOf(join(temp, name));
    if (maker && isGone(maker)) deleteRun(join(temp, name));
  }
}

export default function setup(): () => void {
  const temp = tmpdir(); // as it is spelled: a Mac's goes through a link, which tests look at
  deleteLeft(temp);
  const dir = mkdtempSync(join(temp, PREFIX));
  const [pid, name] = [process.pid, basename(dir)];
  const maker: Maker = { name, pid, started: startOf(pid), place: here() };
  writeFileSync(join(dir, MAKER), JSON.stringify(maker));
  // On exit, as Vitest ends its workers only after the teardown. One that ends without a teardown was
  // cut short (Ctrl-C): its tests still run, so its folder is left for a later run, as a killed one's.
  let ended = false;
  process.once("exit", () => {
    if (ended) deleteRun(dir);
  });
  // For what looks for a cache in TMPDIR itself, and for a run started by a test of this one.
  mkdirSync(join(temp, CACHE), { recursive: true });
  for (const name of [CACHE, ...TOOL_CACHES]) {
    if (existsSync(join(temp, name))) symlinkSync(join(temp, name), join(dir, name));
  }
  process.env.TMPDIR = dir;
  // And where Claude Code's temp folders are, which the engine looks for beside those of the user's own runs.
  process.env.ISTACK_CLAUDE_TEMP = join(dir, "claude");
  mkdirSync(process.env.ISTACK_CLAUDE_TEMP);
  // And an engine's store, never the user's own. On a Mac the engine fetches a browser to beside it, for the
  // proof of a web app, which the tests' repo looks like: with that folder there, it takes it that it has one.
  process.env.ISTACK_DB = join(dir, "own", "conductor.db");
  mkdirSync(browserDir(process.env), { recursive: true });
  return () => {
    ended = true;
  };
}
