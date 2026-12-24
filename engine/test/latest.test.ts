// Whether a verdict still stands on the newest `main`, over a real git repo and its mirror: each case is
// what `main` had, what the change did, what `main` gained since, and what is said of it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompareFailed, stillStands } from "../src/conductor/latest.ts";
import type { SeenTip } from "../src/conductor/retest-rows.ts";
import type { Gh } from "../src/gh.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, on a Mac that may be busy

type Files = Record<string, string | null>;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "latest-"));
  git("init", "-q", "-b", "main");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    ...{ cwd: join(dir), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  }).trim();

/** A commit of `files` on what is checked out; null takes one away. */
async function commit(files: Files): Promise<string> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    if (text === null) await rm(join(dir, name));
    else await writeFile(join(dir, name), text);
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "a change");
  return git("rev-parse", "HEAD");
}

const isolation = () => ({
  ...{ mirrorsDir: `${dir}-mirrors`, workDir: `${dir}-work` },
  remote: () => dir,
});
afterEach(() => rm(`${dir}-mirrors`, { recursive: true, force: true }));

/** GitHub, as it answers where `main` is, from the repo itself. */
const github: Gh = async (args) => {
  const [from] = /[0-9a-f]{40}(?=\.\.\.)/.exec(args[1] ?? "") ?? [];
  if (!from) return `${git("rev-parse", "main")}\n`;
  const ahead_by = Number(git("rev-list", "--count", `${from}..main`));
  return JSON.stringify({ ahead_by, merge_base_commit: { sha: git("merge-base", from, "main") } });
};

const ask = (head: string, gh = github, seen: SeenTip[] = []) =>
  stillStands(
    gh,
    { isolation: isolation(), env: process.env },
    { repo: "o/r", head, base: "main", seen },
  );

/** What is said of a change after `main` gained something. */
async function since(had: Files, mine: Files, gained: Files) {
  await commit({ "README.md": "hello\n", ...had });
  git("checkout", "-q", "-b", "work");
  const head = await commit(mine);
  git("checkout", "-q", "main");
  await commit(gained);
  return (await ask(head)).moved;
}

/** An expression in a text that is built. */
const put = (code: string) => `$\{${code}}`;
const uses = (path: string) => `import { a } from "${path}";\nexport const b = a;\n`;
const A = "export const a = 1;\n";
const A2 = "export const a = 2;\n";

