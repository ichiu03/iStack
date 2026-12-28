import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { parseRegistry, readRegistry, registryPath } from "../src/registry.ts";

const repo = resolve(import.meta.dirname, "../..");

describe("agent registry", () => {
  it("reads the repo's .istack/agents.yaml: every agent by name, only Claude on", async () => {
    expect(await readRegistry(join(repo, ".istack/agents.yaml"))).toEqual([
      { name: "claude-code", enabled: true },
      { name: "codex", enabled: false },
      { name: "devin", enabled: false },
    ]);
  });

  it("is found from the engine's sources, its build and a packaged app alike", async () => {
    const expected = join(repo, ".istack", "agents.yaml");
    expect(registryPath(join(repo, "engine/src"))).toBe(expected);
    expect(registryPath(join(repo, "dist/engine/src"))).toBe(expected);
    const app = join(await tempDir(), "app.asar");
    await mkdir(join(app, "dist/engine/src"), { recursive: true });
    await writeFile(join(app, "package.json"), "{}");
    expect(registryPath(join(app, "dist/engine/src"))).toBe(join(app, ".istack", "agents.yaml"));
  });

  it("ignores the sections it doesn't need, list items included", () => {
    const text =
      "agents:\n  a:\n    enabled: false # off\n    models:\n      default: m\nrouting:\n  - name: x\n";
    expect(parseRegistry(text)).toEqual([{ name: "a", enabled: false }]);
  });

  it("rejects an agent without enabled: true or false, or a line it can't read, naming it", () => {
    expect(() => parseRegistry("agents:\n  a:\n    enabled: yes\n")).toThrow(/agents\.yaml.*"a"/);
    expect(() => parseRegistry("agents:\n  a:\n  - b\n")).toThrow(/agents\.yaml line 3/);
    expect(() => parseRegistry("version: 1\n")).toThrow(/agents\.yaml/);
  });
});
