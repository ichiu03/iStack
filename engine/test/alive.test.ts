// isAlive (test-support/alive.ts): the check tests use to see that a process they stopped is gone.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive } from "../../test-support/alive.ts";

let parent: ChildProcess | undefined;

afterEach(() => {
  parent?.kill("SIGKILL");
});

/** Field `n` (1-based, the pid being 1) of `/proc/<pid>/stat`; the command name may hold `)`. */
const stat = (pid: number, n: number) => {
  const text = readFileSync(`/proc/${pid}/stat`, "utf8");
  if (n === 2) return text.slice(text.indexOf("(") + 1, text.lastIndexOf(")"));
  return text.slice(text.lastIndexOf(")") + 2).split(" ")[n - 3];
};

/**
 * A `sleep 30` with one zombie child. sh starts a child that waits for a line on fd 3, prints its
 * pid, then becomes `sleep 30`, which never collects a child. Only once it has does the line go,
 * so the child ends under a parent that leaves it a zombie.
 */
async function zombieUnderSleep(): Promise<{ parent: ChildProcess; zombie: number }> {
  const sh = spawn("sh", ["-c", "(read -r go <&3) & echo $!; exec sleep 30"], {
    stdio: ["ignore", "pipe", "inherit", "pipe"],
  });
  parent = sh;
  const [line] = (await once(sh.stdout as NodeJS.ReadableStream, "data")) as [Buffer];
  const zombie = Number(String(line).trim());
  await expect.poll(() => stat(sh.pid as number, 2)).toBe("sleep");
  (sh.stdio[3] as NodeJS.WritableStream).write("go\n");
  await expect.poll(() => stat(zombie, 3)).toBe("Z");
  return { parent: sh, zombie };
}

describe("isAlive", () => {
  it("counts a running process as alive, and one that has ended as dead", async () => {
    const child = spawn("sleep", ["30"]);
    parent = child;
    expect(isAlive(child.pid as number)).toBe(true);
    child.kill("SIGKILL");
    await once(child, "exit"); // node has collected it
    expect(isAlive(child.pid as number)).toBe(false);
  });

  it.runIf(process.platform === "linux")("counts a zombie as dead", async () => {
    const { parent, zombie } = await zombieUnderSleep();
    expect(stat(zombie, 4)).toBe(String(parent.pid)); // a zombie of the running sleep
    expect(() => process.kill(zombie, 0)).not.toThrow(); // what the signal check alone would see
    expect(isAlive(zombie)).toBe(false);
    expect(isAlive(parent.pid as number)).toBe(true); // its parent, running
  });
});
