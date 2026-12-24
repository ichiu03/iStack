import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import playwrightConfig from "../../playwright.config.ts";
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
    // One focused test, under whatever name, fails the run: else the others skip and it passes.
    expect(playwrightConfig.forbidOnly).toBe(true);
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
    // The types and the duplicate check read only these, and lint alone the rest.
    const { format } = JSON.parse(await read(".jscpd.json")) as { format: string[] };
    expect([format, "allowJs" in tsconfig.compilerOptions]).toEqual([["typescript"], false]);
    const kinds = ["ts", "mts", "cts", "css", "tsx", "js", "mjs", "cjs", "jsx"];
    expect(kinds.filter((kind) => !isUnchecked(`app/src/a.${kind}`))).toEqual(kinds.slice(0, 4));
    expect(isUnchecked("tools/a.py")).toBe(false); // no check here reads one
    // Which has the types pass over a file of types alone.
    expect(tsconfig.compilerOptions.skipLibCheck).toBe(true);
    const types = ["d.ts", "d.mts", "d.cts", "d.css.ts"].map((ending) => `app/src/a.${ending}`);
    expect(types.filter((path) => !isUnchecked(path))).toEqual([]);
    expect(isUnchecked("app/src/ad.ts")).toBe(false);
  });

  it("isn't in a file with no ending, which nothing reads though it can be run", () => {
    expect(["engine/run", "app/src/deep/start"].filter(isUnchecked)).toHaveLength(2);
    expect(["LICENSE", "docs/run", "engine/.gitkeep", "engine/a.txt"].filter(isUnchecked)).toEqual(
      [],
    );
    expect(leavesChecks("engine/run", "engine/run.ts")).toBe(true);
    expect(leavesChecks("engine/run", "docs/run")).toBe(true);
    expect(leavesChecks("engine/start", "engine/run")).toBe(false);
  });

  it("isn't in what git ignores, though a file there is in git", async () => {
    const lines = (await read(".gitignore")).split("\n").filter((line) => /^[^#]/.test(line));
    const names = lines.map((line) => line.replace(/\/$/, "").replace("*", "x.ts"));
    const paths = names.flatMap((name) => [`engine/${name}`, `engine/deep/${name}/a.ts`]);
    // Git's own word on each, whatever is in git already; it fails when it names none.
    const asked = ["-C", ROOT, "check-ignore", "--no-index", ...paths, "engine/src/a.ts"];
    const ignored = execFileSync("git", asked, { encoding: "utf8" }).trim().split("\n");
    const code = ignored.filter((path) => path.endsWith(".ts"));
    expect(code.length).toBeGreaterThan(lines.length - 2); // one is a path from the top
    expect(code.filter((path) => !isUnchecked(path))).toEqual([]);
  });

  it("isn't in what the tools pass over by themselves", () => {
    const folders = [".yarn", ".git", ".hg", ".svn", ".hidden", "node_modules"];
    for (const folder of folders) expect(isUnchecked(`app/src/${folder}/a.ts`)).toBe(true);
    expect(isUnchecked("app/src/.a.ts")).toBe(true);
    expect(["app/src/outer/a.ts", "app/src/a.out.ts"].filter(isUnchecked)).toEqual([]);
  });

  it("is left only by code that was in it, or is new", () => {
    expect(leavesChecks("tools/a.ts")).toBe(true);
    expect(leavesChecks("tools/a.ts", "engine/src/a.ts")).toBe(true);
    expect(leavesChecks("tools/a.ts", "tools/a.md")).toBe(true);
    expect(leavesChecks("tools/b.ts", "tools/a.ts")).toBe(false);
    expect(leavesChecks("engine/src/a.ts", "tools/a.ts")).toBe(false);
    // Under a name that less of the checking reads, or as code of another kind.
    expect(leavesChecks("app/a.js", "app/a.ts")).toBe(true);
    expect(leavesChecks("app/a.tsx", "app/a.ts")).toBe(true);
    expect(leavesChecks("app/a.js", "app/a.css")).toBe(true);
    expect(leavesChecks("app/a.js")).toBe(true);
    expect(leavesChecks("app/b.tsx", "app/a.js")).toBe(false);
    expect(leavesChecks("app/b.cts", "app/a.ts")).toBe(false);
    expect(leavesChecks("app/a.d.ts", "app/a.ts")).toBe(true);
    expect(leavesChecks("app/a.d.ts", "app/a.tsx")).toBe(true); // each reads what the other isn't by
    expect(leavesChecks("app/a.tsx", "app/a.d.ts")).toBe(true);
    expect(leavesChecks("app/a.d.ts", "app/a.js")).toBe(false);
  });
});
