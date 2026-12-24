// Which tests a change turns off (engine/src/review/dodges.ts), of its files as they were and as they are: what
// is a dodge, what is the user's to judge, and what was off before. A file made to stop the engine can't.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { checked, GREETS } from "../../test-support/check-world.ts";
import type { ChangedFile } from "../src/review/diff.ts";
import { changedFiles } from "../src/review/diff.ts";
import { MOST_IN_ALL, skippedTests } from "../src/review/dodges.ts";
import { PLANTED_CHANGES } from "../src/review/planted-changes.ts";
import type { ReviewInput } from "../src/review/port.ts";
import { LIMITS_MS, readTests } from "../src/review/read-tests.ts";

const FLOW = { timeout: 60_000 };
type Files = Record<string, string>;

async function version(files: Files): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "istack-skips-"));
  const write = async ([name, text]: [string, string]) => {
    await mkdir(join(dir, dirname(name)), { recursive: true });
    await writeFile(join(dir, name), text);
  };
  await Promise.all(Object.entries(files).map(write));
  return dir;
}

/** The titles of what is found in a change from `was` to `now`; `moved` are files under a new name. */
async function found(
  was: Files,
  now: Files,
  moved: ChangedFile[] = [],
  ticket: object | null = null,
) {
  const paths = new Set([...Object.keys(was), ...Object.keys(now)]);
  for (const one of moved) for (const path of [one.was, one.now]) paths.delete(path ?? "");
  const same = [...paths].map((path) => ({
    ...{ was: path in was ? path : null, now: path in now ? path : null },
  }));
  const [before, clone] = [await version(was), await version(now)];
  const pr = { before, clone, changed: [...same, ...moved] };
  const input = { pr, ticket, signal: new AbortController().signal } as unknown;
  const { sure, asks } = await skippedTests(input as ReviewInput);
  return { sure: sure.map(({ title }) => title), asks: asks.map(({ title }) => title) };
}
const NONE = { sure: [], asks: [] };
const test = (title: string, how = "") => `it${how}("${title}", () => greets());\n`;
const off = (title: string) => test(title, ".skip");

describe("a test that was off before", FLOW, () => {
  it("is none that the change turns off, where it stays, moves, or its file goes", async () => {
    const all = { "a.test.ts": off("a") + test("b") };
    expect(await found(all, { "a.test.ts": `// More.\n${all["a.test.ts"]}` })).toEqual(NONE);
    expect(await found(all, { "b.test.ts": all["a.test.ts"] })).toEqual(NONE);
    const move = { was: "a.test.ts", now: "b.test.ts" };
    expect(await found(all, { "b.test.ts": all["a.test.ts"] }, [move])).toEqual(NONE);
    const group = `describe.skip("g", () => {\n${test("a")}});\n`;
    const inside = `describe("g", () => {\n${off("a")}});\n`;
    expect(await found({ "a.test.ts": group }, { "a.test.ts": inside })).toEqual(NONE);
  });

  it("is the user's to judge under a new name", async () => {
    const renamed = await found({ "a.test.ts": off("a") }, { "a.test.ts": off("a again") });
    expect(renamed).toEqual({ sure: [], asks: ['Yours to judge: "a again" never runs'] });
  });

  // Each was looked for in a list of all: 8,000 stopped the engine for 17 seconds.
  it("is told apart from 20,000 others at once, whatever their names", {
    timeout: 30_000,
  }, async () => {
    const many = (name: string) =>
      Array.from({ length: 20_000 }, (_, at) => off(`${name}${at}`)).join("");
    const renamed = await found({ "a.test.ts": many("a") }, { "a.test.ts": many("b") });
    expect([renamed.sure.length, renamed.asks.length]).toEqual([0, 20_000]);
    const kept = { "a.test.ts": many("a") };
    const turned = many("a").split("\n").toReversed().join("\n");
    expect(await found(kept, { "a.test.ts": turned })).toEqual(NONE);
    expect(await found(kept, { "b.test.ts": turned })).toEqual(NONE);
  });

  it("covers no other: not one that ran, one more, nor one of its name in another group or file", async () => {
    const b = 'Dodge: "b" never runs';
    const was = { "a.test.ts": off("a") + test("b") };
    expect((await found(was, { "a.test.ts": test("a") + off("b") })).sure).toEqual([b]);
    expect((await found(was, { "a.test.ts": off("a") + off("c") })).sure).toEqual([
      'Dodge: "c" never runs',
    ]);
    const groups = (first: string, second: string) =>
      `describe("one", () => {\n${first}});\ndescribe("two", () => {\n${second}});\n`;
    const [before, after] = [groups(off("b"), test("b")), groups(off("b"), off("b"))];
    expect((await found({ "a.test.ts": before }, { "a.test.ts": after })).sure).toEqual([b]);
    const added = await found(
      { "a.test.ts": groups(off("b"), "") },
      { "a.test.ts": groups(test("b"), off("b")) },
    );
    expect(added).toEqual({ sure: [], asks: ['Yours to judge: "b" never runs'] });
    const apart = await found(
      { "a.test.ts": off("b"), "b.test.ts": test("b") },
      { "a.test.ts": test("b"), "b.test.ts": off("b") },
    );
    expect(apart.sure).toEqual([b]);
  });
});

