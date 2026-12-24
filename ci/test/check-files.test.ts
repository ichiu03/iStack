import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import vitestConfig from "../../vitest.config.ts";
import { isCollected } from "../check-files.ts";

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
