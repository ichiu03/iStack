// Who may import what (docs/architecture.md, Invariants), held by lint: Biome itself, with this repo's
// own settings, on a small file where each rule counts.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

/** What lint refuses in a file of these lines at `path`: each line, and what it's told. */
function refused(path: string, lines: string[]): [string, string][] {
  const dir = mkdtempSync(join(tmpdir(), "istack-imports-"));
  try {
    cpSync(join(ROOT, "biome.json"), join(dir, "biome.json"));
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
    const args = [
      "lint",
      "--vcs-enabled=false",
      "--reporter=json",
      "--diagnostic-level=error",
      path,
    ];
    const { stdout } = spawnSync(join(ROOT, "node_modules/.bin/biome"), args, {
      cwd: dir,
      encoding: "utf8",
    });
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: { message: string; location: { start: { line: number } } }[];
    };
    return diagnostics.map((one) => [lines[one.location.start.line - 1] ?? "", one.message]);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const API = '"../../../engine/src/api.ts"';

it.each([
  {
    rule: "the engine runs on Node's own modules alone",
    path: "engine/src/run/a.ts",
    says: "Use a node: one.",
    bad: [
      'import { z } from "zod";',
      'import type { Page } from "@playwright/test";',
      'export * from "left-pad";',
      'export const late = await import("chalk");',
    ],
    good: [
      'export { readFile } from "node:fs/promises";',
      'export { b } from "./b.ts";',
      'export { smallPr } from "../../../ci/small-pr.ts";',
    ],
  },
  {
    rule: "what is copied into a run takes nothing from outside its folder",
    path: "engine/src/prove/a.ts",
    says: "Move what it needs in here.",
    bad: ['export { git } from "../run/git.ts";', 'import type { Z } from "zod";'],
    good: ['export { join } from "node:path";', 'export { Film } from "./video.ts";'],
  },
  {
    rule: "and only types from the two files it knows outside",
    path: "engine/src/prove/a.ts",
    says: "Take only types from it",
    bad: [
      'import { chromium } from "@playwright/test";',
      'import * as all from "@playwright/test";',
      'export const late = await import("@playwright/test");',
      'export { plainName } from "../api.ts";',
      'import "../api.ts";',
    ],
    good: [
      'import type { Page } from "@playwright/test";',
      'export type { Shown } from "../api.ts";',
      "export type Seen = Page;",
    ],
  },
  {
    rule: "the app takes only api.ts from the engine",
    path: "app/src/a.ts",
    says: "Ask the engine for the rest over HTTP",
    bad: [
      'export { Board } from "../../engine/src/conductor/board.ts";',
      'export type { Store } from "../../engine/src/store.ts";',
    ],
    good: [
      'export { enginePort } from "../../engine/src/api.ts";',
      'export { spawn } from "node:child_process";',
      'export { app } from "electron";',
    ],
  },
  {
    rule: "nor does the window",
    path: "app/src/window/a.ts",
    says: "Ask the engine for the rest over HTTP",
    bad: ['export type { Store } from "../../../engine/src/store.ts";'],
    good: [`export type { Board } from ${API};`],
  },
  {
    rule: "the window takes only types from api.ts, which needs Node to load",
    path: "app/src/looks/a.ts",
    says: "let the engine send the rest",
    bad: [
      `export { plainName } from ${API};`,
      `import { MOST_NAMES, type Board } from ${API};`,
      `import * as api from ${API};`,
      `export const late = await import(${API});`,
    ],
    good: [`import type { CatchUp } from ${API};`, "export type Seen = CatchUp;"],
  },
  {
    rule: "the window has no Node",
    path: "app/src/renderer.ts",
    says: "through window.istack",
    bad: [
      'import { readFile } from "node:fs/promises";',
      'import { join } from "path";',
      'import { ipcRenderer } from "electron";',
    ],
    good: ['export { startWindow } from "./window/repos.ts";'],
  },
])("$rule", ({ path, says, bad, good }) => {
  const told = bad.map((line) => [line, expect.stringContaining(says)]);
  expect(refused(path, [...bad, ...good])).toEqual(told);
});

it("a type in braces is refused where only types may be taken: Node would still load the file", () => {
  const line = 'import { type Shown } from "../api.ts";';
  const lines = [line, "export type Seen = Shown;"];
  expect(refused("engine/src/prove/a.ts", lines)).toEqual([[line, expect.any(String)]]);
});
