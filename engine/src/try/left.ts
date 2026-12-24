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
 * For `osascript`, a Mac's own program that can call the system's `sandbox_check`: kills every program
 * whose lock allows writing in `mark` and not in `folder`, until none is left or `ms` have passed.
 * Answers those that are left, "?" when programs came and went too fast to look at them all, or
 * nothing. `me` runs behind no such lock, so its answer shows whether the question works here at all.
 *
 * `sandbox_check(pid, operation, filter, ...)` takes the path after a "...", which on Apple's own
 * chips is passed on the stack, behind eight arguments; hence the zeros.
 */
const SWEEP = `
ObjC.import("Foundation");
const arm = $.NSProcessInfo.processInfo.environment.objectForKey("ARM").js === "1";
const zeros = arm ? [0, 0, 0, 0, 0] : [];
ObjC.bindFunction("sandbox_check", ["int", ["int", "string", "int", ...zeros.map(() => "long"), "string"]]);
ObjC.bindFunction("proc_listallpids", ["int", ["void *", "int"]]);
ObjC.bindFunction("kill", ["int", ["int", "int"]]);
ObjC.bindFunction("getpgid", ["int", ["int"]]);
const PATH = 1;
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
  const may = (pid, path) => $.sandbox_check(pid, "file-write-data", PATH, ...zeros, path) === 0;
  if (!may(Number(me), mark) || !may(Number(me), folder)) throw new Error("it can't ask");
  const end = Date.now() + Number(ms);
  for (;;) {
    let missed = false;
    // The newest first, and each killed as it is found: some start another and end within a moment.
    const ours = pids().filter((pid) => {
      const found = may(pid, mark) && !may(pid, folder);
      if (found) $.kill(pid, 9);
      else missed ||= pid > 0 && $.getpgid(pid) === -1;
      return found;
    });
    if (!ours.length && !missed) return "";
    if (Date.now() > end) return ours.length ? ours.join(" ") : "?";
    if (!missed) delay(0.05);
  }
}`;

async function sweepMac(mark: string): Promise<string> {
  const args = ["-l", "JavaScript", "-e", SWEEP, mark, dirname(mark), String(process.pid)];
  const { stdout } = await promisify(execFile)("/usr/bin/osascript", [...args, String(END_MS)], {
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
    const left = await (process.platform === "darwin" ? sweepMac(mark) : sweepProc(dirname(mark)));
    if (!left) return null;
    if (left !== "?")
      return `what it started is still running and couldn't be ended: ${await named(left)}.`;
  } catch {
    // It couldn't even look: said below.
  }
  return "iStack couldn't make sure that nothing it started is still running.";
}
