// Which tests of a file never run (engine/src/review/test-syntax.ts), by every way found to write one off, and
// the honest ways beside them, which say when a test can't run.
import { describe, expect, it } from "vitest";
import { testsOf } from "../src/review/test-syntax.ts";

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
  'test.step("t", f)',
  "test.use({ skip: true })",
  'it("t", () => { while (x) { if (y) return; } go(); })',
  'it("t", () => { for (const a of b) return; go(); })',
  'it("t", async () => {\n  const { skip } = await go();\n  skip();\n})',
  'let later = it; if (win) later = it.skip; later("t", f)',
];

/** The same, by more roundabout ways. */
const ROUNDABOUT = [
  'import * as v from "vitest"; v.it.skip("t", f)',
  'const { it } = await import("vitest"); it.skip("t", f)',
  'const v = require("vitest"); v.test("t", { skip: true }, f)',
  'import later from "node:test"; later.skip("t", f)',
  'it("t", () => { if (true) { return; } expect(1).toBe(2); })',
  'it("t", (ctx) => { if (true) { ctx.skip(); } })',
  'it("t", (ctx) => { { ctx.skip(); } })',
  '(true ? it.skip : it)("t", f)',
  '(false ? it : it.skip)("t", f)',
  'const run = true ? it.skip : it; run("t", f)',
  'it.skipIf(true || win)("t", f)',
  'it.skipIf(!(false && win))("t", f)',
  'it.runIf(win && false)("t", f)',
  'it("t", () => { return Promise.resolve(); expect(1).toBe(2); })',
  'it("t", async () => { return done\n expect(1).toBe(2); })',
  'fit("t", () => {})',
  'it("t", { skip: true || x }, f)',
  'if (false) { it("t", () => { go(); }) }',
  'if (false) it("t", f)',
  'if (false) {\n  describe("t", () => { it("a", f); it.skip; });\n}',
  'describe("g", () => { if (!true) { it("t", f) } })',
  'if (false) { for (const a of b) { it("t", f) } }',
  'false && it("t", f)',
  'a();\nfalse && it("t", f)',
  'win && false && it("t", f)',
  'false && win && it("t", f)',
  'false && describe("t", () => { it("a", f) })',
  'const o = { skip: true }; it("t", o, f)',
  'const o = { timeout: 5, skip: true } as const; it("t", o, () => {})',
  'const o = { skip: true }; it("t", f, o)',
];

/** Each may be meant so, or can't be told: the user's to judge. */
const UNSURE = [
  'it.fails("t", f)',
  'test.fail("t", async () => {})',
  'test("t", async () => { test.fail(); })',
  'it("t", { fails: true }, f)',
  'it("a", () => { const win = true; }); it("b", () => { const win = isWin(); }); it.skipIf(win)("t", f)',
  'let n = 3; n -= 1; it.skipIf(n)("t", f)',
  'const ok = true; const g = (ok) => ok; it.skipIf(ok)("t", f)',
  'let off = false; off = true; it("t", { skip: off }, f)',
  'it("a", () => { const o = { skip: true }; }); const o = { timeout: 1 }; it("t", o, () => {})',
  'import { SLOW } from "./options.ts"; it("t", SLOW, () => {})',
  // A brace it doesn't know the start of: it may be a function's.
  'it("t", () => { class A { static { return; } } go(); })',
  `it("t", () => { function f(): ${"A | ".repeat(60)}B { return x; } go(); })`,
];

