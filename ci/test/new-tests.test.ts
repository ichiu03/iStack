// The new-tests check on small repos, running real Vitest and Playwright in its copies.
import { execFileSync } from "node:child_process";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { checkNewTests } from "../new-tests/check.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const VITEST = 'import { expect, it } from "vitest";\n';

const CONFIG = {
  "package.json": '{ "type": "module" }',
  "vitest.config.ts": 'export default { test: { include: ["test/**/*.test.ts"] } };\n',
  "playwright.config.ts": 'export default { testDir: "e2e" };\n',
  "tsconfig.build.json": JSON.stringify({
    compilerOptions: {
      ...{ rootDir: ".", outDir: "dist", module: "nodenext", target: "es2024" },
      ...{ types: [], strict: true },
    },
    include: ["src"],
  }),
};

type Files = Record<string, string>;

/** A repo with a commit of `before` and one of `after` on top, and what the check says of it. */
async function judged(before: Files, after: Files, unchanged: string | null = null) {
  const repo = await tempDir();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), text);
    }
    git("add", "-A", "--", ...Object.keys(files));
    git("commit", "-q", "-m", "files");
  };
  git("init", "-q");
  await symlink(join(ROOT, "node_modules"), join(repo, "node_modules"));
  await commit({ ...CONFIG, ...before });
  await commit(after);
  const scratch = await tempDir();
  const { result, text } = checkNewTests({
    repo,
    scratch,
    base: "HEAD~1",
    head: "HEAD",
    unchanged,
  });
  /** The finding over a test's name, less its file: "FAILED: Passes on the old code..." */
  const said = (test: string) => {
    const lines = text.split("\n");
    const at = lines.indexOf(`    ${JSON.stringify(test)}`);
    const finding = lines.slice(0, Math.max(at, 0)).findLast((line) => !line.startsWith(" "));
    return finding?.replace(/: "[^"]+":/, ":") ?? null;
  };
  return { result, text, said, left: await readdir(scratch) };
}

type Judged = Awaited<ReturnType<typeof judged>>;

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
it("is slow there", async () => { await new Promise((r) => tax && r(0)); expect(1).toBe(1); }, 50);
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
    expect(pr.left.filter((name) => !name.endsWith("-results.json"))).toEqual([]);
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
      /^ok: Fails on the old code: what it tests isn't there yet \(tax is not a function\)/,
    ],
    ["is slow there", /^ok: Fails on the old code: it ran out of time/],
    [
      "parses",
      /^ok: Fails on the old code: it can't load there, because what it tests doesn't exist/,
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
      /"other\/lost\.test\.ts": Proves nothing: .* don't run it\.\n +the whole file/,
    );
  });
});

describe("work where nothing should change", () => {
  let pr: Judged;

  beforeAll(async () => {
    pr = await judged(
      { "src/price.ts": `${PRICE}export const RATE = 2;\n` },
      {
        "src/price.ts": `${PRICE.replace("(sum, one) => sum + one", "(a, b) => a + b")}export const RATE = 2;\nexport const extra = 1;\n`,
        "test/price.test.ts": `${VITEST}import { execFileSync } from "node:child_process";
import { extra, label, RATE, total } from "../src/price.ts";
${ADDS}it("calls it", () => { total([1]); expect(1).toBe(1); });
it("reads a number", () => { expect(RATE).toBe(2); });
it("is new", () => { expect(extra).toBe(1); });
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
      /^ok: Passes on the old code, and fails once the code is broken: src\/price\.ts:1, an/,
    ],
    ["runs it apart", /^ok: Passes on the old code, and fails once .* src\/price\.ts:[34], a/],
    ["shows cheap", /^ok: Passes on the old code, and fails once .* src\/price\.ts:[34], a/],
  ])("shows %s failing on broken code", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });

  it.each([
    ["calls it", /^FAILED: Proves nothing: it still passes with the code it covers broken/],
    [
      "is new",
      /^FAILED: Nothing should change here, so it must pass on the old code, but it fails/,
    ],
    ["reads a number", /^UNPROVEN: .*there was no sensible way to break the code it covers\./],
  ])("doesn't pass %s", (test, words) => {
    expect(pr.said(test)).toMatch(words);
  });
});

it("is inconclusive, not a pass, when all that's wrong is that it can't tell", async () => {
  const { result, text } = await judged(
    { "src/rate.ts": "export const RATE = 2;\n" },
    {
      "test/rate.test.ts": `${VITEST}import { RATE } from "../src/rate.ts";
it("reads a number", () => { expect(RATE).toBe(2); });
`,
    },
    "ticket 4 is a refactor",
  );
  expect(result).toBe("inconclusive");
  expect(text).toMatch(/^Inconclusive, which isn't a pass/);
}, 60_000);
