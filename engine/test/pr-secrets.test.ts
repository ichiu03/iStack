// What of a pull request's diff counts as a secret (secretInPr in engine/src/conductor/secrets.ts): not what a
// file's own lines show was there before. On real git's diffs, as GitHub's are, and then in a whole run and
// review of this repo's own docs/architecture.md, which holds such text.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClashWorld, clashWorld, LEAVES_IT } from "../../test-support/clash-world.ts";
import { NAME, VALUES } from "../../test-support/npm-values.ts";
import { commitFiles, gitIn } from "../../test-support/run-clone.ts";
import { findNewSecret, secretInPr } from "../src/conductor/secrets.ts";
import type { Gh } from "../src/gh.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** What the scan takes for secrets: built here, none written whole in the repo. */
const [OLD, SECOND] = [`${NAME}example`, `${NAME}another-one`];
const [KEY, END] = ["BEGIN", "END"].map((at) => `-----${at} PRIVATE KEY-----`) as [string, string];
const GITHUB = ["gh", "p_", "a1B2c3D4e5".repeat(4)].join("");
const NPM = "an npm auth token";

it("an npm auth token's value that stands anywhere GitHub's file had another is new", () => {
  for (const [how, was, now] of VALUES) {
    expect([how, findNewSecret(`one\n${now}\ntwo\n`, `one\n${was}\ntwo\n`)]).toEqual([how, NPM]);
    expect([how, findNewSecret(`1\n${was}\n2\n`, `one\n${was}\ntwo\n`)]).toEqual([how, null]);
  }
});

it("a password with a quote after its last @ is compared whole", () => {
  const url = (end: string) => `https:${"//me"}:p@ss"${end}@example.com/`;
  expect(findNewSecret(url("new"), url("old"))).toBe("a password in a URL");
  expect(findNewSecret(`${url("old")} more`, url("old"))).toBeNull();
});

