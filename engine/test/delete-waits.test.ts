// The program that deletes (delete-child.ts) waits a while for the next folder, as a run has several to
// delete (delete.ts): one is started for all that come one after the other, and no engine waits for it.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remove } from "../src/conductor/delete.ts";

vi.mock("node:child_process", { spy: true });

let own: string;
beforeEach(async () => {
  own = await realpath(await mkdtemp(join(tmpdir(), "waits-")));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(spawn).mockClear();
});
afterEach(async () => {
  await ended();
  vi.useRealTimers();
  await rm(own, { recursive: true, force: true });
});

const started = () => vi.mocked(spawn).mock.results.map((one) => one.value as ChildProcess);
const isOver = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
/** All that were started have ended, as their wait is over. */
async function ended() {
  const left = started().filter((child) => child.pid && !isOver(child));
  const over = left.map((child) => once(child, "close"));
  vi.advanceTimersByTime(3000);
  await Promise.all(over);
}

/** A folder with a file in it. */
async function folder(name: string): Promise<string> {
  const at = join(own, name);
  await mkdir(join(at, "src"), { recursive: true });
  await writeFile(join(at, "src/a.ts"), "a");
  return at;
}
const gone = async (name: string) => remove(await folder(name), { in: own });

describe("the program that deletes", () => {
  it("is started once for folders that go one after the other, and ends when no more come", async () => {
    await gone("one");
    vi.advanceTimersByTime(2000);
    await gone("two");
    vi.advanceTimersByTime(2000); // counted anew from the last one
    await gone("three");
    const [child, ...more] = started() as [ChildProcess];
    expect([more, existsSync(join(own, "three"))]).toEqual([[], false]);
    await ended();
    expect(child.exitCode).toBe(0);
    await gone("four");
    expect(started()).toHaveLength(2);
  });

  it("is another for a folder that goes at the same time", async () => {
    await Promise.all(["one", "two"].map(gone));
    expect(started()).toHaveLength(2);
    expect(["one", "two"].map((name) => existsSync(join(own, name)))).toEqual([false, false]);
  });

  it("is started anew when it was stopped as it waited", async () => {
    await gone("one");
    const [child] = started() as [ChildProcess];
    const over = once(child, "close");
    child.kill("SIGKILL");
    await over;
    await gone("two");
    expect([started().length, existsSync(join(own, "two"))]).toEqual([2, false]);
  });

  it("keeps no engine running while it waits", async () => {
    const [at, file] = [
      await folder("one"),
      join(import.meta.dirname, "../src/conductor/delete.ts"),
    ];
    const run = `const { remove } = await import(${JSON.stringify(file)});
      const held = () => process.getActiveResourcesInfo().filter((one) => !one.startsWith("FS")).toSorted();
      const before = held();
      await remove(${JSON.stringify(at)}, { in: ${JSON.stringify(own)} });
      console.log(JSON.stringify([before, held()]));`;
    const args = ["--input-type=module", "-e", run];
    const { stdout } = await promisify(execFile)(process.execPath, args);
    const [before, after] = JSON.parse(stdout);
    expect(after).toEqual(before);
    expect(existsSync(at)).toBe(false);
  });

  it("isn't one that waits when it would be another program now, and is told of when it can't start", async () => {
    await gone("one");
    vi.useRealTimers(); // it is tried again a few times
    const node = join(own, "node");
    await writeFile(node, "no program\n");
    await chmod(node, 0o600);
    const real = process.execPath;
    process.execPath = node;
    await expect(gone("two")).rejects.toThrow(/^couldn't delete .*two.*: spawn .* EACCES$/);
    process.execPath = real;
    const [waits] = started() as [ChildProcess];
    const over = once(waits, "close");
    waits.stdin?.end();
    await over;
  });
});
