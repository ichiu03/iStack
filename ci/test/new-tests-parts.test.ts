import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { deserialize } from "node:v8";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { withSwitches } from "../new-tests/breaks.ts";
import { onlyTests, parseChangedLines, parseChanges } from "../new-tests/copies.ts";
import {
  RESULTS_VARIABLE,
  readResults,
  type TestRun,
  takePlace,
  writeResults,
} from "../new-tests/results.ts";
import { limitOf } from "../new-tests/runs.ts";
import { closes, saysRefactor } from "../new-tests/says-refactor.ts";
import { focusedLines } from "../new-tests/syntax.ts";
import {
  cantLoad,
  failsThere,
  newRow,
  onBrokenCode,
  overall,
  passesThere,
  report,
  type Tries,
} from "../new-tests/verdicts.ts";
import type { GitHub } from "../proof-comment.ts";

const run = promisify(execFile);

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

describe("a PR that changes nothing the tests run", () => {
  const change = (path: string) => ({ old: path, now: path });
  it.each([
    [["e2e/a.spec.ts", "test-support/b.ts", "docs/c.md", "README.md"], true],
    [["engine/test/a.test.ts", "engine/src/a.ts"], false],
    [["engine/test/a.test.ts", "vendor/pstack/skills/a/SKILL.md"], false],
    [["engine/test/a.test.ts", "AGENTS.md"], false],
    [["engine/test/a.test.ts", "package.json"], false],
  ])("is only tests and docs: %j is %s", (paths, only) => {
    expect(onlyTests(paths.map(change))).toBe(only);
  });

  it("isn't one that turned code into a test", () => {
    expect(onlyTests([{ old: "engine/src/a.ts", now: "engine/test/a.ts" }])).toBe(false);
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
      "export const LOOKS = ['a'] as const, made = make(), f = () => {};",
      "const inner = 5;",
    ].join("\n");
    expect(
      withSwitches(source, "a.ts", 1, "/s").breaks.map(({ line, what }) => [line, what]),
    ).toEqual([
      [2, "a step left out"],
      [3, "a condition turned round"],
      [3, "an answer made wrong"],
      [5, "an answer made wrong"],
      [6, "a step left out"],
      [7, "a constant made wrong"],
      [7, "a constant made wrong"],
    ]);
  });
});

describe("a wrong answer", () => {
  it.each([
    ["a list", "[1, 2]", [1]],
    ["a set", "new Set([1, 2])", new Set([1])],
    ["an empty set", "new Set()", new Set(["broken"])],
    ["a map", "new Map([[1, 2], [3, 4]])", new Map([[1, 2]])],
    ["a pattern", "/a/i", /(?!)/i],
    ["a date", "new Date(0)", new Date(86_400_000)],
    ["a set inside an answer", "{ seen: new Set([1]) }", { seen: new Set() }],
  ])("is of the same kind: %s", async (_kind, answer, wrong) => {
    const dir = await tempDir();
    const at = join(dir, "switch.json");
    const { code } = withSwitches(`export const get = () => (${answer});`, "a.ts", 1, at);
    await writeFile(at, JSON.stringify({ on: 1, reached: `${dir}/r`, used: `${dir}/u` }));
    await writeFile(join(dir, "a.ts"), code);
    const print = `import(${JSON.stringify(join(dir, "a.ts"))}).then(({ get }) => {
      process.stdout.write(require("node:v8").serialize(get()).toString("base64")); })`;
    const { stdout } = await run(process.execPath, ["-e", print]);
    expect(deserialize(Buffer.from(stdout, "base64"))).toEqual(wrong);
  });
});

