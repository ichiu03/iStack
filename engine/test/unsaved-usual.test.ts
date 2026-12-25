// Which copies go unasked and which are asked about, as whole runs end: with real git, a pretend `claude`
// that leaves what a worker or its helpers do, and a pull request handed in. A question about a usual run
// would teach the user to press Delete; one that isn't asked loses work.
import { existsSync } from "node:fs";
import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASKS, COMMITS, ends, OUT_OF_MONEY } from "../../test-support/cant-do-world.ts";
import { type CleanupWorld, cleanupWorld } from "../../test-support/cleanup-world.ts";

vi.setConfig({ testTimeout: 60_000 }); // whole runs with real git

let w: CleanupWorld;
beforeEach(async () => {
  w = await cleanupWorld();
});
afterEach(() => w.x.close());

const AS = "git -c user.name=w -c user.email=w@example.com";
/** Shell that writes these files, with a line in each. */
const writes = (...paths: string[]) =>
  paths.map((path) => `mkdir -p "$(dirname "${path}")"\necho one > "${path}"\n`).join("");
const RULES = [
  ...[".env", "*.p12", "/dist/", "notes/", "node_modules/", ".next/", ".expo/", ".build/"],
  ...[".swc/", ".astro/", "next-env.d.ts", ".DS_Store"],
];
/** Shell that does the run's work: a repo with files in its `build`, a fixture's packages and a file of notes. */
const DOES =
  `printf '%s\\n' ${RULES.map((one) => `'${one}'`).join(" ")} > .gitignore\n` +
  `${writes("build/tool.txt", "fix/node_modules/a/i.js", "notes/kept.md", "done.txt")}` +
  `git add -f fix notes\n${COMMITS}`;
const HANDS_IN = `${ASKS}${ends()}`;
/** Shell that gives a helper its own work tree in the copy, and does this there. */
const helper = (name: string, does = "") =>
  `git worktree add -q -b "${name}" "trees/${name}"\n(cd "trees/${name}"\n${does}:)\n`;

const REWORDS = `${AS} commit -q --amend -m 'Other words'\n`;
const AMENDED = `echo two >> done.txt\n${AS} commit -qa --amend -m 'Its work, and more'\n`;
const SMALL = `${writes("a.txt", "b.txt")}${COMMITS}git reset -q --soft HEAD~1\ngit reset -q
git add a.txt\n${AS} commit -qm 'A'\ngit add b.txt\n${AS} commit -qm 'B'\n`;
const REBASED = `${writes("a.txt")}${COMMITS}${writes("b.txt")}${COMMITS}echo two >> a.txt
git add a.txt\n${AS} commit -q --fixup HEAD~1\nGIT_SEQUENCE_EDITOR=: ${AS} rebase -q -i --autosquash HEAD~3\n`;

