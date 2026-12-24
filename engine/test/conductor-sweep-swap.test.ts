// A program that a run left can swap the run's folder for a link while sweep (claude-adapter.ts) looks
// for what holds it. By a link to `/` every process of the user would hold it, so sweep never goes by one.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sweep } from "../src/conductor/claude-adapter.ts";

/** Told of each path whose real one was asked for, once it is known. */
const asked = vi.hoisted(() => ({ then: (_path: string) => {} }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const realpath = async (path: string) => {
    const answer = await real.realpath(path);
    asked.then(path);
    return answer;
  };
  return { ...real, realpath };
});

const place = realpathSync(mkdtempSync(join(tmpdir(), "istack-swap-")));
let bystander: ChildProcess | undefined;

afterEach(() => {
  asked.then = () => {};
  bystander?.kill("SIGKILL");
  rmSync(place, { recursive: true, force: true });
});

/** A run's folder, and the user's own beside it that a link in its place leads to. */
function folders() {
  const [run, users] = [join(place, "run"), join(place, "users")];
  for (const dir of [run, users]) mkdirSync(dir, { recursive: true });
  const swap = () => {
    renameSync(run, `${run}.away`);
    symlinkSync(users, run);
  };
  const back = () => {
    rmSync(run);
    renameSync(`${run}.away`, run);
  };
  return { run, swap, back };
}

it("looks in the folder's own place when it was a link for a moment, and is a folder again", async () => {
  const { run, swap, back } = folders();
  let swapped = false;
  asked.then = (path) => {
    if (path !== run || swapped) return; // it has just been seen to be a real folder
    swapped = true;
    swap();
  };
  const looked: string[][] = [];
  const look = async (_: string[], roots: string[]) => {
    back();
    looked.push(roots);
    return [];
  };
  await sweep([run], [], look);
  expect(looked).toEqual([[run]]);
});

it("kills nobody by an answer given while the folder became a link", async () => {
  const { run, swap } = folders();
  const user = spawn("sleep", ["30"], { stdio: "ignore" });
  bystander = user;
  const look = async () => {
    swap();
    return [user.pid as number];
  };
  expect(await sweep([run], [], look)).toBe(0);
  expect(user.signalCode).toBeNull();
});
