// New exports a test reaches without naming them in an import: through `import * as`, or through an
// `import()` as it runs.
import { beforeAll, describe, expect, it } from "vitest";
import { imports } from "../new-tests/syntax.ts";
import { type Judged, judged, VITEST } from "./new-tests-repo.ts";

const PRICE = "export const same = () => 3;\nexport const cost = () => 1;\n";
const TAXED = `${PRICE.replace("=> 1", "=> 2")}export const tax = (n: number) => n * 2;\n`;

describe("a new export", () => {
  let pr: Judged;
  beforeAll(async () => {
    pr = await judged(
      { "src/price.ts": PRICE },
      {
        "src/price.ts": TAXED,
        "src/fresh.ts": "export const start = () => 1;\n",
        "test/price.test.ts": `${VITEST}import * as price from "../src/price.ts";
it("taxes", () => { expect(price.tax(1)).toBe(2); });
it("throws nothing", () => { expect(() => price.tax(1)).not.toThrow(); });
it("is there", () => { expect(price["tax"]).toBeDefined(); });
it("costs", () => { expect(price.cost()).toBe(2); });
it("costs, with a word for it", () => { const tax = price.cost(); expect(tax).toBe(2); });
`,
        "test/late.test.ts": `${VITEST}
it("unpacks it", async () => { const { tax } = await import("../src/price.ts"); expect(() => tax(1)).not.toThrow(); });
it("names it", async () => { const late = await import("../src/price.ts"); expect(late.tax).toBeDefined(); });
it("takes it at once", async () => { expect((await import("../src/price.ts")).tax).toBeDefined(); });
it("loads a new file", async () => { await expect(import("../src/fresh.ts")).resolves.toBeDefined(); });
it("taxes late", async () => { const { tax } = await import("../src/price.ts"); expect(tax(1)).toBe(2); });
`,
      },
    );
  }, 60_000);

  it.each([
    "throws nothing",
    "is there",
    "unpacks it",
    "names it",
    "takes it at once",
    "loads a new file",
  ])("needs more than a test that would pass whatever it does: %s", (test) => {
    expect(pr.said(test)).toMatch(/^(FAILED: Proves nothing|UNPROVEN: Fails on the old code)/);
  });

  it.each(["taxes", "taxes late", "costs", "costs, with a word for it"])(
    "is proved by a test that checks what it does: %s",
    (test) => {
      expect(pr.said(test)).toMatch(/^ok: /);
    },
  );
});

describe("what a file takes from another", () => {
  const taken = (source: string) =>
    imports(source).map(({ from, name, local }) => `${from} ${name} ${local}`);

  it.each([
    ['import * as p from "./x.ts"; p?.["tax"]();', ["./x.ts null p", "./x.ts tax p.tax"]],
    ['import * as p from "./x.ts"; const { tax: t } = p;', ["./x.ts null p", "./x.ts tax t"]],
    ['const { tax: t = 1 } = (await import("./x.ts"));', ["./x.ts null ./x.ts", "./x.ts tax t"]],
    ['let p; p = await import("./x.ts"); p.tax;', ["./x.ts null ./x.ts", "./x.ts tax p.tax"]],
    ['import("./x.ts").then(({ tax }) => tax);', ["./x.ts null ./x.ts", "./x.ts tax tax"]],
    ['import("./x.ts").then((m) => m.tax);', ["./x.ts null ./x.ts", "./x.ts tax m.tax"]],
    ['(await import("node:fs")).rm; const p = {}; p.tax;', []],
  ])("reads %s", (source, found) => {
    expect(taken(source)).toEqual(expect.arrayContaining(found));
    if (!found.length) expect(taken(source)).toEqual([]);
  });
});