describe("the diff of a pull request", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "istack-pr-secrets-"));
    gitIn(dir, "init", "-q");
    gitIn(dir, "commit", "-q", "--allow-empty", "-m", "Start");
  });
  afterEach(() => rm(dir, { recursive: true }));

  type Files = Record<string, string | null>;
  /** What git shows of a change from `was` to `now`, in full. */
  async function diffOf(was: Files, now: Files, ...how: string[]) {
    const from = await commitFiles(dir, Object.entries(was));
    const to = await commitFiles(dir, Object.entries(now));
    return `${gitIn(dir, "diff", "-M", ...how, from, to)}\n`;
  }
  const found = (diff: string, body = "") =>
    secretInPr(async (args) => (args[1] === "diff" ? diff : body), 107);

  const many = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `line ${from + i}\n`).join("");
  const HELD = `${many(0, 9)}Set \`${OLD}\` first.\n${many(9, 20)}`;
  const near = (text: string) => HELD.replace("line 10\n", `line 10\n${text}\n`);

  it.each<[string, Files, Files, string]>([
    ["a line is added beside it", { "a.md": HELD }, { "a.md": near("one more") }, OLD],
    [
      "its own line is reworded around it",
      { "a.md": HELD },
      { "a.md": HELD.replace("Set", "Always set") },
      `+Always set \`${OLD}`,
    ],
    ["its line goes", { "a.md": HELD }, { "a.md": HELD.replace(/^Set.*\n/m, "") }, `-Set \`${OLD}`],
    ["its file goes", { "a.md": HELD }, { "a.md": null }, `-Set \`${OLD}`],
    [
      "git names a place by it",
      { "a.md": `${OLD}\n${many(0, 20).replaceAll("line", " line")}` },
      { "a.md": `${OLD}\n${many(0, 20).replaceAll("line", " line")} more\n` },
      `@@ ${OLD}`,
    ],
    [
      "its file moves and changes",
      { "a.md": HELD },
      { "a.md": null, "b.md": near("one more") },
      "rename to b.md",
    ],
    [
      "its line is the last, with no end",
      { "a.md": `one\n${OLD}` },
      { "a.md": `two\n${OLD}\nmore` },
      "\\ No newline at end of file",
    ],
    [
      "lines beside it look like a header",
      { "a.md": near("-- a/old.md\n-- b") },
      { "a.md": near("++ b/new.md\n++ c") },
      "+++ b/new.md\n+++ c",
    ],
    [
      "its file has an odd name",
      { 'ä\n"b".md': HELD },
      { 'ä\n"b".md': near("one more") },
      'diff --git "a/',
    ],
    [
      "it is a key's header, and lines come before it",
      { "a.md": `${many(0, 9)}${KEY}\nabc\n${END}\n` },
      { "a.md": `${many(0, 9)}one more\n${KEY}\nabc\n${END}\n` },
      KEY,
    ],
  ])("holds none when %s", async (_when, was, now, shown) => {
    const diff = await diffOf(was, now);
    expect(diff).toContain(shown);
    expect(await found(diff)).toBeNull();
  });

  it.each<[string, Files, Files, string]>([
    ["new beside it", { "a.md": HELD }, { "a.md": near(GITHUB) }, "a GitHub token"],
    ["a second of its kind", { "a.md": HELD }, { "a.md": near(SECOND) }, NPM],
    ["another in its place", { "a.md": HELD }, { "a.md": HELD.replace(OLD, SECOND) }, NPM],
    ["longer than it was", { "a.md": HELD }, { "a.md": HELD.replace(OLD, `${OLD}-more`) }, NPM],
    [
      "the same in another file",
      { "a.md": HELD, "b.md": "one\n" },
      { "a.md": near("one more"), "b.md": `one\n${OLD}\n` },
      NPM,
    ],
    [
      "taken from one file into the next",
      { "a.md": HELD, "b.md": "one\n" },
      { "a.md": HELD.replace(OLD, "it"), "b.md": `one\n${OLD}\n` },
      NPM,
    ],
    [
      "in a line that looks like a header",
      { "a.md": HELD },
      { "a.md": near(`++ ${GITHUB}`) },
      "a GitHub token",
    ],
    [
      "after lines that look like another file's",
      { "a.md": "one\n" },
      { "a.md": `one\ndiff --git a/b b/b\n-- a/b\n++ b/b\n@@ -1 +1 @@ ${OLD}\n${OLD}\n` },
      NPM,
    ],
    [
      "new lines under a key's header that was there",
      { "a.md": `one\n${KEY}\nabc\n${END}\n` },
      { "a.md": `one\n${KEY}\nxyz\n${END}\n` },
      "a private key",
    ],
    [
      "new lines under one that was there, further down",
      { "a.md": `one\n${KEY}\n${many(0, 20)}abc\n${END}\n` },
      { "a.md": `two\n${KEY}\n${many(0, 20)}xyz\n${END}\n` },
      "a private key",
    ],
    [
      "new lines under one that only the heading shows",
      { "a.md": `const key = "${KEY}\n${many(0, 9).replaceAll("line", " line")}` },
      { "a.md": `const key = "${KEY}\n${many(0, 9).replaceAll("line", " line")} xyz\n` },
      "a private key",
    ],
    ["the name of a file", { "a.md": "one\n" }, { [`${GITHUB}.md`]: "one\n" }, "a GitHub token"],
  ])("holds one that is %s", async (_what, was, now, what) => {
    expect(await found(await diffOf(was, now))).toBe(what);
  });

  it.each(VALUES)("holds a value put in %s", async (_where, was, now) => {
    const [before, after] = [was, now].map((text) => HELD.replace("line 10", text)) as [
      string,
      string,
    ];
    expect(await found(await diffOf({ "a.md": before }, { "a.md": after }))).toBe(NPM);
    const more = `${before}one more\n`;
    expect(await found(await diffOf({ "a.md": before }, { "a.md": more }))).toBeNull();
  });

  it("holds one that git says is in a copy of its file", async () => {
    const diff = await diffOf(
      { "a.md": HELD },
      { "b.md": near("one more") },
      "-C",
      "--find-copies-harder",
    );
    expect(diff).toContain("copy from a.md");
    expect(await found(diff)).toBe(NPM);
  });

  it("holds what its text shows of a file that git takes for no text", async () => {
    const said = (name: string) =>
      `diff --git a/${name} b/${name}\nindex 1..2 100644\nBinary files a/${name} and b/${name} differ\n`;
    expect(await found(said("a.png"))).toBeNull();
    const held = await diffOf({ "a.md": HELD }, { "a.md": near("one more") });
    expect(await found(`${said("a.png")}${held}${said("b.png")}`)).toBeNull();
    expect(await found(`${held}${said(GITHUB)}`)).toBe("a GitHub token");
    expect(await found(`${held}GIT binary patch\nliteral 9\n${GITHUB}\n`)).toBe("a GitHub token");
  });

  it("is compared with nothing once any of it isn't as git writes one", async () => {
    const diff = await diffOf({ "a.md": HELD }, { "a.md": near("one more") });
    expect(await found(diff)).toBeNull();
    const lines = diff.split("\n");
    const at = lines.findIndex((line) => line.startsWith("@@"));
    const other = `--- a/b.md\n+++ b/b.md\n@@ -0,0 +1 @@\n+${OLD}\n`;
    const odd = {
      "cut off within a hunk": `${lines.slice(0, -2).join("\n")}\n`,
      "cut off within a line": diff.slice(0, -1),
      "a hunk longer than it says": diff.replace(/^(@@ -\d+),(\d+)/m, "$1,3"),
      "a hunk shorter than it says": diff.replace(/^(@@ -\d+),(\d+)/m, "$1,99"),
      "a line with no mark in a hunk": lines.toSpliced(at + 2, 0, "").join("\n"),
      "a hunk of no file": lines.slice(at).join("\n"),
      "another file with no header of git's": `${diff}${other}`,
    };
    for (const [what, text] of Object.entries(odd))
      expect([what, await found(text)]).toEqual([what, NPM]);
  });

  it("holds one in a file's name that is cut off", async () => {
    const diff = await diffOf({ "a.md": HELD }, { "a.md": near("one more") });
    expect(await found(`${diff}diff --git a/${GITHUB}`)).toBe("a GitHub token");
    expect(await found(`${diff}diff --git a/${GITHUB}.md b/${GITHUB}`)).toBe("a GitHub token");
  });

  it("holds one whose end is cut off, though what is left was there", async () => {
    const diff = await diffOf({ "a.md": `${OLD}\n` }, { "a.md": `${OLD}-more\n` });
    expect(await found(diff.slice(0, -"-more\n".length))).toBe(NPM);
  });

  it("holds one that its description has, though a file held it", async () => {
    const diff = await diffOf({ "a.md": HELD }, { "a.md": near("one more") });
    expect(await found(diff, `Sets \`${OLD}\`.`)).toBe(NPM);
  });
});