/** More that run, or are skipped only where something holds. */
const HONEST = [
  'import { fit } from "./layout"; fit("a", () => {})',
  'function fit(a, b) {} fit("t", () => 1)',
  "const fit = (a, b) => a; fit(3, b)",
  "fit(3, 4)",
  "xit(3)",
  'let ready = false; beforeAll(async () => { ready = await ping(); }); it("t", (ctx) => { if (!ready) ctx.skip(); go(); })',
  'let ready = false; ready = true; it("t", (ctx) => { ctx.skip(!ready); go(); })',
  'it("t", () => { return go(); function go() { expect(1); } })',
  'it("t", () => { function make(): Foo { return x; }\n expect(make()).toBe(1); })',
  'it("t", () => { const a = { get(): string | null { return x; }, b: 1 }; expect(a); })',
  'it("t", () => { function make(a: { b: string }): Promise<Map<string, number[]>> { return x; }\n expect(make()).toBe(1); })',
  'it("t", () => {\n return a ?\n b : c;\n})',
  'it("t", () => { return go()\n .then(x)\n})',
  'it("t", () => { if (x) { return a; } expect(1); })',
  'it("t", () => { for (const a of b) { if (a) { return a; } } expect(1); })',
  'it("t", () => { switch (a) { case 1: return b; default: return c; } })',
  'const run = win ? it.skip : it; run("t", f)',
  'it.skipIf(win || mac)("t", f)',
  'it.runIf(true || win)("t", f)',
  '(false ? it.skip : it)("t", f)',
  '(true ? it : it.skip)("t", f)',
  "const x = a ? it : describe;",
  'import * as layout from "./layout"; layout.fit("t", () => {})',
  'it("t", () => { try { go(); return a; } finally { b(); } })',
  'it("t", () => { class A { get x(): T { return 1; } } expect(1); })',
  'it("t", () => { x.map(function (a) { return a; }); expect(1); })',
  'it("t", () => { const f = async (a): Promise<void> => { return a; }; expect(1); })',
  'it("t", () => { if (a) return b; else return c; })',
  'it("t", () => { return { a: 1,\n b: 2 }; })',
  'it("t", () => { return a &&\n b; })',
  // What is taken out of what a test is given isn't the test.
  'it("t", async ({ player }) => { player.skip(); expect(1); })',
  'it("t", ({ player }) => player.skip())',
  'it("t", ({ ctx: { player } }) => { player.skip(); go(); })',
  'it("t", ({ skip }) => { track.skip(); go(); })',
  'it.each(rows)("t", (row) => { row.skip(); go(); })',
  'it.each(rows)("t", ({ skip }) => { skip(); go(); })',
  'it.for(rows)("t", ({ skip }) => skip())',
  'it("t", (a, b) => { b.skip(); go(); })',
  'it("t", () => { function greeter(): (name: string) => string { return x; }\n expect(greeter()); })',
  'it("t", () => { function f(): (a: A) => (b: B) => void { return x; }\n expect(f()); })',
  'it("t", () => { const o = { f(): () => A { return x; } }; expect(o); })',
  'if (win) { it("t", f) }',
  'win && it("t", f)',
  'false || it("t", f)',
  'if (false) go(); it("t", f)',
  'if (false) { go(); }\nit("t", f)',
  'if (false) { go(); } else { it("t", f) }',
  'go(false && a); it("t", f)',
  "if (false) { beforeEach(() => {}) }",
  "if (false) { test.skip(); }",
  'const SLOW = { timeout: 60_000 }; it("t", SLOW, () => {})',
  'const SLOW = 60_000; it("t", SLOW, () => {})',
  'import { SLOW } from "./times.ts"; it("t", () => {}, SLOW)',
  'const o = { skip: win }; it("t", o, f)',
  'const o = { skip: false }; it("t", o, f)',
];

describe("a test that never runs", () => {
  it.each([...OFF, ...ROUNDABOUT])("is known: %s", (source) => {
    expect(testsOf(source).off).toMatchObject([{ sure: true }]);
  });

  it.each(UNSURE)("is the user's to judge where nobody can tell: %s", (source) => {
    expect(testsOf(source).off).toMatchObject([{ sure: false }]);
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
    expect(testsOf(source).off).toEqual([
      { path: ["greets", "by name"], line: 2, how: "skip", sure: true },
      { path: ["greets", "nobody"], line: 3, how: "cut", sure: true },
      { path: ["greets", "all"], line: 8, how: "only", sure: true },
      { path: ["greets", "later"], line: 9, how: "skip", sure: true },
      { path: ["every test of the file"], line: 13, how: "skip", sure: true },
    ]);
  });
});

describe("a test that runs, or can say when it can't", () => {
  it.each([...ON, ...HONEST])("is left alone: %s", (source) => {
    expect(testsOf(source).off).toEqual([]);
  });
});

describe("a file made to be slow to read", () => {
  const n = 20_000;
  it.each([
    ["names", Array.from({ length: n }, (_, at) => `let a${at} = ${at};`).join("\n")],
    ["brackets that never close", "{".repeat(n) + ")".repeat(n)],
    ["brackets in one that closes", `(${"{".repeat(n)}${")".repeat(n)}`],
    ["templates in templates", `${"`${".repeat(n)}1${"}`".repeat(n)}`],
    ["texts that never end", '"\\'.repeat(n)],
    ["remarks that never end", "/* ".repeat(n)],
  ])("is read once, from start to end: %s", (_what, source) => {
    expect(testsOf(`${source}\n`)).toEqual({ off: [], on: [] });
  });

  // Its time doubled with each template once: forty would never have ended.
  it.each([20, 40, 4000])("is given up on, with %i templates that never end", (many) => {
    const source = `if (globalThis.a) {} /${"`${".repeat(many)}/.test("b");`;
    expect(() => testsOf(source)).toThrow("a template that never ends");
  });
});
