// A delete (removeAll, engine/src/conductor/delete.ts) of a folder that a program still running may
// change: one that swaps a folder in it for a link must not have the engine delete what is behind it.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { removeAll } from "../src/conductor/delete.ts";
import { discard } from "../src/conductor/isolation.ts";

const FILES = 1500;
/** Deletes a folder, and what was left of an earlier delete of it. */
const dropTree = (dir: string) => removeAll(dir, { in: dirname(dir) });
let swapper: ChildProcess | undefined;
afterEach(() => void swapper?.kill("SIGKILL"));

/** In each of `folders`, once the first file goes, puts a link to `mine` in the folder's place. */
const SWAPS = `const { existsSync, renameSync, symlinkSync } = require("node:fs");
const [, mine, ...folders] = process.argv;
console.log("up");
for (let left = folders; left.length; )
  left = left.filter((folder) => {
    try {
      if (!existsSync(folder)) return false;
      if (existsSync(folder + "/0")) return true;
      renameSync(folder, folder + "-was");
      symlinkSync(mine, folder);
    } catch {}
    return false;
  });
`;

/** A folder with a program at work in it, and the user's own, with files of the same names. */
async function attacked(dir: string) {
  const mine = await mkdtemp(join(tmpdir(), "istack-mine-"));
  const folders = ["a", "b", "c", "d"].map((name) => join(dir, "work", name));
  for (const folder of [mine, ...folders]) {
    await mkdir(folder, { recursive: true });
    await Promise.all(
      Array.from({ length: FILES }, (_, at) => writeFile(join(folder, String(at)), "")),
    );
  }
  swapper = spawn(process.execPath, ["-e", SWAPS, mine, ...folders], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(swapper.stdout as NodeJS.ReadableStream, "data");
  return mine;
}

const folder = () => mkdtemp(join(tmpdir(), "istack-drop-"));

it("a program still in the folder can't have the engine delete the user's files", async () => {
  const dir = join(await folder(), "room");
  const mine = await attacked(dir);
  const said = await dropTree(dir).catch(({ message }: Error) => message);
  expect((await readdir(mine)).length).toBe(FILES);
  expect([said, existsSync(dir)]).toEqual([undefined, false]);
});

/** Goes on putting new files where each of `folders` is, for as long as there is a folder there. */
const FILLS = `const { writeFileSync } = require("node:fs");
const [, ...folders] = process.argv;
console.log("up");
for (let at = 0; ; at++)
  for (const folder of folders)
    try {
      writeFileSync(folder + "/more-" + at, "");
    } catch {}
`;

it("a program that goes on filling it can't keep it from going", async () => {
  const dir = join(await folder(), "room");
  const folders = ["a", "b", "c", "d"].map((name) => join(dir, "work", name));
  for (const one of folders) await mkdir(one, { recursive: true });
  swapper = spawn(process.execPath, ["-e", FILLS, ...folders], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(swapper.stdout as NodeJS.ReadableStream, "data");
  const said = await dropTree(dir).catch(({ message }: Error) => message);
  expect([said, await readdir(dirname(dir))]).toEqual([undefined, []]);
});

it("nor one still in a worker's clone", async () => {
  const root = await folder();
  const worktree = join(root, "work", "owner", "repo", "issue-7-1");
  const mine = await attacked(worktree);
  const places = { mirrorsDir: join(root, "mirrors"), workDir: join(root, "work") };
  const attempt = { repo: "owner/repo", number: 7, attempt: 1, session: "0dd0dd0d" };
  const run = { ...attempt, worktree, log: join(root, "runs", "issue-7-1.log") } as never;
  const said = await discard(places, run, process.env);
  expect((await readdir(mine)).length).toBe(FILES);
  expect(said).toBe(null);
  expect(await readdir(join(root, "work", "owner", "repo"))).toEqual([]);
  expect(existsSync(claudeTemp(attempt.session))).toBe(false);
});

it("goes whatever its modes are, and takes along what an engine left half deleted", async () => {
  const root = await folder();
  const dir = join(root, "room");
  for (const one of [join(dir, "shut", "in"), join(root, "room.gone", "left")]) {
    await mkdir(one, { recursive: true });
    await writeFile(join(one, "x"), "");
  }
  for (const one of [join(dir, "shut", "in"), join(dir, "shut"), dir]) await chmod(one, 0o500);
  await dropTree(dir);
  await dropTree(dir); // nothing there is nothing to do
  expect(await readdir(root)).toEqual([]);
});

it.each([
  ["for a path to name", 60, 200],
  ["for a program that calls itself for each folder", 20_000, 1],
])("a tree too deep %s goes too", { timeout: 60_000 }, async (_, folders, long) => {
  const root = await folder();
  const deep = `const { mkdirSync } = require("node:fs");
const name = "d".repeat(${long});
process.chdir(process.argv[1]);
for (let at = 0; at < ${folders}; at++) { mkdirSync(name); process.chdir(name); }`;
  await mkdir(join(root, "room"));
  const made = spawn(process.execPath, ["-e", deep, join(root, "room")], { stdio: "inherit" });
  expect(await once(made, "exit")).toEqual([0, null]);
  await dropTree(join(root, "room"));
  expect(await readdir(root)).toEqual([]);
});
