// A rename in upper and lower case alone, never committed, as a run ends: on a disk that finds a file by
// either name, as a Mac's does, git sees no change. Lost, the next run would import a name that isn't there.
import { mkdirSync, promises } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type CantDoWorld,
  cantDoWorld,
  ends,
  OUT_OF_MONEY,
} from "../../test-support/cant-do-world.ts";

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

const RENAMES = "mv Notes.md notes.md; mv Lib lib2; mv lib2 lib\n";

it.each([
  ["by git, with new words in them", RENAMES.replaceAll("mv ", "git mv "), "more\n"],
  ["by git, as they were", RENAMES.replaceAll("mv ", "git mv "), ""],
  ["on the disk alone, with new words in them", RENAMES, "more\n"],
  ["on the disk alone, as they were", RENAMES, ""],
])("the next run finds a file and a folder renamed %s", async (_how, renames, more) => {
  mkdirSync(join(x.w.checkout, "Lib"));
  x.merges("Lib/in.txt", "in\n");
  x.merges("Notes.md", "words\n");
  const add = more
    ? "echo more >> notes.md; echo more >> lib/in.txt; echo new > lib/new.txt\n"
    : "";
  await x.run(`${renames}${add}${OUT_OF_MONEY}`);
  await x.run(`{ ls; ls lib; cat notes.md lib/in.txt; } > "$here/seen"\n${ends()}`);
  const seen = (await promises.readFile(x.file("seen"), "utf8")).split("\n");
  expect(seen).toEqual(expect.arrayContaining(["notes.md", "lib", "in.txt", "words", "in"]));
  expect(seen).not.toContain("Notes.md");
  expect(seen).not.toContain("Lib");
  expect(seen.filter((line) => line === "more")).toHaveLength(more ? 2 : 0);
  expect(seen.includes("new.txt")).toBe(more !== "");
  const saved = x.saved();
  expect(saved).toEqual(expect.arrayContaining(["notes.md", "lib/in.txt"]));
  expect(saved).not.toContain("Notes.md");
  expect(saved).not.toContain("Lib/in.txt");
});