describe("a verdict no longer stands once main gained", () => {
  it.each<[string, Files, Files, Files, string]>([
    [
      "changes to a file it changed",
      { "src/a.ts": A },
      { "src/a.ts": A2 },
      { "src/a.ts": "export const a = 3;\n" },
      "changes to src/a.ts too",
    ],
    [
      "changes to the file it renamed",
      { "src/a.ts": A },
      { "src/a.ts": null, "src/b.ts": A },
      { "src/a.ts": A2 },
      "changes to src/a.ts too",
    ],
    [
      "a file by the same name but for its case, which a Mac has as one",
      {},
      { "src/New.ts": A },
      { "src/new.ts": A2 },
      "changes to src/new.ts too",
    ],
    [
      "changes to a file it imports",
      { "src/a.ts": A },
      { "src/b.ts": uses("./a.ts") },
      { "src/a.ts": A2 },
      "changes to src/a.ts, which src/b.ts here uses",
    ],
    [
      "changes to a file it imports through another nobody changed",
      { "src/a.ts": A, "src/mid.ts": uses("./a.js") },
      { "src/b.ts": uses("./mid") },
      { "src/a.ts": A2 },
      "changes to src/a.ts, which src/b.ts here uses",
    ],
    [
      "changes to a folder's index it imports by the folder",
      { "src/lib/index.ts": A },
      { "src/b.ts": uses("./lib") },
      { "src/lib/index.ts": A2 },
      "changes to src/lib/index.ts, which src/b.ts here uses",
    ],
    [
      "a file that uses one it changed",
      { "src/a.ts": A },
      { "src/a.ts": A2 },
      { "src/b.ts": uses("./a.ts") },
      "changes to src/b.ts, which uses src/a.ts",
    ],
    [
      "a file that uses one it took away",
      { "src/a.ts": A },
      { "src/a.ts": null },
      { "src/b.ts": uses("./a.ts") },
      "changes to src/b.ts, which uses src/a.ts",
    ],
    [
      "the loss of a file it uses",
      { "src/a.ts": A },
      { "src/b.ts": uses("./a.ts") },
      { "src/a.ts": null },
      "changes to src/a.ts, which src/b.ts here uses",
    ],
    [
      "changes to a script it runs by name",
      { "tools/go.sh": "echo 1\n" },
      { "tools/all.sh": "bash tools/go.sh\n" },
      { "tools/go.sh": "echo 2\n" },
      "changes to tools/go.sh, which tools/all.sh here uses",
    ],
    [
      "changes to a text a script it changed reads",
      { "docs/list.md": "one\n" },
      { "src/b.ts": 'read("docs/list.md");\n' },
      { "docs/list.md": "two\n" },
      "changes to docs/list.md, which src/b.ts here uses",
    ],
    ...[
      "package.json",
      "pnpm-lock.yaml",
      "tsconfig.json",
      "app/tsconfig.json",
      ".github/workflows/ci.yml",
    ].map((path): [string, Files, Files, Files, string] => [
      `changes to ${path}`,
      { [path]: "{}\n" },
      { "src/b.ts": A },
      { [path]: "{ }\n" },
      `changes to ${path}, which reaches everything`,
    ]),
    ...["tool.ts", "src/setup.ts", "test/global-setup.ts", "src/__mocks__/x.ts"].map(
      (path): [string, Files, Files, Files, string] => [
        `a new ${path}, which something may run by where it is`,
        {},
        { "src/b.ts": A },
        { [path]: A },
        `changes to ${path}, which reaches everything`,
      ],
    ),
    [
      "changes to what tests share",
      { "test-support/world.ts": A },
      { "src/b.ts": A },
      { "test-support/world.ts": A2 },
      "changes to test-support/world.ts, which reaches everything",
    ],
    [
      "anything, when the change is itself to what reaches everything",
      { "package.json": "{}\n" },
      { "package.json": "{ }\n" },
      { "src/b.ts": A },
      "other changes, and this one changes package.json, which reaches everything",
    ],
    [
      "code in a language whose uses can't be read",
      { "lib/x.py": "x = 1\n" },
      { "src/b.ts": A },
      { "lib/x.py": "x = 2\n" },
      "other changes, and iStack can't tell what lib/x.py uses",
    ],
    [
      "anything, when the change loads a file named as it runs",
      { "src/a.ts": A },
      { "src/b.ts": "export const load = (name: string) => import(name);\n" },
      { "src/a.ts": A2 },
      "other changes, and iStack can't tell what src/b.ts uses",
    ],
    [
      "anything, when a file it uses is no text",
      { "src/raw.ts": "a\0b", "src/a.ts": A },
      { "src/b.ts": uses("./raw.ts") },
      { "src/a.ts": A2 },
      "other changes, and iStack can't tell what src/raw.ts uses",
    ],
  ])("%s", async (_, had, mine, gained, said) => {
    expect(await since(had, mine, gained)).toBe(said);
  });
});

