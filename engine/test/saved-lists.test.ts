// What is saved of a killed run, and how it is written back, decides what may be pushed later and what is
// run on the user's machine, so changing it is high risk and waits for the user's label (.istack/risk.yaml,
// ci/test-guard.ts).
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { checkPaths } from "../src/conductor/commit-paths.ts";
import { onlyCase, Refused } from "../src/conductor/left-out.ts";
import { changeRisk } from "../src/conductor/risk.ts";

it.each(["left-out.ts", "put-back.ts"])(
  "a change to %s is high risk and needs the label",
  async (name) => {
    const path = `engine/src/conductor/${name}`;
    expect(await readFile(new URL(`../../${path}`, import.meta.url), "utf8")).not.toBe("");
    const file = { filename: path, status: "modified", patch: "" };
    expect(await changeRisk("low", [file])).toMatchObject({ level: "high" });
    expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
  },
);

describe("files renamed in case alone, by the names git has and the names the folders list", () => {
  const same = ["a.txt", "docs/b.txt"];

  it.each([
    ["a file", ["README.md"], ["Readme.md"], [["README.md", "Readme.md"]]],
    [
      "a folder, with all in it",
      ["src/a.ts", "src/in/b.ts"],
      ["Src/a.ts", "Src/in/b.ts"],
      [
        ["src/a.ts", "Src/a.ts"],
        ["src/in/b.ts", "Src/in/b.ts"],
      ],
    ],
    ["beyond plain letters", ["é/Ünï.md"], ["É/ünï.md"], [["é/Ünï.md", "É/ünï.md"]]],
  ])("are gone and new: %s", (_what, tracked, listed, pairs) => {
    const found = onlyCase([...same, ...tracked], [...same, ...listed]);
    expect(found.map(({ was, now }) => [was, now])).toEqual(pairs);
  });

  it.each([
    ["nothing changed", ["a.ts"], ["a.ts"]],
    ["one is deleted", ["a.ts"], []],
    ["one is new", [], ["A.ts"]],
    ["it got another name", ["a.ts"], ["b.ts"]],
    ["git has both names, and the disk room for one", ["a.ts", "A.ts"], ["A.ts"]],
    ["there are both", ["a.ts"], ["a.ts", "A.ts"]],
    ["it can't be saved by its name", [".github/x.yml"], [".GitHub/x.yml"]],
  ])("are none when %s", (_what, tracked, listed) => {
    expect(onlyCase([...same, ...tracked], [...same, ...listed])).toEqual([]);
  });
});

describe("folders too big to look through", () => {
  /** A folder of `count` files, in git's own form; the last digit of `of` in the id of each. */
  const folder = (count: number, name: string, of: string) =>
    Array.from(
      { length: count },
      (_, i) => `100644 ${name}${i}\0${"x".repeat(19)}${String.fromCharCode(65 + Number(of))}`,
    ).join("");
  const ids = Array.from({ length: 12 }, (_, i) => `${i}`.padStart(40, "0"));
  /** Every change from one of them to another, in commits one after the other. */
  const each = ids.flatMap((from) => ids.flatMap((to) => [from, to]));

  it.each([
    ["in bytes", ids.slice(0, 3), 1, "n".repeat(25_000_000)],
    ["in files, however few folders they are in", each, 40_000, "f"],
  ])("are refused, as they would be the next time: %s", async (_how, trees, files, name) => {
    const read = async (some: string[]) => some.map((id) => folder(files, name, id));
    const error = await checkPaths(trees, read).catch((one) => one);
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe("its commits change too many folders to check");
  });
});
