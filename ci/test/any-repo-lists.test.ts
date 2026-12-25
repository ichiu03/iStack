// What the guard holds by its name in any repo: every test, by the pattern the reviewer's hunt for dodges
// goes by too, and the settings of what tests and lints it.
import { expect, it } from "vitest";
import { TESTS } from "../check-files.ts";
import { protectedChanges } from "../test-guard.ts";

const held = (...fields: string[]) => protectedChanges(`${fields.join("\0")}\0`).length === 1;

it.each([
  "src/__tests__/list.ts",
  "tests/helper.ts",
  "tests/fixtures/wanted.json",
  "packages/web/tests/setup.js",
  "spec/list.js",
  "src/specs/list.mts",
])("a change to a test, or to what one uses, needs the label: %s", (path) => {
  expect(TESTS.some((one) => one.test(path))).toBe(true);
  expect([held("M", path), held("D", path), held("R100", path, "docs/x.md")]).toEqual([
    ...[true, true, true],
  ]);
  expect(held("A", path)).toBe(false); // a new test is free
  // It is one whose name only looks like that.
  expect(held("M", path.replace(/(__tests__|tests|specs?)\//, "con$1/"))).toBe(false);
});

it.each([
  ...["vitest.config.mts", "vitest.config.js", "vitest.workspace.ts", "vitest.setup.ts"],
  ...["vitest-setup.ts", "vitest.config.unit.ts", "jest.config.js", "jest.config.json"],
  ...["jest.setup.js", "jest.globalSetup.ts", "jest.preset.cjs", "playwright.config.mjs"],
  ...["playwright-ct.config.ts", "eslint.config.js", "eslint.config.mts", ".eslintrc"],
  ...[".eslintrc.cjs", ".eslintrc.yml", ".eslintignore", "biome.config.js"],
])("a change to test or lint settings needs the label, and so does adding them: %s", (name) => {
  for (const path of [name, `packages/web/${name}`]) {
    expect([held("M", path), held("D", path), held("A", path)]).toEqual([true, true, true]);
    expect(held("R100", "docs/x.txt", path)).toBe(true);
  }
  const beside = ["src/eslint-rule.ts", "docs/playwright.md", "src/vitest.ts", "vite.config.ts"];
  expect(beside.filter((path) => held("M", path))).toEqual([]);
});

// `tests/` alone made it a new test like any other, which is free.
it("a new name that differs from a held one only in case needs the label in a test folder too", () => {
  expect(["test/a.test.TS", "tests/a.test.TS"].map((path) => held("A", path))).toEqual([
    ...[true, true],
  ]);
});
