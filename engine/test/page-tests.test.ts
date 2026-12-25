// Tests of a web app's pages (`.test.tsx`), whose code has elements in it: iStack's readers of tests know them
// as they know plain ones, and say so where they can't judge one.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  greenWorld,
  PR_BODY,
  PR_REPO,
  type PrWorld,
  prFakeGh,
} from "../../test-support/pr-fake.ts";
import { skippedTests } from "../src/review/dodges.ts";
import { doneCheck } from "../src/review/done-check.ts";
import { readFacts } from "../src/review/facts.ts";
import { proofRefs } from "../src/review/markdown.ts";
import { placesIn } from "../src/review/plant.ts";
import type { ReviewInput } from "../src/review/port.ts";
import { testsOf } from "../src/review/test-syntax.ts";

const offIn = (page: string) => testsOf({ page }).off.map(({ path }) => path.join(" > "));

describe("the tests of a file with elements in it", () => {
  // In each, "off" never runs and "on" does: read as plain code, the element hides one or both.
  const AFTER = `\nit("on", () => {});\nit.skip("off", () => {});\n`;
  it.each([
    ["a text with a quote", `render(<p>Don't</p>);`],
    ["a text with a template's mark", "const a = <p>` and `</p>, b = <i>`</i>;"],
    ["a text over lines", `const a = (\n  <p>\n    It's "so"\n  </p>\n);`],
    ["a text that reads as a remark", "const a = <p>https://a.example /* <b>x</b></p>;"],
    ["one with nothing in it", `const a = <br />, b = <Box title='"' />;`],
    ["one with no name", "const a = <><p>It's</p><i>`</i></>;"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a file's own text
    ["values", "const a = <p id={`a${1}`} on={() => { go('}') }}>{b ? <i>it's</i> : `<`}</p>;"],
    ["a remark for a value", "const a = <p>{/* it's <b> */}</p>;"],
    ["a remark in its tag", 'const a = <p // it\'s\n  /* > */ id="a>b">`</p>;'],
    ["a dotted name and a spread", `const a = <A.B {...c} d-e="it's">'</A.B>;`],
    ["a value after another", "const a = <A k={id} b={<p>`</p>} {...c} d={<p>'</p>} />;"],
    ["one in a template's value", `const a = \`\${<p>\`</p>}\`;`],
    ["one that is exported", "export default <p>/* hi </p>;"],
    ["one with room in its tag", "const a = < /* > */ p>`</ p>;"],
    ["one that a function answers", `function A() { return <p>it's</p>; }`],
  ])("are all found after %s", (_what, element) => {
    const { off, on } = testsOf({ page: `${element}${AFTER}` });
    expect([off.map(({ path }) => path), on]).toEqual([[["off"]], [["on"]]]);
  });

  it("are found by their lines, and where a test draws a page itself", () => {
    const page = `it("draws", () => {
  render(
    <Page title="It's">
      {names.map((one) => <li key={one}>{one}'s</li>)}
    </Page>,
  );
  return;
  expect(screen).toBeDefined();
});
it.skip("later", () => render(<p>'</p>));
`;
    expect(testsOf({ page }).off).toEqual([
      { path: ["draws"], line: 1, how: "cut", sure: true },
      { path: ["later"], line: 10, how: "skip", sure: true },
    ]);
  });

  it("aren't lost to a sign that is no element's", () => {
    const types =
      "const id = <T,>(a: T) => a, one = <T extends object>(a: T) => a, two = <T = 1,>(a: T) => a;";
    const less = "if (a <b && c > d) go<string>(a);\nconst m = new Map<string, number>();";
    const own = `api.delete<User>("/x");\nfor (; n++ < 5; ) go(n! < m);`;
    expect(offIn(`${types}\n${less}\n${own}${AFTER}it("</T> </User>", () => {});`)).toEqual([
      "off",
    ]);
  });

  it("aren't guessed at where a type or a sum may be an element", () => {
    // A later text ends the type's name as an element's.
    for (const page of [
      "let a: <P>(p: { a: P }) => void;",
      "class A { a() {} <P>(p: P): P }",
      "if (a) <P>/*",
    ])
      expect(() => testsOf({ page: `${page}${AFTER}it("</P>", () => {}); /* */` })).toThrow();
  });

  it("aren't guessed at where an element never ends", () => {
    for (const page of [
      "const a = <p>;",
      "const a = <p",
      "const a = <p>{b</p>;",
      "a = <A b=<i/>/>",
    ])
      expect(() => testsOf({ page: `${page}${AFTER}` })).toThrow(/never ends/);
  });
});

describe("a change to a page's tests", { timeout: 60_000 }, () => {
  async function found(files: Record<string, string>) {
    const [before, clone] = [0, 1].map(() => mkdtemp(join(tmpdir(), "istack-pages-")));
    const at = (await clone) as string;
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(at, name)), { recursive: true });
      await writeFile(join(at, name), text);
    }
    const changed = Object.keys(files).map((now) => ({ was: null, now }));
    const told = await skippedTests({
      ...{ pr: { before: await before, clone: at, changed }, ticket: null },
      signal: new AbortController().signal,
    } as unknown as ReviewInput);
    return [told.sure, told.asks].map((list) => list.map(({ title }) => title));
  }

  it("that turns one off is found, and one that can't be read is the user's to judge", async () => {
    const off = `render(<p>Don't</p>);\nit.skip("greets", () => {});\n`;
    expect(await found({ "src/App.test.tsx": off })).toEqual([['Dodge: "greets" never runs'], []]);
    const [sure, asks] = await found({ "src/App.spec.tsx": `const a = <p>;\n${off}` });
    expect([sure, asks]).toEqual([[], [expect.stringContaining("couldn't be read")]]);
    // In plain TypeScript the same sign is a type's.
    const cast = `const a = <any>b;\nit.skip("casts", () => {});\n`;
    expect(await found({ "src/a.test.ts": cast })).toEqual([['Dodge: "casts" never runs'], []]);
    const plain = off.replace("Don't", "`");
    expect(await found({ "src/a.test.js": plain })).toEqual([['Dodge: "greets" never runs'], []]);
  });
});

