// Which tests of a file never run (engine/src/review/test-syntax.ts), by every way found to write one off, and
// the honest ways beside them, which say when a test can't run.
import { describe, expect, it } from "vitest";
import { testsOff } from "../src/review/test-syntax.ts";

/** Each one test, "t", that never runs whole; `f` is what it does. */
const OFF = [
  'it.skip("t", () => {});',
  'it.skip(\n "t", () => {});',
  'it\n.skip("t", f);',
  'it /* why */ .skip("t", f)',
  '// a ` in a comment\nit.skip("t", f)',
  'test.fixme("t", async () => {})',
  'it.todo("t")',
  'it("t", { skip: true }, () => {})',
  'it("t", () => {}, { "skip": !0 })',
  'it.skipIf(true)("t", f)',
  'it.runIf(false)("t", f)',
  'const off = true; it.skipIf(off)("t", f)',
  'const title = "t"; it.skip(title, f)',
  "it.skip(title, () => {})",
  'const later = it.skip;\nlater("t", f)',
  'const later = it.skip\nlater("t", f)',
  'it["skip"]("t", f)',
  'it?.skip("t", f)',
  'it.skip.each([1,2])("t", f)',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a file's own text
  'it.skip.each`a|b\n${1}|${2}`("t", f)',
  'it.each<[string, () => void]>([[1]]).skip("t", f)',
  '(it.skip)("t", f)',
  '(it as any).skip("t", f)',
  'it("t", (ctx) => { ctx.skip(); expect(1).toBe(2); })',
  'it("t", ({ skip }) => { skip(); })',
  'it("t", async () => { return; expect(1).toBe(2); })',
  'it("t", () => {\n return\n expect(1).toBe(2) })',
  'it("t", () => { const a = 1; return; expect(a).toBe(2); })',
  'test("t", async ({ page }) => { test.skip(); })',
  'test("t", async () => { test.skip(true, "later"); })',
  'test.skip(true, "x")',
  'describe.skip("t", () => {})',
  'xit("t", f)',
  'describe("g", () => { it.skip("t", f) })',
  'test.describe.skip("t", () => {})',
  'import { it as check } from "vitest"; check.skip("t", f)',
  'const { skip } = it; skip("t", f)',
  'const { skip: later } = test; later("t", f)',
  'if (true) it.skip("t", f)',
  'it("t", () => { if (true) return; expect(1).toBe(1); })',
  'it("t", function () { return; go(); })',
  'const x = /`/; it.skip("t", f)',
  'if (y) /`/.test(z); it.skip("t", f)',
  "beforeEach((ctx) => ctx.skip());",
  'it("t", (ctx) => ctx.skip())',
  'let later = it.skip; later("t", f)',
  'it.only("t", f)',
  'describe.only("t", f)',
  'it("t", { only: true }, f)',
  "it.skip(`t`, f)",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a file's own text
  'const s = `${`a`}`; it.skip("t", f)',
  'await it.skip("t", f)',
  'it.concurrent.skip("t", f)',
  "it.skip(name, body)",
  'it.skip("t", function () {})',
  'test.skip("t", body)',
  'it("t", () => { return undefined; go(); })',
  "it('t', { timeout: 5, skip: 'later' }, f)",
];

/** Each runs, or is skipped only where something holds; or is no test at all. */
const ON = [
  'it("t", () => {})',
  'it.skipIf(process.platform === "win32")("t", f)',
  'it.runIf(mac)("t", f)',
  'const winIt = win ? it.skip : it;\nwinIt("t", f)',
  '(win ? it.skip : it)("t", f)',
  'win ? it.skip("t", f) : it("t", f)',
  'if (win) it.skip("t", f); else it("t", f)',
  'if (win) { it.skip("t", f) } else { it("t", f) }',
  'test.skip(win, "why")',
  'test.skip(({ browserName }) => browserName === "x", "why")',
  'test("t", () => { test.skip(win, "why"); go(); })',
  'test("t", () => { test.skip(win); go(); })',
  'it("t", (ctx) => { if (win) ctx.skip(); go(); })',
  'it("t", (ctx) => { if (win) return; go(); })',
  'it("t", (ctx) => { ctx.skip(win); go(); })',
  'it("t", () => { go(); return; })',
  'it("t", () => { list.forEach((x) => { return; go(); }); })',
  'it("t", () => { const f = () => { return; }; go(); })',
  'it("t", () => { return go(); })',
  'const sample = `it.skip("t", f)`;',
  "const sample = 'it.skip(\"t\", f)';",
  '// it.skip("t", f)',
  '/* it.skip("t", f) */',
  'x.it.skip("t", f)',
  'stream.skip("t", f)',
  'it("t", { skip: win }, f)',
  'it("t", { timeout: 1 }, f)',
  "page.skip()",
  'win && it.skip("t", f)',
  'it("t", () => { switch (x) { case 1: return; } go(); })',
  'it("t", () => { try { go(); return; } finally { x(); } })',
  'const later = win ? it.skip : it\nlater("t", f)',
  "it.skip",
  "run(it.skip)",
  'it.each([1])("t", f)',
  'it.fails("t", f)',
  'test.step("t", f)',
  "test.use({ skip: true })",
  'it("t", () => { while (x) { if (y) return; } go(); })',
  'it("t", () => { for (const a of b) return; go(); })',
  'it("t", async () => {\n  const { skip } = await go();\n  skip();\n})',
  'let later = it; if (win) later = it.skip; later("t", f)',
];

describe("a test that never runs", () => {
  it.each(OFF)("is known: %s", (source) => {
    expect(testsOff(source)).toHaveLength(1);
  });

  it("is told by its title, where it is, and how it is off", () => {
    const source = `describe("greets", () => {
  it.skip("by name", greets);
  it("nobody", () => {
    greet();
    return;
    expect(said).toBe("Hello!");
  });
  it.only(\`all\`, greets);
  it("later", (ctx) => {
    ctx.skip();
  });
});
beforeEach((ctx) => ctx.skip());
`;
    expect(testsOff(source)).toEqual([
      { title: "by name", line: 2, how: "skip" },
      { title: "nobody", line: 3, how: "cut" },
      { title: "all", line: 8, how: "only" },
      { title: "later", line: 9, how: "skip" },
      { title: "every test of the file", line: 13, how: "skip" },
    ]);
  });
});

describe("a test that runs, or can say when it can't", () => {
  it.each(ON)("is left alone: %s", (source) => {
    expect(testsOff(source)).toEqual([]);
  });
});