/** `main` gains a new `src/a.ts` while the change is to `src/b.ts`, which has what each case says. */
describe("a verdict isn't taken to stand on what can't be read to its end:", () => {
  const LINK = '{ "name": "root", "devDependencies": { "lib": "workspace:*", "vitest": "1" } }';
  const PACKAGE = '{ "name": "root", "devDependencies": { "vitest": "1", "globby": "1" } }';
  const read = 'import { readFile, readdir } from "node:fs/promises";\n';
  it.each<[string, string, Files?]>([
    ["an import of a name put together", 'export const a = (n: string) => import("./" + n);'],
    ["one built in a text", `export const a = (n: string) => import(\`./${put("n")}.ts\`);`],
    [
      "one hidden in a text that is built",
      `export const a = (n: string) => \`${put("await import(n)")}\`;`,
    ],
    ["a require by a built name", 'export const a = require("./" + process.argv[2]);'],
    ["a require by another name", 'const load = require;\nexport const a = load("./" + 1);'],
    [
      "a module's address by a built name",
      "export const a = (n: string) => import.meta.resolve(n);",
    ],
    ["an address by a built name", "export const a = (n: string) => new URL(n, import.meta.url);"],
    ["a folder read by a built name", `${read}export const a = (n: string) => readdir(n);`],
    ["a file read by a built name", `${read}export const a = (n: string) => readFile(n + ".ts");`],
    ["what reads files, handed on", `${read}export const a = [readFile];`],
    ["Node's files by a name for them all", 'import * as fs from "fs";\nexport const a = fs;'],
    ["Node's files, imported as it runs", 'export const a = await import("node:fs");'],
    ["Node's files, passed on", 'export * from "node:fs";'],
    ["a program", 'import { execFile } from "node:child_process";\nexport const a = execFile;'],
    ["a way to require", 'import { createRequire } from "node:module";\nexport const a = 1;'],
    ["code run from a text", "export const a = eval;"],
    ["a module of Node's, asked of the process", "export const a = process.getBuiltinModule;"],
    ["a package that may open files", uses("globby"), { "package.json": PACKAGE }],
    ["a package nobody declares", uses("vitest")],
    ["a package of the repo's own", uses("lib"), { "package.json": LINK, "src/lib.ts": A }],
    ["the repo by its own name", uses("root/src/c.ts"), { "package.json": PACKAGE }],
    [
      "a name that settings may point at a file",
      uses("vitest"),
      { "package.json": PACKAGE, "tsconfig.json": '{ "paths": { "vitest": ["./src/a.ts"] } }' },
    ],
    [
      "a package kept in the repo",
      uses("vitest"),
      { "package.json": PACKAGE, "lib/node_modules/vitest/index.js": A },
    ],
    ["a name of the package's own", uses("#a")],
    ["a file that isn't there", uses("./gone.ts")],
    ["a file outside the repo", uses("../../c.ts")],
    ["a file by its place on the disk", uses("/src/c.ts")],
    ["a mock of a built name", 'import { vi } from "vitest";\nvi.mock(process.argv[2] ?? "");'],
    ["an order to TypeScript", `/// <reference path="./a.ts" />\n${A}`],
    ["an order to the test runner", `// @vitest-environment ./src/a.ts\n${A}`],
    ["types that are everyone's", "declare global { var a: number }\nexport {};"],
    ["names that are everyone's", "const a = 1;"],
    ["a sign that is no code", `export const a = <p>it's</p>;`],
    ["a text that never ends", 'export const a = "one;'],
  ])("%s", async (_, text, had = {}) => {
    const said = await since(had, { "src/b.ts": `${text}\n` }, { "src/a.ts": A });
    expect(said).toBe("other changes, and iStack can't tell what src/b.ts uses");
  });

  it.each<[string, Files, Files, Files, string]>([
    [
      "a script in a language with tags",
      {},
      { "src/b.tsx": A },
      { "src/a.ts": A },
      "can't tell what src/b.tsx uses",
    ],
    [
      "a program that names another as it runs",
      { "tools/go.sh": "echo 1\n" },
      { "tools/all.sh": 'bash "$1.sh"\n' },
      { "tools/go.sh": "echo 2\n" },
      "can't tell what tools/all.sh uses",
    ],
    [
      "a style",
      { "src/a.css": "a {}\n" },
      { "src/b.ts": A },
      { "src/a.css": "b {}\n" },
      "src/a.css uses",
    ],
    [
      "a list of packages that is written as a text",
      {},
      { "src/b.ts": A },
      { "tools/requirements-dev.txt": "a\n" },
      "what tools/requirements-dev.txt uses",
    ],
    [
      "the loss of one",
      { "src/a.sql": "a\n" },
      { "src/b.ts": A },
      { "src/a.sql": null },
      "what uses src/a.sql",
    ],
    [
      "a script that a program nobody changed starts",
      { "src/a.ts": A, "tools/go.sh": "node src/a.ts\n" },
      { "src/b.ts": A },
      { "src/a.ts": A2 },
      "can't tell what uses src/a.ts",
    ],
  ])("%s", async (_, had, mine, gained, said) => {
    expect(await since(had, mine, gained)).toContain(said);
  });

  it("a link on the way", async () => {
    await commit({ "src/a.ts": A, "src/c.ts": A });
    await symlink("a.ts", join(dir, "src/mid.ts"));
    await commit({});
    git("checkout", "-q", "-b", "work");
    const head = await commit({ "src/b.ts": uses("./mid.ts") });
    git("checkout", "-q", "main");
    await commit({ "src/a.ts": A2 });
    expect((await ask(head)).moved).toContain("can't tell what src/mid.ts uses");
  });
});