describe("a run that changes docs/architecture.md beside such text", () => {
  const FILE = "docs/architecture.md";
  const text = readFileSync(join(import.meta.dirname, "../..", FILE), "utf8");
  let w: ClashWorld;
  afterEach(() => w.close());

  /** The world with that file on its default branch, and a run that adds a line right after that one. */
  async function begin(diff: (real: () => string, calls: number) => string | Promise<string>) {
    const adds = `sed -i.old '/${NAME}/a\\\n     One more line.\n' ${FILE} && rm -f ${FILE}.old\n`;
    w = await clashWorld({ "7/1": `${adds}${LEAVES_IT}` }, [7], { [FILE]: text });
    const { git, branch } = w.github.of(7);
    const real = () => `${git.call(w.github.of(7), "diff", `main...${branch}`)}\n`;
    const { gh } = w.github;
    let calls = 0;
    const shows: Gh = async (args) => (args[1] === "diff" ? diff(real, ++calls) : gh(args));
    Object.assign(w.runner.deps, { gh: shows });
    return () => calls;
  }
  /** Someone puts a new one beside it, on the pull request's branch. */
  const adds = async () => {
    const { branch } = w.github.of(7);
    const now = w.github.of(7).git("show", `${branch}:${FILE}`);
    await w.push(FILE, `${now.replace("One more line.", GITHUB)}\n`, "One more", branch);
  };

  it("goes all the way: pushed, reviewed and merged", async () => {
    let shown = "";
    const looks = await begin((real) => {
      shown = real();
      return shown;
    });
    await w.finish(7);
    expect(shown).toContain(NAME);
    expect(shown).toContain("+     One more line.");
    expect(w.runs(7)).toEqual([["pr", null]]);
    expect([looks(), w.state(7)]).toEqual([1, "in_review"]);
    await w.looks(4);
    expect(looks()).toBeGreaterThan(1);
    expect(w.state(7)).toBe("merged");
    expect(w.onMain(FILE)).toContain("One more line.");
  });

  it("is held as it ends when a new one is there too", async () => {
    await begin(async (real) => {
      await adds();
      return real();
    });
    await w.finish(7);
    expect(w.attempts(7)[0]?.reason).toBe(
      "its PR #107 holds what looks like a secret: a GitHub token",
    );
    expect(w.state(7)).not.toBe("in_review");
  });

  it("is reviewed for what it shows then, and goes to the user for a new one", async () => {
    await begin((real, calls) => (calls === 1 ? "" : real()));
    await w.finish(7);
    await w.checks();
    expect([w.state(7), w.seen.length]).toEqual(["in_review", 1]);
    await adds();
    await w.checks();
    expect([w.state(7), w.seen.length]).toEqual(["needs_user", 1]);
  });
});
