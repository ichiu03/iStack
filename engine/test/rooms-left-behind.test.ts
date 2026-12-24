// A room whose temp folder can't be deleted (dropRoom in engine/src/review/check-place.ts): only the
// room's name leads to that folder, so the room stays until both can go.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { checkWorld, script } from "../../test-support/check-world.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import type * as trees from "../src/conductor/drop-tree.ts";
import { dropLeft } from "../src/review/check-place.ts";

const stuck = vi.hoisted(() => ({ temp: false }));
vi.mock("../src/conductor/drop-tree.ts", async (real) => {
  const all = await real<typeof trees>();
  const dropTree = (dir: string) =>
    stuck.temp && dir.startsWith("/tmp/ist-")
      ? Promise.reject(new Error("Operation not permitted"))
      : all.dropTree(dir);
  return { ...all, dropTree };
});

const said = vi.spyOn(console, "error").mockImplementation(() => {});
afterEach(() => {
  stuck.temp = false;
  said.mockClear();
});

it("is found again at the next start, and goes then", async () => {
  const checksDir = await mkdtemp(join(tmpdir(), "istack-rooms-"));
  const session = randomBytes(4).toString("hex");
  const [room, temp] = [`999999999-${session}`, claudeTemp(session)];
  await mkdir(join(checksDir, room));
  await mkdir(temp);
  stuck.temp = true;
  await dropLeft(checksDir);
  expect(await readdir(checksDir)).toEqual([room]);
  stuck.temp = false;
  await dropLeft(checksDir);
  expect([await readdir(checksDir), existsSync(temp)]).toEqual([[], false]);
});

it("is left as its review ends too", { timeout: 60_000 }, async () => {
  const w = await checkWorld(script());
  stuck.temp = true;
  expect((await w.review()).verdict).toBe("ship");
  const [room = ""] = await readdir(w.checksDir);
  expect(room).toMatch(/^\d+-[0-9a-f]{8}$/);
  await rm(claudeTemp(room.split("-")[1] ?? ""), { recursive: true });
});