describe("the copy of a run that handed in its work", () => {
  it.each([
    ["did no more", ""],
    [
      "installed, built and tested",
      writes("node_modules/a/i.js", "dist/app.js", "app/node_modules/a/i.js"),
    ],
    [
      "was built by Next.js",
      writes(".next/cache/x.pack", ".next/server/page.js", ".swc/x", "next-env.d.ts"),
    ],
    [
      "was built by Expo, Swift and Astro",
      writes("app/.expo/x", ".build/debug/x", ".astro/x.d.ts"),
    ],
    ["reworded its commit", REWORDS],
    ["amended its commit", AMENDED],
    ["amended it twice", `${AMENDED}${AMENDED}`],
    ["made one commit into small ones", SMALL],
    ["put a fix into an earlier commit by a rebase", REBASED],
    ["had two helpers, whose work trees are clean", `${helper("one")}${helper("two")}`],
    [
      "had a helper that installed and built, on what was handed in",
      helper("one", writes("node_modules/a/i.js", "dist/app.js")),
    ],
  ])("goes unasked when it %s", async (_, more) => {
    const { outcome } = await w.x.run(`${DOES}${more}${HANDS_IN}`);
    expect([outcome, w.kept(), existsSync(w.copyOf())]).toEqual(["pr", [], false]);
  });

  const file = (path: string) => `1 changed or new file (${path})`;
  const tree = "1 work tree inside it, which is deleted with it (trees/one)";
  it.each([
    ...[
      ...["build/.env", "src/build/.env", "cmd/target/.env", "build/cert.p12", "docs/out/.env"],
      // Its `notes/` is what is ignored, though it has a file of it.
      ...["notes/build/plan.md", "build/dist/.env", "fix/node_modules/b/i.js"],
    ].map((path) => [`left ${path}`, writes(path), file(path)]),
    [
      "gave up a line of commits",
      `${writes("a.txt")}${COMMITS}${writes("b.txt")}${COMMITS}git reset -q --hard HEAD~2\n`,
      "2 commits",
    ],
    [
      "gave up commits that end in one that takes them back",
      `${writes("a.txt")}${COMMITS}${AS} revert --no-edit HEAD >&2\ngit reset -q --hard HEAD~2\n`,
      "2 commits",
    ],
    [
      "gave up commits that end in one that takes them back, and reworded the one before",
      `${writes("a.txt")}${COMMITS}${AS} revert --no-edit HEAD >&2\ngit reset -q --hard HEAD~2\n${REWORDS}`,
      "2 commits",
    ],
    [
      "took a file out of its commit by an amend",
      `${writes("plan.md", "more.txt")}${COMMITS}git rm -q plan.md\n${REWORDS}`,
      "1 commit",
    ],
    [
      "had a helper whose work tree was moved out of it, with a link to that",
      `${helper("one")}mv trees/one ../moved\nln -s "$PWD/../moved" trees/one\n`,
      `${file("trees/one")} and 1 work tree inside it, which is deleted with it (trees/one)`,
    ],
    [
      "had a helper with an unsaved file",
      helper("one", writes("new.md")),
      `${file("trees/one/new.md")} and ${tree}`,
    ],
    [
      "had a helper with a file the repo ignores",
      helper("one", writes("build/.env")),
      `${file("trees/one/build/.env")} and ${tree}`,
    ],
    [
      "had a helper with a file that is only staged",
      helper("one", `${writes("new.md")}git add new.md\nrm new.md\n`),
      `${file("trees/one/new.md")} and ${tree}`,
    ],
    [
      "had a helper with a rebase it hadn't finished",
      helper(
        "one",
        `GIT_SEQUENCE_EDITOR="sh -c 'echo break > \\$1' sh" ${AS} rebase -q -i HEAD~1\n`,
      ),
      `an unfinished rebase and ${tree}`,
    ],
    [
      "had a helper with a commit that is nowhere else",
      helper("one", `${writes("new.md")}${COMMITS}`),
      `1 commit and ${tree}`,
    ],
  ])("is asked about when it %s", async (_, more, what) => {
    const { outcome } = await w.x.run(`${DOES}${more}${HANDS_IN}`);
    expect([outcome, w.kept().map((one) => one.what)]).toEqual(["pr", [what]]);
    expect(existsSync(w.copyOf())).toBe(true);
  });

  it("is asked about when it can't look into a folder of a helper's", async () => {
    const shut = `${writes("plans/one.md")}chmod 000 plans\n`;
    await w.x.run(`${DOES}${helper("one", shut)}${HANDS_IN}`);
    expect(w.kept()[0]?.what).toMatch(
      /^1 folder iStack can't open \(trees\/one\/plans; .* and 1 work/,
    );
    await chmod(join(w.copyOf(), "trees/one/plans"), 0o700);
    expect(await readFile(join(w.copyOf(), "trees/one/plans/one.md"), "utf8")).toBe("one\n");
  });
});

describe("the work a run that was cut off left", () => {
  it("is saved with what is new in packages its repo has files of, and no others", async () => {
    const more = writes(
      "fix/node_modules/b/i.js",
      "node_modules/c/i.js",
      "lib/node_modules/d/i.js",
    );
    const rules = `${DOES}: > .gitignore\n${COMMITS}`; // else it ignores all of these
    await w.x.run(`${rules}${more}echo two > fix/node_modules/a/i.js\n${OUT_OF_MONEY}`);
    const packages = w.x.saved().filter((path) => path.includes("node_modules"));
    expect(packages).toEqual(["fix/node_modules/a/i.js", "fix/node_modules/b/i.js"]);
    const now = w.x.inMirror("show", "refs/istack/saved/7-1:fix/node_modules/a/i.js");
    expect([now, w.kept(), existsSync(w.copyOf())]).toEqual(["two", [], false]);
  });
});