describe("a page's test as proof", () => {
  afterEach(() => vi.unstubAllEnvs());

  const criterion = async (test: string) => {
    const world: PrWorld = greenWorld();
    world.files.push(test);
    world.pr.body = PR_BODY.replace(/^- C1 .*$/m, `- C1 The page answers: \`${test}\`.`);
    const page = doneCheck(
      await readFacts(
        prFakeGh(() => world),
        PR_REPO,
        world.pr.number,
      ),
      null,
    );
    return page.criteria[0];
  };

  it("is read from the row that names it, whole", () => {
    expect(proofRefs("`src/App.test.tsx`, e2e/open.spec.tsx and src/a.test.ts").tests).toEqual([
      ...["src/App.test.tsx", "e2e/open.spec.tsx", "src/a.test.ts"],
    ]);
  });

  it("counts when the step that runs it passed, but in iStack only where its tests are looked for", async () => {
    for (const test of ["src/App.test.tsx", "src/a.test.ts", "src/e2e/a.spec.tsx"])
      expect((await criterion(test))?.proof).toMatchObject([{ ok: false }]);
    for (const test of ["engine/test/a/b.test.ts", "e2e/a.spec.tsx"])
      expect((await criterion(test))?.proof).toMatchObject([{ ok: true }]);
    vi.stubEnv("ISTACK_OWN_REPO", "octo/istack");
    for (const test of ["src/App.test.tsx", "e2e/open.spec.tsx"])
      expect((await criterion(test))?.proof).toMatchObject([{ kind: "test", ok: true }]);
  });

  it("is said to be run by nothing known where no step is known to run it", async () => {
    // Playwright's by its folder; elsewhere it may be Vitest's, or nobody's.
    for (const test of ["src/App.spec.tsx", "src/a.spec.ts"]) {
      const found = await criterion(test);
      expect(found?.status).toBe("unproven");
      expect(found?.proof).toMatchObject([{ ok: false, note: expect.stringContaining("no CI") }]);
    }
  });
});

it("a planted change goes beside a repo's tests of pages too", () => {
  expect(placesIn(["src/pages/App.test.tsx", "src/pages/App.tsx"], "new")).toEqual({
    ...{ code: "src/pages/new.ts", test: "src/pages/new.test.ts", from: "./new.ts" },
  });
});
