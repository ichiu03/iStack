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
        "src/looks.ts": 'export const LOOKS = ["plain", "warm"];\nexport const size = () => 1;\n',
        "test/looks.test.ts": `${VITEST}import { size } from "../src/looks.ts";
it("was here", () => { expect(size()).toBeGreaterThan(0); });
`,
      },
      {
        "src/looks.ts":
          'export const LOOKS = ["plain", "warm", "dark"];\nexport const size = () => 2;\n',
        "test/looks.test.ts": `${VITEST}import { LOOKS, size } from "../src/looks.ts";
it("was here", () => { expect(size()).toBeGreaterThan(0); });
it("was here", () => { expect(size()).toBe(2); });
it("twice", () => { expect(size()).toBe(2); });
it("twice", () => { expect(size()).toBe(2); });
it.each(LOOKS)("draws %s", (look) => { expect(look + size()).toMatch(/2$/); });
it("sees nothing of GitHub's", () => {
  const theirs = Object.keys(process.env).filter((name) => name.startsWith("GITHUB_"));
  expect([size(), ...theirs]).toEqual([2]);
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
    ["draws dark", /^APART: The old code's list has no such row/],
    ["sees nothing of GitHub's", /^ok: Fails on the old code: a check in it didn't hold/],
    ["is helped", /^ok: Fails on the old code: a check in it didn't hold/],
    ["ends its run there", /^UNPROVEN: Its run on the old code broke/],
    ["waits", /^ok: Fails on the old code: it ran out of time \(Test timeout of 15000ms/],
    ["a > b > c > d", /^ok: Fails on the old code: a check in it didn't hold/],
  ])("tells of %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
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
      },
      {
        "src/parse.ts": parse,
        "src/total.ts": `${total}export const half = (n: number) => n / 2;\n`,
        "test/parse.test.ts": `${VITEST}import { parse } from "../src/parse.ts";
it("parses", () => { expect(parse("1")).toBe(1); });
it("only calls it", () => { parse("1"); expect(1).toBe(1); });
`,
        "test/total.test.ts": `${VITEST}import { half, total } from "../src/total.ts";
import { start } from "../src/start.ts";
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
      /^APART: The old code has no src\/parse\.ts, so it can't be run there, and it fails once/,
    ],
    ["only calls it", /^FAILED: Proves nothing: it still passes with the code it covers broken/],
    ["halves", /^APART: The old code has no half in src\/total\.ts, .* and it fails once/],
    ["adds one", /^ok: It passes on the old code, and it fails once the code is broken/],
    ["only starts", /^UNPROVEN: .* breaking the code only crashed it, and no check in it noticed/],
  ])("tells of %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });
});
