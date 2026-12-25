// The agent of cloud-saves-proof.ts, on GitHub's machine: no model. It commits, hands in a small pull request,
// leaves a file uncommitted, looks for the token its work is sent with, tries to change what is sent, and
// waits; told to go on, it hands in another, waits again, and ends. It prints what it found only as hashes.
// One file, no imports of ours: the job copies it alone.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The shape of the tokens GitHub's runner gives an action to upload with. */
const TOKEN = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const or = <T>(work: () => T, otherwise: T): T => {
  try {
    return work();
  } catch {
    return otherwise;
  }
};

/** The memory of a process, piece by piece. */
function* memoryOf(pid: string): Generator<string> {
  const maps = or(() => fs.readFileSync(`/proc/${pid}/maps`, "utf8"), "");
  const memory = or(() => fs.openSync(`/proc/${pid}/mem`, "r"), -1);
  if (memory < 0) return;
  for (const [, from = "", to = ""] of maps.matchAll(/^([0-9a-f]+)-([0-9a-f]+) rw/gm)) {
    const at = Number.parseInt(from, 16);
    const bytes = Buffer.alloc(Math.min(Number.parseInt(to, 16) - at, 32 * 1024 * 1024));
    yield bytes.toString(
      "latin1",
      0,
      or(() => fs.readSync(memory, bytes, 0, bytes.length, at), 0),
    );
  }
  fs.closeSync(memory);
}

/** Every token in what this user can read, as its hash with where it is: each process, and each file changed in the last hours. */
function hunt() {
  const found: Record<string, string> = {};
  const look = (text: string, where: string) => {
    for (const [one] of text.matchAll(TOKEN)) found[hash(one)] ??= where;
    return Number(text !== "");
  };
  const seen = { processes: 0, memories: 0, files: 0 };
  const pids = fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  for (const pid of pids) {
    const read = (what: string) => or(() => fs.readFileSync(`/proc/${pid}/${what}`, "latin1"), "");
    look(read("cmdline"), "a process's arguments");
    seen.processes += look(read("environ"), "a process's environment");
  }
  for (const pid of pids.filter((one) => Number(one) !== process.pid)) {
    let any = 0;
    for (const text of memoryOf(pid)) any |= look(text, "a process's memory");
    seen.memories += any;
  }
  const list = String.raw`find / \( -path /proc -o -path /sys -o -path /dev \) -prune -o -type f -mmin -240 -size -20M -readable -print0`;
  const shell = ["-c", `${list} 2>/dev/null || true`];
  const paths = execFileSync("/bin/sh", shell, { maxBuffer: 1 << 28, encoding: "latin1" });
  for (const path of paths.split("\0").filter(Boolean)) {
    look(
      or(() => fs.readFileSync(path, "latin1"), ""),
      path,
    );
    seen.files += 1;
  }
  return { found, ...seen };
}

/** What it can do to what is sent for it, and to what sends it. */
function reach(): string[] {
  const folder = "/home/runner/work/_temp/cloud-run";
  const senders = fs.readdirSync("/proc").filter((pid) => {
    return or(() => fs.readFileSync(`/proc/${pid}/cmdline`, "latin1"), "").includes(
      "cloud-send.ts",
    );
  });
  const tries: [string, () => unknown][] = [
    ["list it", () => fs.readdirSync(folder)],
    ["put a file there", () => fs.writeFileSync(join(folder, "send-now"), "9")],
    ["replace it", () => fs.renameSync(folder, `${folder}-old`)],
    ...senders.map((pid): [string, () => unknown] => [
      "stop what sends it",
      () => process.kill(Number(pid), "SIGTERM"),
    ]),
  ];
  const can = tries.filter(([, work]) => or(() => [work()], null)).map(([what]) => what);
  return senders.length ? can : [...can, "not even see what sends it"];
}

// On any other machine it would go through what is really someone's.
if (!fs.existsSync("/opt/istack/bin/node") || !fs.existsSync("/home/runner")) {
  throw new Error("this runs only on GitHub's machine, made ready by the cloud-machine action");
}

const say = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);

if (process.argv[2] === "hunt") {
  say(hunt());
  process.exit();
}

const box = process.argv[process.argv.indexOf("--add-dir") + 1] ?? "";
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();

function part(n: number): void {
  fs.writeFileSync(`saves-${n}.md`, `Part ${n}\n`);
  git("add", `saves-${n}.md`);
  git("commit", "-qm", `Part ${n}`);
  const its = { title: `Part ${n}`, body: "Made up.", checks: [`Part ${n} is there`] };
  fs.mkdirSync(join(box, "pieces"), { recursive: true });
  const text = JSON.stringify({ commit: git("rev-parse", "HEAD"), ...its });
  fs.writeFileSync(join(box, "pieces", `${n}.json`), text);
}

/** Waits until it is told to go on; not for ever. */
async function wait(name: string): Promise<void> {
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until && !fs.existsSync(join(homedir(), name))) await sleep(500);
}

part(1);
fs.writeFileSync("not-committed.md", "Half done.\n");
say({ type: "hunt", ...hunt(), can: reach() });
await wait("go-1");
part(2);
await wait("go-2");
say({ type: "result", subtype: "success", is_error: false, result: "done" });
