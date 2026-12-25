// A test turned off where a reader of its file may lose it: in the code of an element or a template, or after
// a sign or a remark's end that is easily read wrong. It is found, or the file is said to be unreadable.
import { describe, expect, it } from "vitest";
import { testsOf } from "../src/review/test-syntax.ts";

const OFF = 'it.skip("off", () => {});';
const offIn = (source: string, isPage: boolean) =>
  testsOf(isPage ? { page: source } : source).off.map(({ path }) => path.at(-1));
/** The same before and after it, so that what is opened by the first is closed by the second. */
const between = (text: string) => `${text}\n${OFF}\n${text}\n`;

describe("a test that is off in a page's file", () => {
  it.each([
    ["in an element's value", `export default (<>{describe("a", () => { ${OFF} })}</>);`],
    ["alone in an attribute", '<Suite run={() => { it.only("alone", () => {}); }} />'],
    ["by an option", '<Suite run={() => { it("a", { skip: true }, () => {}); }} />'],
    ["by another name", '<Suite run={() => { const { skip } = it; skip("a", () => {}); }} />'],
    ["by its own name", '<Suite run={() => { xit("a", () => {}); }} />'],
    ["by a name in brackets", `<Suite run={() => { it["skip"]("a", () => {}); }} />`],
  ])("is the user's to judge %s", (_where, page) => {
    expect(() => testsOf({ page })).toThrow("a test that may be off where this can't see it");
  });

  it("is the user's to judge too when only a remark names one, as an element may take in more than it is", () => {
    expect(() => testsOf({ page: `// Not it.skip.\n${OFF}` })).toThrow("where this can't see it");
  });

  it.each([
    ["a type's own call", between("interface Pick { <T>(items: T[]): T; /* <b>x</b></T>'s ` */ }")],
    ["what is thrown", between("function a() { throw <p>`</p>; }")],
    ["what is compared", between("a instanceof <p>`</p>;")],
    ["a remark before a tag's name", between("a = <// x\np>`</p>;")],
    ["an attribute called extends", between("a = <T extends >`</T>;")],
    ["what an if does", between("if (a) <p>`</p>;")],
    ["a sum's second sign", between("a = 1 << <p>`</p>;")],
    ["a choice given a type", between("a = <Select<Option> options={o} note='`' />;")],
    ["a type that is a function", between("type A = <T>(items: T[]) => JSX.Element;")],
    ["a call given a type", between("const A = styled(X)<Props>`color: red`;")],
    ["a function's constant type", between("a = <const T extends string>(a: T) => a;")],
  ])("is found after %s", (_what, page) => {
    expect(offIn(page, true)).toEqual(["off"]);
  });

  it("is the user's to judge after an element whose end has another name", () => {
    expect(() => testsOf({ page: `a = <p>x</i>;\n${OFF}` })).toThrow(/never ends/);
  });
});

describe("a test that is off in a plain file", () => {
  it.each([
    ["a return alone", "\r"],
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
  ])("is found after a remark that ends with %s", (_what, end) => {
    expect(offIn(`// first${end}${OFF}`, false)).toEqual(["off"]);
  });

  it.each([
    ["is thrown", "function a() { throw /`/; }"],
    ["is compared", "a instanceof /`/;"],
    ["comes after a loop's end", "for (;;) { break\n/`/ }"],
    ["a loop that waits does", "for await (const a of b) /`/.test(a);"],
  ])("is found after a pattern that %s", (_what, text) => {
    expect(offIn(between(text), false)).toEqual(["off"]);
  });

  it.each([
    ["after a block", "if (a) {} /`/.test(b);"],
    ["after a line with no end", "let a: string\n/`/.test(b);"],
    ["after a count", "a++ / `b/`;"],
    ["after a value that is there", "a! / `b/`;"],
    ["after a type", "a<string> / 2 } /`/;"],
  ])("is the user's to judge where a sign may start a pattern: %s", (_what, text) => {
    expect(() => testsOf(between(text))).toThrow("what may be a pattern or a division");
  });

  it("is the user's to judge in a template's value, in a pattern, or by a letter's number", () => {
    const hidden = "a test that may be off where this can't see it";
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a file's own text
    expect(() => testsOf('const a = `${it.skip("a", f)}`;')).toThrow(hidden);
    expect(() => testsOf('a = / 2; it.skip("a", f); 4 /;')).toThrow(hidden);
    for (const name of ["\\u0073kip", "\\u{73}kip"])
      expect(() => testsOf(`it.${name}("a", f);`)).toThrow("a letter by its number");
  });

  it("isn't asked about where a text, a remark or a template only tells of one", () => {
    const told = `// ${OFF}\nconst a = '${OFF}';\nconst b = \`\n${OFF}\n\`;\nc = /it\\.skip\\(/;`;
    expect(offIn(told, false)).toEqual([]);
  });
});
