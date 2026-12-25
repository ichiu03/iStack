// The rooms of engines that are gone (dropLeft in engine/src/review/check-place.ts): removed as an
// engine starts, though it reviews nothing, and never one that belongs to an engine still running.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { freePort } from "../../test-support/helpers.ts";
import { switchReviews } from "../../test-support/review-world.ts";
import { engineEnv, REGISTRY, runWorld } from "../../test-support/worker-fake.ts";
import { claudeTemp, claudeTemps } from "../src/conductor/claude-worker.ts";
import { processStart } from "../src/conductor/run.ts";
import { dropLeft } from "../src/review/check-place.ts";
import { endLeft } from "../src/try/left.ts";

vi.mock("../src/try/left.ts", { spy: true });

let engine: ChildProcess | undefined;
afterEach(() => void engine?.kill("SIGKILL"));

/** What there is of a review's temp folder, by the start of its session's id. */
const tempsOf = async (id: string) =>
  (await readdir(claudeTemps())).filter((name) => name.startsWith(`ist-${id}`));

/** A room with something in it, and when the engine that made it started, if it says. */
async function room(checksDir: string, name: string, owner?: string) {
  await mkdir(join(checksDir, name, "work"), { recursive: true });
  if (owner !== undefined) await writeFile(join(checksDir, name, "owner"), owner);
}

it("goes by when an engine started, not by its pid alone, and knows a room half deleted", async () => {
  const checksDir = await mkdtemp(join(tmpdir(), "istack-rooms-"));
  const mine = (await processStart(process.pid)) ?? "";
  await room(checksDir, `${process.pid}-0000000a`, mine);
  await room(checksDir, `${process.pid}-0000000b`, "Mon Jan  1 00:00:00 2024");
  await room(checksDir, `${process.pid}-0000000c`); // only just made, as far as anyone can tell
  await room(checksDir, "999999999-0000000d.gone", mine);
  await room(checksDir, "notes");
  const temps = [claudeTemp("0000000d"), `${claudeTemp("0000000d")}.gone`];
  for (const dir of temps) await mkdir(dir, { recursive: true });
  await dropLeft(checksDir);
  expect((await readdir(checksDir)).sort()).toEqual([
    ...[`${process.pid}-0000000a`, `${process.pid}-0000000c`, "notes"],
  ]);
  expect(await tempsOf("0000000d")).toEqual([]);
});

it("isn't touched while an app that was opened for it can't be ended, and goes once it is", async () => {
  const checksDir = await mkdtemp(join(tmpdir(), "istack-rooms-"));
  const [name, id] = ["999999999-0000000f", "0000000f"];
  await room(checksDir, name);
  await mkdir(join(checksDir, name, "run.desk", "in", "room"), { recursive: true });
  await writeFile(join(checksDir, name, "run.desk", "in", "mark"), ""); // by which a Mac tells its programs
  await mkdir(claudeTemp(id), { recursive: true });
  const all = async () => (await readdir(join(checksDir, name), { recursive: true })).sort();
  const before = await all();
  vi.mocked(endLeft).mockResolvedValueOnce("Something of it still runs.");
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  await dropLeft(checksDir);
  expect([await all(), await tempsOf(id)]).toEqual([before, [`ist-${id}`]]);
  expect(said.mock.calls.join()).toContain("as it is: Something of it still runs.");
  said.mockRestore();
  await dropLeft(checksDir);
  expect([await readdir(checksDir), await tempsOf(id)]).toEqual([[], []]);
});

it("an engine that starts removes them, with reviews off", async () => {
  const w = await runWorld();
  const checksDir = join(w.dir, "checks");
  await room(checksDir, "999999999-0000000e");
  const registry = join(w.dir, "agents.yaml");
  await writeFile(registry, switchReviews(await readFile(REGISTRY, "utf8"), false));
  const env = { ...engineEnv(w, await freePort()), ISTACK_REGISTRY: registry };
  engine = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
    ...{ env, stdio: "ignore" },
  });
  await expect.poll(() => readdir(checksDir), { timeout: 20_000 }).toEqual([]);
});