describe("how long a run may take", () => {
  const tests = (count: number) => Array.from({ length: count }, () => ({}) as TestRun);

  it("grows with its tests, up to what the job has time for", () => {
    const minutes = (file: string, count: number) =>
      limitOf([{ file, tests: tests(count) }]) / 60_000;
    expect([minutes("a.test.ts", 2), minutes("a.test.ts", 11)]).toEqual([3, 7.5]);
    expect([minutes("e2e/a.spec.ts", 2), minutes("e2e/a.spec.ts", 90)]).toEqual([6, 20]);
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

  it("says what couldn't be compared apart from what is proved, and doesn't fail for it", () => {
    const at = { file: "a.test.ts", why: "Why." };
    const [ok, row] = [
      { ...at, test: "a", result: "proved" as const },
      { ...at, test: "b", result: "apart" as const },
    ];
    expect([overall([ok]), overall([ok, row])]).toEqual(["proved", "apart"]);
    const lines = report([ok, row], scope).split("\n");
    expect(lines[0]).toMatch(/^Not everything is proved: APART says/);
    expect(lines.filter((line) => /^(ok|APART): /.test(line))).toHaveLength(2);
  });

  it("lets nothing of the PR's start a line, which would make it a workflow command", () => {
    const loadError = "Cannot find module 'x'\r::error::sneaked\n::warning::too";
    const verdict = {
      file: "a\n::error::file",
      test: "b\n::error::name",
      ...onBrokenCode(null, cantLoad(loadError)),
    };
    const whole = { ...verdict, test: null, why: "It didn't build: a\n::error::b\r::error::c" };
    const lines = report([verdict, whole], scope).split(/[\r\n]/);
    expect(lines.filter((line) => line.trim().startsWith("::"))).toEqual([]);
    expect(lines.join()).toContain("what it tests doesn't exist yet (Cannot find module 'x')");
  });

  const tries: Tries = { noticed: null, reached: 30, tried: 25, crashed: 0, stopped: null };
  const crash = [{ message: "tax is not a function", assertion: false }];

  it("never passes a test whose breaking wasn't noticed", () => {
    const said = (change: Partial<Tries>) => onBrokenCode({ ...tries, ...change }, passesThere);
    expect(said({}).result).toBe("failed");
    const unsure: Partial<Tries>[] = [
      { crashed: 1 },
      { stopped: "time" },
      { stopped: "tries" },
      { tried: 0 },
    ];
    for (const change of unsure) expect(said(change).result).toBe("inconclusive");
    expect(said({ noticed: "a.ts:1" }).result).toBe("proved");
  });

  it.each<[string, Partial<Tries>, boolean, string | null, string]>([
    ["a unit test out of tries", { stopped: "tries" }, false, null, "inconclusive"],
    ["a test of the whole app out of tries", { stopped: "tries" }, true, null, "apart"],
    ["one there was no time for", { stopped: "time" }, false, null, "inconclusive"],
    ["one that runs none of the code", { tried: 0 }, false, null, "apart"],
    ["one that names new code and never runs it", { tried: 0 }, false, "tax", "inconclusive"],
    ["one that notices nothing", {}, true, null, "failed"],
    ["one that only crashes", { crashed: 25 }, true, null, "inconclusive"],
  ])(
    "says what isn't shown of a test that only crashed on the old code: %s",
    (_what, change, app, code, result) => {
      const found = onBrokenCode({ ...tries, ...change }, failsThere(crash, app, code));
      expect(found.result).toBe(result);
    },
  );

  it("never holds it against a test that its file can't load on the old code", () => {
    const all: (Tries | null)[] = [tries, { ...tries, tried: 0 }, { ...tries, crashed: 1 }, null];
    const found = all.map((one) => onBrokenCode(one, cantLoad("Cannot find module 'x'")).result);
    expect(found).toEqual(["apart", "apart", "apart", "apart"]);
    const noticed = onBrokenCode({ ...tries, noticed: "a.ts:1" }, cantLoad("no"));
    expect(noticed.result).toBe("proved");
  });

  it("never proves a new row, however it goes", () => {
    const said = (change: Partial<Tries>) => onBrokenCode({ ...tries, ...change }, newRow(false));
    const all = [said({ noticed: "a.ts:1" }), said({}), said({ tried: 0 })];
    expect(all.map(({ result }) => result)).toEqual(["apart", "failed", "inconclusive"]);
  });
});

describe("a run's results", () => {
  it("are believed only with the key the reporter took, which the tests can't see", async () => {
    const place = { path: join(await tempDir(), "results.json"), key: "k" };
    vi.stubEnv(RESULTS_VARIABLE, JSON.stringify(place));
    expect(takePlace()).toEqual(place);
    expect(process.env[RESULTS_VARIABLE]).toBeUndefined();
    vi.unstubAllEnvs();
    expect(readResults(place)).toBeNull();
    await writeFile(place.path, JSON.stringify({ key: "guess", files: [] }));
    expect(readResults(place)).toBeNull();
    writeResults(place, []);
    expect(readResults(place)).toEqual([]);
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
