// The new-tests check on small repos, running real Vitest and Playwright in its copies.
import { beforeAll, describe, expect, it } from "vitest";
import { type Judged, judged, VITEST } from "./new-tests-repo.ts";

const PRICE = `export const total = (prices: number[]) => prices.reduce((sum, one) => sum + one, 0);
export function label(price: number): string {
  if (price > 100) return "dear";
  return "cheap";
}
`;
const ADDS = 'it("adds", () => { expect(total([1, 2])).toBe(3); });\n';
const PRICES = `${VITEST}import { label, total } from "../src/price.ts";\n`;

describe("work that changes something", () => {
  let pr: Judged;

  beforeAll(async () => {
    pr = await judged(
      {
        "src/price.ts": PRICE,
        "test/price.test.ts": `${PRICES}${ADDS}it("old title", () => { expect(label(1)).toBe("cheap"); });\n`,
      },
      {
        "src/price.ts": `${PRICE.replace('"dear"', '"steep"')}export const tax = (n: number) => n * 2;\n`,
        "src/parse.ts": "export const parse = (text: string) => Number(text);\n",
        "test/price.test.ts": `${VITEST}import { label, tax, total } from "../src/price.ts";
${ADDS}it("new title", () => { expect(label(1)).toBe("cheap"); });
it("says steep", () => { expect(label(101)).toBe("steep"); });
it("taxes", () => { expect(tax(1)).toBe(2); });
it("adds three", () => { expect(total([1, 2, 3])).toBe(6); });
it("is slow there", async () => { await new Promise((r) => tax && r(0)); expect(tax(1)).toBe(2); }, 500);
it.skip("comes later", () => { expect(tax(2)).toBe(4); });
it("only runs", () => { tax(1); });
it("skips itself", (t) => { if (!tax) t.skip(); expect(tax(1)).toBe(2); });
it("never worked", () => { expect(tax(1)).toBe(3); });
`,
        "test/parse.test.ts": `${VITEST}import { parse } from "../src/parse.ts";
it("parses", () => { expect(parse("1")).toBe(1); });
`,
        "test/only.test.ts": `${VITEST}import { tax } from "../src/price.ts";
it.only("focused", () => { expect(tax(1)).toBe(2); });
it("switched off", () => { expect(tax(1)).toBe(2); });
`,
        "other/lost.test.ts": `${VITEST}it("lost", () => { expect(1).toBe(1); });\n`,
        "e2e/window.spec.ts": `import { expect, test } from "@playwright/test";
import { label } from "../src/price.ts";
test("shows steep", () => { expect(label(101)).toBe("steep"); });
test("shows cheap", () => { expect(label(1)).toBe("cheap"); });
test("shows nothing", () => { label(1); });
`,
      },
    );
  }, 60_000);

  it("fails, in plain words, and leaves nothing behind", () => {
    expect(pr.result).toBe("failed");
    expect(pr.text).toMatch(/^Failed: some new tests don't prove anything\.\n/);
    expect(pr.left).toEqual([]);
  });

  it.each([
    ["adds three", /^FAILED: Passes on the old code/],
    ["shows cheap", /^FAILED: Passes on the old code/],
    ["comes later", /^FAILED: Proves nothing: it is skipped\./],
    ["only runs", /^FAILED: Proves nothing: it has no assertion/],
    ["shows nothing", /^FAILED: Proves nothing: it has no assertion/],
    ["focused", /^FAILED: Proves nothing yet: it is focused with \.only/],
    ["switched off", /^FAILED: Proves nothing: it is skipped, because the file is focused/],
    ["skips itself", /^FAILED: Proves nothing: it skips itself on the old code/],
    ["never worked", /^FAILED: It fails on this PR's own code too: a check in it didn't hold/],
  ])("catches %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });

  it.each([
    ["says steep", /^ok: Fails on the old code: a check in it didn't hold \(expected 'dear'/],
    ["shows steep", /^ok: Fails on the old code: a check in it didn't hold/],
    [
      "taxes",
      /^ok: Fails on the old code before any check in it: what it tests isn't there yet \(tax is not a function\), and it fails once the code is broken: src\/price/,
    ],
    ["is slow there", /^ok: Fails on the old code before any check in it: it ran out of time/],
    [
      "parses",
      /^ok: Can't load on the old code, because what it tests doesn't exist yet .* fails once/,
    ],
  ])("passes %s, and says how it failed there", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });

  it("asks nothing of a test that was there before, or only retitled", () => {
    expect([pr.said("adds"), pr.said("new title")]).toEqual([null, null]);
    expect(pr.text).toContain("1 moved or retitled, not new.");
  });

  it("catches a file no test run picks up", () => {
    expect(pr.text).toMatch(
      /"other\/lost\.test\.ts": Proves nothing: neither .* runs a test in it\.\n +the whole file/,
    );
  });
});

describe("work where nothing should change", () => {
  let pr: Judged;

  beforeAll(async () => {
    pr = await judged(
      { "src/price.ts": `${PRICE}export const RATE = 2;\nexport const MARK = Symbol.for("m");\n` },
      {
        "src/price.ts":
          `${PRICE.replace("(sum, one) => sum + one", "(a, b) => a + b")}export const RATE = 2;\nexport const MARK = Symbol.for("m");\nexport const extra = 1;\n`.replace(
            "  return",
            '  if (price === 5) return "middling";\n  return',
          ),
        "test/price.test.ts": `${VITEST}import { execFileSync } from "node:child_process";
import { extra, label, MARK, RATE, total } from "../src/price.ts";
${ADDS}it("calls it", () => { total([1]); expect(1).toBe(1); });
it("reads a number", () => { expect(RATE).toBe(2); });
it("reads a symbol", () => { expect(MARK).toBe(Symbol.for("m")); });
it("is new", () => { expect(extra).toBe(1); });
it("wants another answer", () => { expect(label(5)).toBe("middling"); });
it("runs it apart", () => {
  const code = 'import("./src/price.ts").then((m) => console.log(m.label(1)))';
  expect(execFileSync("node", ["-e", code], { encoding: "utf8" })).toBe("cheap\\n");
});
`,
        "e2e/window.spec.ts": `import { expect, test } from "@playwright/test";
import { label } from "../src/price.ts";
test("shows cheap", () => { expect(label(1)).toBe("cheap"); });
`,
      },
      "the PR's title says refactor",
    );
  }, 60_000);

  it.each([
    [
      "adds",
      /^ok: It passes on the old code, and it fails once the code is broken: src\/price\.ts:1, an/,
    ],
    [
      "runs it apart",
      /^ok: It passes on the old code, and it fails once .* src\/price\.ts:[34], a/,
    ],
    ["shows cheap", /^ok: It passes on the old code, and it fails once .* src\/price\.ts:[34], a/],
  ])("shows %s failing on broken code", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });

  it.each([
    ["calls it", /^FAILED: Proves nothing\. .* it still passes with the code it covers broken/],
    [
      "wants another answer",
      /^FAILED: Nothing should change here, so it must pass on the old code, but it fails/,
    ],
    ["is new", /^FAILED: Nothing should change here, .* it fails there: a check in it didn't hold/],
    [
      "reads a symbol",
      /^UNPROVEN: .*it runs nothing of the code it covers that there is a sensible way to break\./,
    ],
  ])("doesn't pass %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });
});

it("is inconclusive, not a pass, when all that's wrong is that it can't tell", async () => {
  const { result, text } = await judged(
    { "src/rate.ts": 'export const RATE = Symbol.for("rate");\n' },
    {
      "test/rate.test.ts": `${VITEST}import { RATE } from "../src/rate.ts";
it("reads a symbol", () => { expect(RATE).toBe(Symbol.for("rate")); });
`,
    },
    "ticket 4 is a refactor",
  );
  expect(result).toBe("inconclusive");
  expect(text).toMatch(/^Inconclusive, which isn't a pass/);
}, 60_000);
