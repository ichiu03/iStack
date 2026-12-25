// A pretend `caffeinate`, macOS's program that keeps a Mac awake: it notes how it was started, and like
// the real one ends when it is told to, or with the process it is given (`-w`).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const SCRIPT = `#!/bin/sh
echo "$$ $*" >> "$0.log"
while kill -0 "$3" 2>/dev/null; do sleep 0.2; done
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What `look` gives once it gives something; fails after ten seconds. */
async function once<T>(what: string, look: () => Promise<T | null>): Promise<T> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const found = await look();
    if (found !== null) return found;
    await wait(20);
  }
  throw new Error(`waited too long for ${what}`);
}

/** Puts one in the folder `bin`, and tells what was started with it. */
export async function fakeCaffeinate(bin: string) {
  await mkdir(bin, { recursive: true });
  const command = join(bin, "caffeinate");
  await writeFile(command, SCRIPT, { mode: 0o755 });
  /** Each time it was started: its process id, and what it was told. */
  const starts = async () => {
    const log = await readFile(`${command}.log`, "utf8").catch(() => "");
    return log
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [pid = "", ...told] = line.split(" ");
        return { pid: Number(pid), told: told.join(" ") };
      });
  };
  return {
    ...{ command, starts },
    /** The one that runs now, once it has said so. */
    running: () =>
      once("a caffeinate to run", async () => {
        const last = (await starts()).at(-1);
        return last && alive(last.pid) ? last : null;
      }),
    /** Waits until this one is gone. */
    gone: (pid: number) => once(`caffeinate ${pid} to end`, async () => (alive(pid) ? null : true)),
  };
}