describe("a verdict no longer stands on a file it uses", () => {
  /** What the change to `src/b.ts` says, and the file `main` changed. */
  it.each<[string, string, string]>([
    ["by the folder above", uses(".."), "index.ts"],
    ["by its own folder", uses("."), "src/index.ts"],
    ["by a name with a space", uses("./my a.ts"), "src/my a.ts"],
    ["by a name with a plus", uses("./a+b.ts"), "src/a+b.ts"],
    ["by a name with an accent, written another way", uses("./e\u0301.ts"), "src/\u00e9.ts"],
    ["by a name in signs for its letters", uses("./\\x61.ts"), "src/a.ts"],
    [
      "by a name written as an address",
      'export const b = new URL("./my%20a.md", import.meta.url);\n',
      "src/my a.md",
    ],
    [
      "after a comment that ends on its line",
      ` */ ${uses("./a.ts")}`.replace(/^/, "/*\n"),
      "src/a.ts",
    ],
    ["in a line of others", `export const c = 1; ${uses("./a.ts")}`, "src/a.ts"],
    [
      "by an import as it runs",
      `export const b = \`${put('await import("./a.ts")')}\`;\n`,
      "src/a.ts",
    ],
    [
      "by its types, with only those imported",
      'import type { a } from "./a.js";\nexport type B = a;\n',
      "src/a.ts",
    ],
    ["by the folder it is in", 'export const b = list("src/lib/deep");\n', "src/lib/deep/a.ts"],
    ["by a pattern", 'export const b = list("src/lib/**/*.ts");\n', "src/lib/deep/a.ts"],
    [
      "by a name begun with its folder",
      `export const b = (n: string) => list(\`src/lib/${put("n")}.ts\`);\n`,
      "src/lib/a.ts",
    ],
    [
      "by a read in full",
      'import { readFileSync } from "node:fs";\nexport const b = readFileSync("src/a.md");\n',
      "src/a.md",
    ],
  ])("%s", async (_, text, file) => {
    // One of no other name beside it, so what is there but not used says nothing.
    const said = await since({ [file]: A }, { "src/b.ts": text }, { [file]: A2 });
    expect(said).toBe(
      file.includes("/")
        ? `changes to ${file}, which src/b.ts here uses`
        : `changes to ${file}, which reaches everything`,
    );
  });

  it("whose types alone are beside it, which are everyone's", async () => {
    const had = { "src/a.js": "export const a = 1;\n", "src/a.d.ts": "export const a: 1;\n" };
    const said = await since(had, { "src/b.ts": A }, { "src/a.d.ts": "export const a: 2;\n" });
    expect(said).toBe("changes to src/a.d.ts, which reaches everything");
  });

  it("which a file nobody changed names, when it is a text", async () => {
    const had = { "docs/a.md": "one\n", "src/c.ts": 'export const c = "docs/a.md";\n' };
    const said = await since(had, { "src/b.ts": A }, { "docs/a.md": "two\n" });
    expect(said).toBe("changes to docs/a.md, which src/c.ts uses");
  });
});

describe("a verdict still stands when main gained", () => {
  const PACKAGE = '{ "name": "root", "devDependencies": { "vitest": "1", "globby": "1" } }';
  const READ_WHOLE = [
    'import { expect, vi } from "vitest";',
    'import type { Options } from "globby";',
    'import { readFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'import { a } from "./c.js";',
    'vi.mock("./c.ts", () => ({ a: 2 }));',
    'const page = (path: string) => new URL(path, "https://example.com");',
    `export const b = (o: Options) => [join(\`${put("a")}\`, "x"), o, page, expect, /["']/.test("")];`,
    'export const text = [readFileSync("src/c.md"), readFileSync(new URL("./c.md", import.meta.url))];',
    'export const later = async () => (await import("./c")).a;',
    "",
  ].join("\n");
  it.each<[string, Files, Files, Files]>([
    [
      "a file nothing here uses, of which every import, address and read is in full",
      { "package.json": PACKAGE, "src/a.ts": A, "src/c.ts": A, "src/c.md": "c\n" },
      { "src/b.ts": READ_WHOLE },
      { "src/a.ts": A2 },
    ],
    ["a text nobody names", { "notes/x.md": "1\n" }, { "src/b.ts": A }, { "notes/x.md": "2\n" }],
    ["a plain text at the top", {}, { "docs/a.md": "1\n" }, { "others.txt": "2\n" }],
    ["a file nothing here uses", { "src/a.ts": A }, { "src/b.ts": A }, { "src/a.ts": A2 }],
    [
      "code while it changed only text, though that names it",
      { "src/a.ts": A },
      { "docs/a.md": "See `src/a.ts`\n" },
      { "src/a.ts": A2 },
    ],
    [
      "a new test helper only new tests use",
      { "src/a.ts": A },
      { "src/a.ts": A2 },
      { "test-support/new.ts": A, "test/new.test.ts": uses("../test-support/new.ts") },
    ],
    [
      "a file it only names in a comment",
      { "src/a.ts": A },
      { "src/b.ts": `// Like ./a.ts, but smaller.\n${A}` },
      { "src/a.ts": A2 },
    ],
  ])("%s", async (_, had, mine, gained) => {
    expect(await since(had, mine, gained)).toBeNull();
  });

  it("nothing: no git is asked", async () => {
    await commit({ "a.ts": A });
    git("checkout", "-q", "-b", "work");
    const head = await commit({ "a.ts": A2 });
    const tip = git("rev-parse", "main");
    expect(await ask(head)).toEqual({ tip, moved: null, gained: 0, takenBack: false });
    await expect(rm(`${dir}-mirrors`, { recursive: true })).rejects.toThrow(/ENOENT/);
  });
});

