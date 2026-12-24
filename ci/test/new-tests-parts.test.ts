import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withSwitches } from "../new-tests/breaks.ts";
import { parseChangedLines, parseChanges } from "../new-tests/copies.ts";
import { closes, saysRefactor } from "../new-tests/says-refactor.ts";
import { focusedLines } from "../new-tests/syntax.ts";
import { onBrokenCode, onOldCode, report, type Tries } from "../new-tests/verdicts.ts";
import type { GitHub } from "../proof-comment.ts";

describe("what a PR changes", () => {
  it("reads git's list, renames by both paths", () => {
    const status = "A\0a.ts\0R090\0b.ts\0c.ts\0D\0d.ts\0M\0e.ts\0";
    expect(parseChanges(status)).toEqual([
      { old: null, now: "a.ts" },
      { old: "b.ts", now: "c.ts" },
      { old: "d.ts", now: null },
      { old: "e.ts", now: "e.ts" },
    ]);
  });

  it("reads the lines the PR wrote, and none where it only took lines out", () => {
    const diff = "@@ -1 +1,2 @@\n+a\n+b\n@@ -9,2 +10 @@ f\n@@ -20,3 +20,0 @@\n";
    expect([...parseChangedLines(diff)]).toEqual([1, 2, 10]);
  });
});

describe("a test file's focus", () => {
  it.each([
    ["it.only", 'it("a", f);\nit.only("b", f);', [2]],
    ["a focused describe", 'describe.only("a", f);', [1]],
    ["a focused table", 'test.only.each([1])("a", f);', [1]],
    ["the option", 'it("a", { only: true }, f);', [1]],
    ["none, though the words are there", 'it("it.only(", { only: false }, () => a.only());', []],
  ])("finds %s", (_kind, source, lines) => {
    expect(focusedLines(source)).toEqual(lines);
  });
});

describe("places to break code", () => {
  it("finds answers, conditions and steps, and never a constructor's super()", () => {
    const source = [
      "class A extends B {",
      "  constructor() { super(); this.x = 1; }",
      "  get(n: number) { if (n) return n; }",
      "}",
      "const same = (n: number) => n;",
      "return_();",
    ].join("\n");
    expect(
      withSwitches(source, "a.ts", 1, "/s").breaks.map(({ line, what }) => [line, what]),
    ).toEqual([
      [2, "a step left out"],
      [3, "a condition turned round"],
      [3, "an answer made wrong"],
      [5, "an answer made wrong"],
      [6, "a step left out"],
    ]);
  });
});

describe("whether nothing should change", () => {
  const tickets: Record<string, object> = {
    "/repos/o/r/issues/4": { title: "Tidy the store", labels: [{ name: "type:refactor" }] },
    "/repos/o/r/issues/5": { title: "Add a button", labels: [{ name: "type:feature" }] },
  };
  const github = {
    get: async (path: string) => {
      if (!tickets[path]) throw new Error("HTTP 404");
      return tickets[path];
    },
  } as GitHub;

  it.each([
    ["the PR's title", "Refactor the store", "", "the PR's title says refactor"],
    ["the ticket's label", "Tidy", "Closes #4", "ticket 4 is a refactor"],
    ["a later ticket", "Tidy", "Fixes #5, resolves #4", "ticket 4 is a refactor"],
    ["neither", "Add a button", "Closes #5. Not a refactor.", null],
    ["a ticket that can't be read", "Tidy", "Closes #9", null],
  ])("asks %s", async (_who, title, body, said) => {
    expect(await saysRefactor(github, "o/r", { title, body })).toBe(said);
  });

  it("doesn't read a ticket out of the template's comments", () => {
    expect(closes("<!-- Closes #4 -->\nCloses #5")).toEqual(["5"]);
  });
});

describe("the words", () => {
  const scope = { unchanged: null, base: "a".repeat(40), moved: 0 };

  it("lets nothing of the PR's start a line, which would make it a workflow command", () => {
    const loadError = "Cannot find module 'x'\r::error::sneaked\n::warning::too";
    const old = { file: "a.test.ts", loadError, tests: [] };
    const verdict = { file: "a\n::error::file", test: "b\n::error::name", ...onOldCode(old, "b") };
    const lines = report([verdict], scope).split(/[\r\n]/);
    expect(lines.filter((line) => line.trim().startsWith("::"))).toEqual([]);
    expect(lines.join()).toContain("what it tests doesn't exist yet (Cannot find module 'x')");
  });

  it("never passes a test whose breaking wasn't noticed", () => {
    const tries: Tries = { noticed: null, reached: 3, tried: 3, crashed: 0, stopped: false };
    expect(onBrokenCode(tries).result).toBe("failed");
    expect(onBrokenCode({ ...tries, crashed: 1 }).result).toBe("inconclusive");
    expect(onBrokenCode({ ...tries, stopped: true }).result).toBe("inconclusive");
    expect(onBrokenCode({ ...tries, reached: 0, tried: 0 }).result).toBe("inconclusive");
  });
});

// It runs the PR's code, so nothing it runs in may write to the repo.
describe("the workflow", () => {
  const workflow = (name: string) =>
    readFile(join(import.meta.dirname, "../../.github/workflows", name), "utf8");
  const settings = async (name: string) => (await workflow(name)).replace(/#.*$/gm, "");

  it("runs on pull requests, only reading", async () => {
    const text = await settings("new-tests.yml");
    expect(text).toMatch(/^on:\n {2}pull_request:$/m);
    expect(text).toMatch(/^permissions:\n {2}contents: read\n {2}issues: read\s*$/m);
    expect(text).not.toMatch(/write|workflow_run|pull_request_target|secrets\./);
    expect(text).toContain("persist-credentials: false");
  });

  it("gives its token only to the step that reads the ticket, before anything is installed", async () => {
    const text = await settings("new-tests.yml");
    const [before, after] = text.split("pnpm install");
    expect(before.match(/github\.token/g)).toHaveLength(1);
    expect(after).not.toContain("github.token");
  });

  it("stays out of the guard that has a write token", async () => {
    // Read from the new workflow too, so this fails where there is none.
    expect(await settings("new-tests.yml")).toContain("ci/new-tests/run.ts");
    expect(await settings("test-guard.yml")).not.toContain("new-tests");
  });
});
