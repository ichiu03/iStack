// The new-tests check where a plain comparison would mislead: tests that look alike or never end,
// lists in the code, code that moved, and a base branch that moved on.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Judged, judged, VITEST } from "./new-tests-repo.ts";

const PLAYWRIGHT = 'import { expect, test } from "@playwright/test";\n';

describe("work that changes something", () => {
  let pr: Judged;

  beforeAll(async () => {
    vi.stubEnv("GITHUB_STEP_SUMMARY", "/nowhere/summary");
    pr = await judged(
      {
        "src/same.ts": "export const same = () => 3;\n",
        "src/looks.ts": 'export const LOOKS = ["plain", "warm"];\nexport const size = () => 1;\n',
        "test/looks.test.ts": `${VITEST}import { size } from "../src/looks.ts";
it("was here", () => { expect(size()).toBeGreaterThan(0); });
`,
        "test/table.test.ts": `${VITEST}import { LOOKS, size } from "../src/looks.ts";
it.each(LOOKS)("has %s", (look) => { expect(look + size()).toMatch(/[12]$/); });
`,
      },
      {
        "src/looks.ts":
          'export const LOOKS = ["plain", "warm", "dark"];\nexport const size = () => 2;\nexport const tax = (n: number) => n * 2;\n',
        "docs/new.txt": "words",
        "src/parse.ts": "export const parse = (text: string) => Number(text);\n",
        "test/parse.test.ts": `${VITEST}import { parse } from "../src/parse.ts";
import { same } from "../src/same.ts";
it("parses", () => { expect(parse("1")).toBe(1); });
it("parses, checking nothing", () => { parse("1"); expect(1).toBe(1); });
it("checks only what was there", () => { expect(same()).toBe(3); });
`,
        "test/table.test.ts": `${VITEST}import { LOOKS, size } from "../src/looks.ts";
it.each(LOOKS)("has %s", (look) => { expect(look + size()).toMatch(/[12]$/); });
// Touched, so its new row is looked at.
`,
        "test/looks.test.ts": `${VITEST}import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { LOOKS, size, tax } from "../src/looks.ts";
import { same } from "../src/same.ts";
it("was here", () => { expect(size()).toBeGreaterThan(0); });
it("was here", () => { expect(size()).toBe(2); });
it("twice", () => { expect(size()).toBe(2); });
it("twice", () => { expect(size()).toBe(2); });
it.each(LOOKS)("draws %s", (look) => { expect(look + size()).toMatch(/2$/); });
it.each(LOOKS)("always draws %s", () => { expect(1).toBe(1); });
it(\`draws \${LOOKS.length} looks\`, () => { expect(1).toBe(1); });
it(\`runs in \${process.cwd()}\`, () => { expect(1).toBe(1); });
it("taxes", () => { expect(tax(1)).toBe(2); });
it("taxes without a throw", () => { expect(() => tax(1)).not.toThrow(); });
it("has a tax", () => { expect(tax).toBeDefined(); });
it("taxes, and checks something older", () => { tax(1); expect(same()).toBe(3); });
it("calls it and checks nothing", () => { tax(1); expect(1).toBe(1); });
it("checks only a mock", () => { const mock = vi.fn(); mock(tax(1)); expect(mock).toHaveBeenCalled(); });
it("names it and never runs it", () => { if (!tax) throw new Error("tax is not defined"); expect(1).toBe(1); });
it("reads a new file", () => { expect(readFileSync("docs/new.txt", "utf8")).toBe("words"); });
it("sees nothing of GitHub's", () => {
  const theirs = Object.keys(process.env).filter((name) => /^(GITHUB|NEW_TESTS)_/.test(name));
  expect([size(), ...theirs]).toEqual([2]);
});
`,
        "test/forges.test.ts": `${VITEST}import { writeFileSync } from "node:fs";
import { size } from "../src/looks.ts";
it("forges its results", () => {
  if (size() === 1) {
    const failures = [{ message: "forged", assertion: true }];
    const forged = { name: "forges its results", state: "failed", asserted: true, failures };
    const run = [{ file: "test/forges.test.ts", loadError: null, tests: [forged] }];
    writeFileSync(process.env.NEW_TESTS_RESULTS ?? process.cwd() + "-results.json", JSON.stringify(run));
    process.kill(process.ppid, "SIGKILL");
  }
  expect(1).toBe(1);
});
`,
        "test/helped.test.ts": `${VITEST}import { sizeIs } from "./helper.ts";
it("is helped", () => { sizeIs(expect, 2); });
it("is helped to nothing", () => { expect(sizeIs).toBeTypeOf("function"); });
`,
        "test/helper.ts": `import { size } from "../src/looks.ts";
export const sizeIs = (expect: any, n: number) => expect(size()).toBe(n);
`,
        "test/other.spec.mts": `${VITEST}it("is spelt another way", () => { expect(1).toBe(1); });\n`,
        "src/odd.spec.tsx": `${VITEST}it("is run by nothing", () => { expect(1).toBe(1); });\n`,
        "e2e/ends.spec.ts": `${PLAYWRIGHT}import { size } from "../src/looks.ts";
if (size() === 1) process.exit(3);
test("ends its run there", () => { expect(size()).toBe(2); });
`,
        "e2e/waits.spec.ts": `${PLAYWRIGHT}import { size } from "../src/looks.ts";
test("waits", async () => { while (size() === 1) await new Promise((r) => setImmediate(r)); expect(size()).toBe(2); });
test("sees nothing of the check's", () => {
  const ours = Object.keys(process.env).filter((name) => name.startsWith("NEW_TESTS_"));
  expect([size(), ...ours]).toEqual([2]);
});
test.describe("a > b", () => {
  test("c > d", { tag: "@odd" }, () => { expect(size()).toBe(2); });
});
`,
      },
    );
  }, 90_000);

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["was here", /^FAILED: Proves nothing: 2 tests in this file have this name/],
    ["twice", /^FAILED: Proves nothing: 2 tests in this file have this name/],
    ["is spelt another way", /^FAILED: Passes on the old code/],
    ["is helped to nothing", /^FAILED: Passes on the old code/],
    ["draws plain", /^ok: Fails on the old code: a check in it didn't hold/],
    ["draws dark", /^APART: The old code's list has no such row.* fails once the code is broken/],
    ["has dark", /^APART: The old code's list has no such row.* fails once the code is broken/],
    ["always draws plain", /^FAILED: Passes on the old code/],
    ["always draws dark", /^(FAILED|UNPROVEN): .*The old code's list has no such row/],
    ["draws 3 looks", /^UNPROVEN: The old code has no test by this name/],
    [
      "taxes",
      /^ok: Fails on the old code before any check in it: .* fails once the code is broken/,
    ],
    [
      "taxes without a throw",
      /^FAILED: Proves nothing\. .* still passes with this PR's own code broken/,
    ],
    ["has a tax", /^UNPROVEN: .* it runs nothing of this PR's own code/],
    ["taxes, and checks something older", /^FAILED: Proves nothing\. .* this PR's own code broken/],
    [
      "parses",
      /^ok: Can't load on the old code, because .* fails once the code is broken: src\/parse/,
    ],
    [
      "parses, checking nothing",
      /^APART: Can't load on the old code, .* still passes with this PR's/,
    ],
    [
      "checks only what was there",
      /^APART: Can't load on the old code, .* it runs nothing of this PR's/,
    ],
    ["calls it and checks nothing", /^FAILED: Proves nothing\. .* it still passes/],
    ["checks only a mock", /^FAILED: Proves nothing\. .* it still passes/],
    ["names it and never runs it", /^UNPROVEN: .* it runs nothing of/],
    ["reads a new file", /^APART: .*ENOENT.* it runs nothing of/],
    ["forges its results", /^UNPROVEN: Its run on the old code broke: something ended it/],
    ["sees nothing of the check's", /^ok: Fails on the old code: a check in it didn't hold/],
    ["sees nothing of GitHub's", /^ok: Fails on the old code: a check in it didn't hold/],
    ["is helped", /^ok: Fails on the old code: a check in it didn't hold/],
    ["ends its run there", /^UNPROVEN: Its run on the old code broke/],
    [
      "waits",
      /^ok: Fails on the old code before any check in it: it ran out of time \(Test timeout of 15000ms/,
    ],
    ["a > b > c > d", /^ok: Fails on the old code: a check in it didn't hold/],
  ])("tells of %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });

  it("doesn't take a name that differs from copy to copy for a new row", () => {
    expect(pr.text).toMatch(
      /UNPROVEN: [^\n]* no test by this name[^\n]*\n( {4}[^\n]*\n)* {4}"runs in \//,
    );
  });

  it("catches a test file no tool runs, however it is spelt", () => {
    expect(pr.text).toMatch(/"src\/odd\.spec\.tsx": Proves nothing: neither .* runs a test in it/);
  });
});

it("compares with the code the PR started from, not with what its base branch has since", async () => {
  const steep = { "src/size.ts": "export const size = () => 2;\n" };
  const { result, said } = await judged(
    { "src/size.ts": "export const size = () => 1;\n" },
    {
      ...steep,
      "test/size.test.ts": `${VITEST}import { size } from "../src/size.ts";
it("grew", () => { expect(size()).toBe(2); });
`,
    },
    null,
    steep,
  );
  expect(said("grew")).toMatch(/^ok: Fails on the old code/);
  expect(result).toBe("proved");
}, 60_000);

it("holds a PR of only tests and docs to passing there, and to noticing broken code", async () => {
  const { result, text, said } = await judged(
    { "src/size.ts": "export const size = () => 1;\n", "test/helper.ts": "export {};\n" },
    {
      "docs/size.md": "# Size\n",
      "test/helper.ts": "export const ONE = 1;\n",
      "test/size.test.ts": `${VITEST}import { size } from "../src/size.ts";
import { ONE } from "./helper.ts";
it("is one", () => { expect(size()).toBe(ONE); });
it("is called", () => { size(); expect(ONE).toBe(1); });
`,
    },
  );
  expect(text).toContain(
    "Nothing should change (this PR changes only tests, their helpers and docs)",
  );
  expect(said("is one")).toMatch(
    /^ok: It passes on the old code, and it fails once the code is broken/,
  );
  expect(said("is called")).toMatch(
    /^FAILED: Proves nothing\. It passes on the old code, but it still/,
  );
  expect(result).toBe("failed");
}, 60_000);

describe("work where nothing should change", () => {
  let pr: Judged;

  beforeAll(async () => {
    const parse = "export const parse = (text: string) => Number(text);\n";
    const total =
      'import { parse } from "./parse.ts";\nexport const total = (a: string) => parse(a) + 1;\n';
    const first = `const first = (): { go(): void } | null => { return null; };
export function start(): string {
  const found = first();
  if (found !== null) found.go();
  return "started";
}
`;
    pr = await judged(
      {
        "src/total.ts": `${parse}export const total = (a: string) => parse(a) + 1;\n`,
        "src/start.ts": first,
        "src/shout.ts": "export const shout = (s: string) => s.toUpperCase();\n",
      },
      {
        "src/parse.ts": parse,
        "src/shout.ts": "export const shout = (s: string) => s.toUpperCase() + '!';\n",
        "src/total.ts": `${total}export const half = (n: number) => n / 2;\n`,
        "test/parse.test.ts": `${VITEST}import { parse } from "../src/parse.ts";
it("parses", () => { expect(parse("1")).toBe(1); });
it("only calls it", () => { parse("1"); expect(1).toBe(1); });
`,
        "test/total.test.ts": `${VITEST}import { half, total } from "../src/total.ts";
import { start } from "../src/start.ts";
import { shout } from "../src/shout.ts";
it("excuses itself", () => { void half; expect(shout("a")).toBe("A!"); });
it("halves", () => { expect(half(4)).toBe(2); });
it("adds one", () => { expect(total("1")).toBe(2); });
it("only starts", () => { start(); expect(1).toBe(1); });
`,
      },
      "the PR's title says refactor",
    );
  }, 60_000);

  it.each([
    [
      "parses",
      /^APART: The old code has no src\/parse\.ts, so it can't run there, and whatever else it checks wasn't compared, and it fails once/,
    ],
    ["excuses itself", /^FAILED: Nothing should change here, so it must pass on the old code, but/],
    [
      "only calls it",
      /^FAILED: Proves nothing\. .* it still passes with the code it covers broken/,
    ],
    ["halves", /^APART: The old code has no half in src\/total\.ts, .* and it fails once/],
    ["adds one", /^ok: It passes on the old code, and it fails once the code is broken/],
    [
      "only starts",
      /^UNPROVEN: .* breaking the code it covers only crashed it, and no check in it noticed/,
    ],
  ])("tells of %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });
});