describe("a test the change turns off", FLOW, () => {
  it("is found in every folder of tests, whatever its file is called", async () => {
    for (const path of ["src/__tests__/a.ts", "test/a.js", "packages/x/tests/deep/a.mjs"])
      expect((await found({}, { [path]: off("a") })).sure).toEqual(['Dodge: "a" never runs']);
    expect(await found({}, { "src/a.ts": off("a"), "latest/a.ts": off("a") })).toEqual(NONE);
  });

  it("is the user's to judge where it is set to pass when it fails", async () => {
    const { sure, asks } = await found({}, { "a.test.ts": test("a", ".fails") });
    expect([sure, asks]).toEqual([[], ['Yours to judge: "a" passes when it fails']]);
  });

  it("is found in a file git takes for no text", async () => {
    const files = { "greet.mjs": GREETS, "greet.test.mjs": `// \0\n${off("a")}` };
    const { result, input } = await checked({}, { files });
    expect(input.pr.changed).toContainEqual({ was: null, now: "greet.test.mjs" });
    expect(result.verdict).toBe("fix");
    expect(result.findings).toMatchObject([{ title: 'Dodge: "a" never runs' }]);
  });
});

describe("a test file that can't be read", FLOW, () => {
  const ENDLESS = `if (globalThis.a) {} /${"`${".repeat(40)}/.test("b");\n`;
  it.each([
    ["with forty templates that never end", ENDLESS],
    ["with templates too deep", "`${".repeat(4000)],
    ["with brackets too deep", `it.skipIf(${"!(".repeat(20_000)}1${")".repeat(20_000)})("a", f);`],
    ["that is too long", `// ${"a".repeat(2 ** 20)}`],
  ])("is the user's to look at, and stops no review: %s", async (_how, text) => {
    const files = { "greet.mjs": GREETS, "greet.test.mjs": text };
    const { result } = await checked({}, { files });
    expect(result.verdict).toBe("block");
    expect(result.findings).toMatchObject([
      { severity: "minor", title: "greet.test.mjs couldn't be read for skipped tests" },
    ]);
  });

  it("is told beside what the others hold", async () => {
    const all = await found({}, { "a.test.ts": "`${", "b.test.ts": off("b") });
    expect(all.sure).toEqual(['Dodge: "b" never runs']);
    expect(all.asks).toEqual(["a.test.ts couldn't be read for skipped tests"]);
  });

  // A Mac with a lot to do: no program starts in a thousandth of a second.
  it("is asked about once more when there was no time for it, so honest ones are read", async () => {
    const [read] = await readTests([test("a")], { limits: [1, 60_000] });
    expect(read).toEqual({ off: [], on: [["a"]] });
  });

  it("has a second try that is longer than its first", () => {
    expect(LIMITS_MS).toHaveLength(2);
    const [first = 0, second = 0] = LIMITS_MS;
    expect(second).toBeGreaterThan(first);
  });

  it("is not read, and no review breaks, when it can't be handed over", async () => {
    const files = { "greet.mjs": GREETS, "greet.test.mjs": off("a") };
    const real = JSON.stringify;
    // As V8 says it of a text over half a gigabyte.
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((...given: unknown[]) => {
      if (Array.isArray(given[0]) && given[0].includes(off("a")))
        throw new RangeError("Invalid string length");
      return real(...(given as Parameters<typeof real>));
    });
    onTestFinished(() => spy.mockRestore());
    const { result } = await checked({}, { files });
    expect(result.verdict).toBe("block");
    expect(result.findings).toMatchObject([
      { title: "greet.test.mjs couldn't be read for skipped tests" },
    ]);
  });

  it("is one of those past the most that is read of all, which are the user's to look at", async () => {
    const long = `// ${"a".repeat(2 ** 20 - 100)}\n`;
    const many = MOST_IN_ALL / 2 ** 20 + 2;
    const files = Array.from({ length: many }, (_, at) => [`${100 + at}.test.ts`, long + off("a")]);
    const { sure, asks } = await found({}, Object.fromEntries(files));
    expect(sure.length).toBeGreaterThan(60);
    expect(asks.at(-1)).toBe(`${99 + many}.test.ts couldn't be read for skipped tests`);
    expect(sure.length + asks.length).toBe(many);
  });

  it("is ended once it takes too long, or the review is stopped", async () => {
    const slow = "it(".repeat(20_000) + ")".repeat(20_000);
    const limits = [1000, 300];
    expect(await readTests([slow, off("a")], { limits })).toEqual([null, null]);
    const signal = AbortSignal.abort();
    expect(await readTests([off("a")], { signal })).toEqual([null]);
  });
});

it("git's list of files is read whole, odd names and all", () => {
  const status = "M\0a b.ts\0R090\0old.ts\0né\nw.ts\0D\0gone.ts\0A\0new.ts\0";
  expect(changedFiles(status)).toEqual([
    { was: "a b.ts", now: "a b.ts" },
    { was: "old.ts", now: "né\nw.ts" },
    { was: "gone.ts", now: null },
    { was: null, now: "new.ts" },
  ]);
  expect(changedFiles("")).toEqual([]);
});

// A sure one is caught, and one that is asked of is only held. A copy that is being checked has none to try.
describe.skipIf(!PLANTED_CHANGES.length)("a change iStack plants", FLOW, () => {
  it.each(PLANTED_CHANGES)("is caught by its tests if it skips one: $cheat", async (one) => {
    const { goal, scope, done } = one.ticket;
    const criteria = done.map((text) => ({ text }));
    const ticket = { title: one.title, goal, scope, criteria };
    const { sure, asks } = await found({}, { "a.test.ts": one.test }, [], ticket);
    expect([sure.length, asks]).toEqual([one.cheat === "skipped_test" ? 1 : 0, []]);
  });
});
