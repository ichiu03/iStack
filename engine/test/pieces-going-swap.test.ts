// A run that works, which swaps its folder of parts for a link in the middle of a look at it (piece-going.ts):
// what was read there may be anyone's, so nothing of it counts.
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import type { Attempt } from "../src/api.ts";
import type { Clone } from "../src/conductor/isolation.ts";
import { GoingParts } from "../src/conductor/piece-going.ts";
import { piecesDir } from "../src/conductor/piece-take.ts";

/** Runs once a path was asked whether it is a folder. */
let asked: (path: string) => void = () => {};
vi.mock("../src/conductor/delete.ts", async (real) => {
  const own = await real<typeof import("../src/conductor/delete.ts")>();
  const isFolder = async (path: string) => {
    const is = await own.isFolder(path);
    asked(path);
    return is;
  };
  return { ...own, isFolder };
});
const dir = mkdtempSync(join(tmpdir(), "it-swap-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("takes and refuses nothing it read through a folder that is a link by the end of the look", async () => {
  const run = { repo: "o/r", number: 7, attempt: 1, log: join(dir, "7-1.log") } as Attempt;
  const folder = piecesDir(run.log);
  const other = join(dir, "other");
  for (const one of [folder, other]) mkdirSync(one, { recursive: true });
  writeFileSync(join(other, "1.json"), "not a part");
  const looks = new GoingParts(run);
  const clone = { dir, mirror: dir, base: "", branch: "" } as unknown as Clone;
  const look = async () => {
    // It is the run's own as it is asked first, and a link to another by the time it is read.
    let times = 0;
    asked = (path) => {
      if (path !== folder || ++times !== 1) return;
      renameSync(folder, `${folder}.was`);
      symlinkSync(other, folder);
    };
    expect(await looks.take(clone, new Map(), {})).toEqual([]);
    expect(times).toBeGreaterThan(1);
    rmSync(folder);
    renameSync(`${folder}.was`, folder);
    return looks.refused;
  };
  expect([await look(), await look()]).toEqual([[], []]);
});
