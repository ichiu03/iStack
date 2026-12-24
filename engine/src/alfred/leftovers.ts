// What an engine that died left of Alfred's work: the processes it had started, and its temp folder,
// which can hold a private repo's files. The folder's name is random and its own, so a process with
// that name in its arguments (claude, git and the script all have it) is one of his.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { descendants, signal } from "../conductor/claude-adapter.ts";
import { remove } from "../conductor/delete.ts";

const NAME = /^istack-alfred-[0-9a-f-]{36}$/;

/** A temp folder's path for a new piece of work; not made yet. */
export async function newFolder(): Promise<string> {
  // The real path: claude names its folders that way, behind /var → /private/var on macOS.
  return join(await realpath(tmpdir()), `istack-alfred-${randomUUID()}`);
}

/** Removes a folder of his; retried, as something just killed may still be writing there. */
export const removeFolder = (dir: string) => remove(dir, { in: dirname(dir) });

/** Removes everything in a folder of his but `name`. */
export async function keepOnly(dir: string, name: string): Promise<void> {
  const others = (await readdir(dir)).filter((one) => one !== name);
  await Promise.all(others.map((one) => removeFolder(join(dir, one))));
}

/** Stops every process that has `dir` in its arguments, with all it started, then removes `dir`. */
export async function clearFolder(dir: string): Promise<void> {
  if (!NAME.test(basename(dir)) || dirname(dir) !== (await realpath(tmpdir()))) {
    throw new Error(`not a temp folder of Alfred's: ${dir}`);
  }
  // Every argument in full: claude's hold his rules.
  const args = ["-A", "-ww", "-o", "pid=", "-o", "command="];
  const { stdout } = await promisify(execFile)("ps", args, { maxBuffer: 64 * 1024 * 1024 });
  const left = stdout.split("\n").filter((line) => line.includes(basename(dir)));
  const pids = left.map((line) => Number.parseInt(line, 10)).filter((pid) => pid > 1);
  const all = [...pids, ...(await Promise.all(pids.map(descendants))).flat()];
  signal(all, "SIGKILL", all);
  await removeFolder(dir);
}
