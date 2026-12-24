import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import tsconfig from "../../tsconfig.json" with { type: "json" };
import vitestConfig from "../../vitest.config.ts";
import { isCollected, isUnchecked, leavesChecks } from "../check-files.ts";

const ROOT = resolve(import.meta.dirname, "../..");

describe("where the tests run from", () => {
  it("is where the runners look, by their own settings", async () => {
    const read = (path: string) => readFile(join(ROOT, path), "utf8");
    const { include = [] } = vitestConfig.test ?? {};
    expect(include).toHaveLength(3);
    for (const glob of include) {
      expect(isCollected(glob.replace("**/*", "a"))).toBe(true);
      expect(isCollected(glob.replace("**/*", "deep/.er/a"))).toBe(true); // Vitest looks in those too
    }
    expect(await read("playwright.config.ts")).toMatch(/testDir: "e2e",\n(?!.*testMatch)/);
    expect(isCollected("e2e/a.spec.ts")).toBe(true);
    const { scripts } = JSON.parse(await read("package.json"));
    const shell = scripts["test:alfred"].split(" && ").map((one: string) => one.slice(5));
    expect(shell.filter(isCollected)).toEqual(shell);
  });

  it("isn't beside them", () => {
    const beside = [
      ...["docs/a.test.ts", "engine/src/a.test.ts", "engine/test/a.test.tsx", "e2e/a.ts"],
      ...["engine/test/a.ts", "engine/test/node_modules/a.test.ts", "test-support/a.test.ts"],
      ".claude/skills/alfred/test-other.sh",
    ];
    expect([...beside, "app/test/a.test.ts"].filter(isCollected)).toEqual(["app/test/a.test.ts"]);
  });
});

describe("where lint and the duplicate check look", () => {
  const read = (path: string) => readFile(join(ROOT, path), "utf8");

  it("is where they are told to, by their own settings", async () => {
    const { path: folders } = JSON.parse(await read(".jscpd.json")) as { path: string[] };
    const lint = JSON.parse(await read("biome.json")).files.includes as string[];
    expect(lint).toEqual(expect.arrayContaining(folders.map((folder) => `${folder}/**`)));
    expect(tsconfig.include).toEqual(expect.arrayContaining(folders));
    for (const folder of folders) expect(isUnchecked(`${folder}/deep/a.ts`)).toBe(false);
    for (const path of ["tools/a.ts", "a.mjs", "engines/a.css", "docs/engine/a.JS", "Engine/a.tsx"])
      expect(isUnchecked(path)).toBe(true);
    expect(isUnchecked("tools/a.py")).toBe(false); // no check here reads one
  });

  it("isn't in what git ignores, though a file there is in git", async () => {
    const ignored = (await read(".gitignore")).split("\n").filter((line) => /\/$|\*/.test(line));
    expect(ignored.length).toBeGreaterThan(4);
    for (const line of ignored)
      expect(isUnchecked(`engine/${line.replace("*", "ts").replace(/\/$/, "/a.ts")}`)).toBe(true);
  });

  it("is left only by code that was in it, or is new", () => {
    expect(leavesChecks("tools/a.ts")).toBe(true);
    expect(leavesChecks("tools/a.ts", "engine/src/a.ts")).toBe(true);
    expect(leavesChecks("tools/a.ts", "tools/a.md")).toBe(true);
    expect(leavesChecks("tools/b.ts", "tools/a.ts")).toBe(false);
    expect(leavesChecks("engine/src/a.ts", "tools/a.ts")).toBe(false);
  });
});
