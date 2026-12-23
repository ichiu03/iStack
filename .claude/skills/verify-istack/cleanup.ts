// Closes one run: its window, engine and temp folder, and nothing else. Its evidence stays.
// node cleanup.ts <run>
import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { engineOf, hostRuns, readRun, said } from "./run-files.ts";

const run = readRun(process.argv[2]);

/** Processes with the run's own temp folder among their arguments: its window and pretend agents. */
const ours = () =>
  said("ps", "-axww", "-o", "pid=,command=")
    .split("\n")
    .filter((line) => line.includes(run.temp))
    .map((line) => Number.parseInt(line, 10))
    .filter((pid) => pid !== process.pid);
const left = () => [...ours(), ...[engineOf(run)].filter((pid) => pid !== null)];

function kill(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(pid, signal);
  } catch {
    // Gone since it was listed.
  }
}

/** Waits up to `seconds` for `gone`. */
async function until(gone: () => boolean, seconds: number): Promise<boolean> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await setTimeout(200)) {
    if (gone()) return true;
  }
  return gone();
}

if (hostRuns(run)) kill(run.host, "SIGTERM"); // it closes the engine, then the window
await until(() => !hostRuns(run), 40);
for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  if (left().length === 0) break;
  for (const pid of left()) kill(pid, signal);
  await until(() => left().length === 0, 5);
}
const stuck = [...left(), ...(hostRuns(run) ? [run.host] : [])];
if (stuck.length === 0) await rm(run.temp, { recursive: true, force: true });

const kept = existsSync(run.evidence) ? readdirSync(run.evidence) : [];
console.log(`processes left  ${stuck.join(", ") || "none"}`);
console.log(`temp folder     ${existsSync(run.temp) ? "still there" : "removed"}`);
console.log(`evidence        ${run.evidence} (${kept.length} files)`);
if (stuck.length || kept.length === 0) process.exitCode = 1;
