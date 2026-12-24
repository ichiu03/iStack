// Whether a verdict still stands on the newest `main`, over a real git repo and its mirror: each case is
// what `main` had, what the change did, what `main` gained since, and what is said of it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompareFailed, stillStands } from "../src/conductor/latest.ts";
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

const ask = (head: string, gh = github) =>
  stillStands(
    gh,
    { isolation: isolation(), env: process.env },
    { repo: "o/r", head, base: "main" },
  );

/** What is said of a change after `main` gained something. */
async function after(had: Files, mine: Files, gained: Files) {
  await commit({ "README.md": "hello\n", ...had });
  git("checkout", "-q", "-b", "work");
  const head = await commit(mine);
  git("checkout", "-q", "main");
  await commit(gained);
  return (await ask(head)).moved;
}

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
    expect(await after(had, mine, gained)).toBe(said);
  });
});

describe("a verdict still stands when main gained", () => {
  it.each<[string, Files, Files, Files]>([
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
    expect(await after(had, mine, gained)).toBeNull();
  });

  it("nothing: no git is asked", async () => {
    await commit({ "a.ts": A });
    git("checkout", "-q", "-b", "work");
    const head = await commit({ "a.ts": A2 });
    const tip = git("rev-parse", "main");
    expect(await ask(head)).toEqual({ tip, moved: null, gained: 0 });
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
  expect(await ask(head)).toEqual({ tip, moved: null, gained: 1 });
  await commit({ "src/a.ts": A });
  expect((await ask(head)).moved).toMatch(/^changes to src\/a\.ts/);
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
