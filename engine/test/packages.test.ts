// Which `node_modules` an install makes again: not one the repo tracks files in, by the names the disk takes for
// that folder. On names alone: which of the two kinds of disk this is, `takesAnyCase` tells.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findPackages, inPackages, isPackages, Tracked } from "../src/conductor/packages.ts";

const FILES = ["src/a.ts", "Fix/node_modules/own/index.js"];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "it-packages-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

it.each([
  ["takes any case for one name", true, false],
  ["tells names in another case apart", false, true],
])(
  "knows a folder the repo has files in by another case, on a disk that %s",
  async (_, any, made) => {
    const tracked = new Tracked(FILES, any);
    const is = (folder: string) => [
      isPackages(folder, tracked),
      inPackages(`${folder}/new.js`, tracked),
    ];
    expect(is("Fix/node_modules")).toEqual([false, false]);
    expect(is("fix/node_modules")).toEqual([made, made]);
    expect(is("other/node_modules")).toEqual([true, true]);
    // What `find` says of the same folders, each on this disk under the one name it has.
    for (const name of ["fix", "other"])
      await mkdir(join(dir, name, "node_modules"), { recursive: true });
    const found = execFileSync("find", [dir, ...findPackages(dir, tracked)], { encoding: "utf8" });
    const names = found
      .trim()
      .split("\n")
      .map((path) => path.slice(dir.length + 1))
      .toSorted();
    expect(names).toEqual([...(made ? ["fix/node_modules"] : []), "other/node_modules"]);
  },
);
