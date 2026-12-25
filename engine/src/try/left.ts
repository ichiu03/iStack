// Ends whatever a tried pull request's code left running, also what left its process group and hid
// whose child it was. On a Mac each program is asked of by the lock it runs behind, which it can't
// take off: only this copy's lets it write in the copy's own mark and not in the folder that is in
// (`mark` in lock.ts). Elsewhere there is no lock, so it goes by the copy's folder in a program's
// environment, and code that hides that stays.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

/** How long it goes on ending what keeps starting anew. */
const END_MS = 10_000;

/**
 * For `osascript`, a Mac's own program that can call the system's `sandbox_check`: what both questions below
 * share. A copy's programs are those whose lock allows writing in `mark` and not in `folder`. `me` runs behind
 * no such lock, so its answer shows whether the question works here at all.
 *
 * `sandbox_check(pid, operation, filter, ...)` takes the path after a "...", which on Apple's own
 * chips is passed on the stack, behind eight arguments; hence the zeros.
 */
const ASK = `
ObjC.import("Foundation");
const arm = $.NSProcessInfo.processInfo.environment.objectForKey("ARM").js === "1";
const zeros = arm ? [0, 0, 0, 0, 0] : [];
ObjC.bindFunction("sandbox_check", ["int", ["int", "string", "int", ...zeros.map(() => "long"), "string"]]);
const PATH = 1;
const may = (pid, path) => $.sandbox_check(pid, "file-write-data", PATH, ...zeros, path) === 0;
/** Whether it is behind the lock of the copy whose mark this is. */
const isOf = (pid, mark, folder) => may(pid, mark) && !may(pid, folder);
function mayAsk(me, mark, folder) {
  if (!may(Number(me), mark) || !may(Number(me), folder)) throw new Error("it can't ask");
}`;
/**
 * Kills every program of the copy, until none is left or `ms` have passed. Answers those that are left, "?"
 * when programs came and went too fast to look at them all, or nothing.
 */
const SWEEP = `${ASK}
ObjC.bindFunction("proc_listallpids", ["int", ["void *", "int"]]);
ObjC.bindFunction("kill", ["int", ["int", "int"]]);
ObjC.bindFunction("getpgid", ["int", ["int"]]);
function pids() {
  const room = $.NSMutableData.dataWithLength(4 * 20000);
  const found = $.proc_listallpids(room.mutableBytes, 4 * 20000);
  const text = $.NSString.alloc.initWithDataEncoding(
    room.subdataWithRange($.NSMakeRange(0, 4 * found)).base64EncodedDataWithOptions(0), 4).js;
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = [];
  for (let i = 0; i < text.length; i += 4) {
    const [a, b, c, d] = [0, 1, 2, 3].map((n) => Math.max(0, abc.indexOf(text[i + n])));
    const three = (a << 18) | (b << 12) | (c << 6) | d;
    bytes.push(three >> 16, (three >> 8) & 255, three & 255);
  }
  return Array.from({ length: found }, (_, i) =>
    bytes[4 * i] | (bytes[4 * i + 1] << 8) | (bytes[4 * i + 2] << 16) | (bytes[4 * i + 3] << 24));
}
function run([mark, folder, me, ms]) {
  mayAsk(me, mark, folder);
  const end = Date.now() + Number(ms);
  for (;;) {
    let missed = false;
    // The newest first, and each killed as it is found: some start another and end within a moment.
    const ours = pids().filter((pid) => {
      const found = isOf(pid, mark, folder);
      if (found) $.kill(pid, 9);
      else missed ||= pid > 0 && $.getpgid(pid) === -1;
      return found;
    });
    if (!ours.length && !missed) return "";
    if (Date.now() > end) return ours.length ? ours.join(" ") : "?";
    if (!missed) delay(0.05);
  }
}`;

/** Answers "yes" when each of these programs is of the copy. */
const ALL_OF = `${ASK}
function run([mark, folder, me, ...pids]) {
  mayAsk(me, mark, folder);
  return pids.every((pid) => isOf(Number(pid), mark, folder)) ? "yes" : "no";
}`;

/** Asks one of these about the copy of `mark`. */
async function askMac(script: string, mark: string, ...more: (string | number)[]) {
  const args = ["-l", "JavaScript", "-e", script, mark, dirname(mark), process.pid, ...more];
  const { stdout } = await promisify(execFile)("/usr/bin/osascript", args.map(String), {
    env: { ARM: process.arch === "arm64" ? "1" : "0" },
    timeout: 3 * END_MS,
  });
  return stdout.trim();
}

/** The programs, but this one, that have `folder` in their environment or run in it. */
async function namedBy(folder: string): Promise<number[]> {
  const found = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    const about = await readFile(`/proc/${name}/environ`, "utf8").catch(() => "");
    if (about.includes(folder)) found.push(Number(name));
  }
  return found;
}

async function sweepProc(folder: string): Promise<string> {
  const end = Date.now() + END_MS;
  for (;;) {
    const ours = await namedBy(folder);
    if (!ours.length || Date.now() > end) return ours.join(" ");
    for (const pid of ours) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has just ended by itself.
      }
    }
    await sleep(50);
  }
}

/** "sleep (123)" for each of these process ids. */
async function named(pids: string): Promise<string> {
  const args = ["-o", "pid=,comm=", "-p", pids.replaceAll(" ", ",")];
  const { stdout } = await promisify(execFile)("/bin/ps", args).catch(() => ({ stdout: "" }));
  const names = stdout.split("\n").flatMap((line) => {
    const [, pid, path = ""] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    return pid ? [`${path.split("/").at(-1)} (${pid})`] : [];
  });
  return names.length ? names.join(", ") : pids;
}

/**
 * Ends every program still running that the copy of `mark` started. Null once none is left, else in
 * plain words what is.
 */
export async function endLeft(mark: string): Promise<string | null> {
  try {
    const left = await (process.platform === "darwin"
      ? askMac(SWEEP, mark, END_MS)
      : sweepProc(dirname(mark)));
    if (!left) return null;
    if (left !== "?")
      return `what it started is still running and couldn't be ended: ${await named(left)}.`;
  } catch {
    // It couldn't even look: said below.
  }
  return "iStack couldn't make sure that nothing it started is still running.";
}

/** Whether each of these programs was started by the copy of `mark`. */
async function areOf(pids: number[], mark: string): Promise<boolean> {
  if (process.platform === "darwin") return (await askMac(ALL_OF, mark, ...pids)) === "yes";
  const ours = await namedBy(dirname(mark));
  return pids.every((pid) => ours.includes(pid));
}

/** The programs that listen on a port of this machine, by process id, each with its process group. */
async function listeners(port: number): Promise<[pid: number, group: number][]> {
  const args = ["-nP", "-w", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpg"];
  const env = { PATH: "/usr/sbin:/usr/bin" };
  const { stdout } = await promisify(execFile)("lsof", args, { env, timeout: END_MS });
  return [...stdout.matchAll(/^p(\d+)\ng(\d+)$/gm)].map(([, pid, group]) => [
    Number(pid),
    Number(group),
  ]);
}

/**
 * Whether all that listens on a port is of one copy: in the process group of the script that was started in
 * it, or else told by the copy's mark. False too when that can't be found out; lsof shows no other user's programs.
 */
export async function isOurs(port: number, group = 0, mark = ""): Promise<boolean> {
  try {
    const found = await listeners(port);
    const others = found.filter((one) => one[1] !== group).map(([pid]) => pid);
    return found.length > 0 && (!others.length || (await areOf(others, mark)));
  } catch {
    return false;
  }
}