it("can't be told when main gained a link, whatever it is called", async () => {
  await commit({ "src/a.ts": A });
  git("checkout", "-q", "-b", "work");
  const head = await commit({ "src/a.ts": A2 });
  git("checkout", "-q", "main");
  await mkdir(join(dir, "docs"));
  await symlink("../src/a.ts", join(dir, "docs/a.md"));
  await commit({});
  const said = "other changes, and iStack can't tell what docs/a.md uses";
  expect((await ask(head)).moved).toBe(said);
});

it("is judged by what main gained since the change last had it, and by its newest commit each time", async () => {
  await commit({ "src/a.ts": A, "src/c.ts": A });
  git("checkout", "-q", "-b", "work");
  const old = await commit({ "src/b.ts": uses("./a.ts") });
  git("checkout", "-q", "main");
  await commit({ "src/a.ts": A2 });
  expect((await ask(old)).moved).toMatch(/^changes to src\/a\.ts/);

  git("checkout", "-q", "work");
  git("merge", "-q", "--no-edit", "main");
  const head = git("rev-parse", "HEAD");
  expect(await ask(head)).toMatchObject({ moved: null, gained: 0 });
  git("checkout", "-q", "main");
  const tip = await commit({ "src/c.ts": A2 });
  expect(await ask(head)).toEqual({ tip, moved: null, gained: 1, takenBack: false });
  await commit({ "src/a.ts": A });
  expect((await ask(head)).moved).toMatch(/^changes to src\/a\.ts/);
});

describe("a branch that was taken back", () => {
  /** `main` at its first commit and its second, and a change made on the second. */
  async function built() {
    const first = await commit({ "src/a.ts": A });
    const second = await commit({ "src/a.ts": A2 });
    git("checkout", "-q", "-b", "work");
    const head = await commit({ "src/b.ts": A });
    git("checkout", "-q", "main");
    git("reset", "-q", "--hard", first);
    return { first, second, head };
  }

  it("lacks what the change was checked with, though GitHub says it is behind it in nothing", async () => {
    const { first, second, head } = await built();
    expect(await ask(head, github, [{ head, tip: second }])).toMatchObject({ takenBack: true });
    expect(await ask(head, github, [{ head, tip: first }])).toMatchObject({ takenBack: false });
  });

  it("still lacks what a change brought up to date since has from before", async () => {
    const { second, head } = await built();
    await commit({ "src/c.ts": A });
    git("checkout", "-q", "work");
    git("merge", "-q", "--no-edit", "main");
    const now = git("rev-parse", "HEAD");
    expect(await ask(now, github, [{ head, tip: second }])).toMatchObject({ takenBack: true });
  });

  it("is no matter to a change that has none of what was dropped", async () => {
    const { first, second } = await built();
    git("checkout", "-q", "-b", "clean", first);
    const head = await commit({ "src/d.ts": A });
    const seen = [{ head: "e".repeat(40), tip: second }];
    expect(await ask(head, github, seen)).toMatchObject({ takenBack: false });
  });
});

it("never says it stands when it can't be told: no common past, or no answer", async () => {
  await commit({ "a.md": "a\n" });
  git("checkout", "-q", "--orphan", "work");
  const head = await commit({ "b.md": "b\n" });
  const gh: Gh = async (args) =>
    args.includes(".sha") ? git("rev-parse", "main") : JSON.stringify({ ahead_by: 1 });
  await expect(ask(head, gh)).rejects.toThrow(CompareFailed);
  await expect(ask(head, async () => "{}")).rejects.toThrow("GitHub didn't say where main is");
  await expect(ask("d".repeat(40), gh)).rejects.toThrow("GitHub doesn't show commit dddd");
});
