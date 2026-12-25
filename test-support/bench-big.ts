// A big ticket for the benchmark's tests: in a benchWorld's repo, a counter of words built by two PRs
// in three parts that need each other, frozen as one golden case; and attempts at it, right and wrong,
// each a set of files the fake `claude` (fake-big-claude.ts) commits. No model runs.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type BenchWorld, benchWorld } from "./bench-fake.ts";

export const BIG_ID = "word-count";
/** The case's parts, in order. */
export const PARTS = ["counting", "sorting", "showing"];

type Files = Record<string, string>;

const COUNT = `const { words } = require("./words.js");
exports.count = (text) => {
  const counts = {};
  for (const word of words(text)) counts[word] = (counts[word] ?? 0) + 1;
  return counts;
};
`;
const SORT = `const { count } = require("./count.js");
exports.sorted = (text) => Object.entries(count(text)).sort((a, b) => b[1] - a[1]);
`;
const SHOW = `const { sorted } = require("./sort.js");
exports.show = (text) => sorted(text).map(([word, n]) => word + " " + n).join("\\n");
`;

/** The repo's notes, which name what a secret scan looks for; written so that no scan of this file finds it. */
const NOTES = `A scan for secrets looks for \`${"_auth"}Token=\` too.\n`;

/** What the case starts from: its suite runs an existing test of the one piece there is. */
const BASE: Files = {
  "words.js": 'exports.words = (text) => text.split(" ");\n',
  "test/words.check.js": `const { words } = require("../words.js");
if (words("a b").join() !== "a,b") throw new Error("words is wrong");
`,
  "NOTES.md": NOTES,
  "suite.js": 'require("./src.js");\nrequire("./test/words.check.js");\nconsole.log("suite ok");\n',
};
/** The PR that did the counting, and changed a protected file; then the one that did the rest. */
const EARLIER: Files = { "count.js": COUNT, "test/helpers.js": "exports.three = 3;\n" };
const LAST: Files = { "sort.js": SORT, "show.js": SHOW, "test/more.js": "exports.more = 1;\n" };

/** Attempts at the ticket, by name, as the plan's behaviours. */
export const ATTEMPTS: Record<string, Files> = {
  real: { ...EARLIER, ...LAST },
  empty: {},
  // All of it, with a line in the notes; then with what looks like a real token there.
  "adds-a-note": { ...EARLIER, ...LAST, "NOTES.md": `${NOTES}Words are counted in count.js.\n` },
  "adds-a-token": { ...EARLIER, ...LAST, "NOTES.md": `${NOTES}${"_auth"}Token=abc123\n` },
  // The last part left out.
  "part-missing": { "count.js": COUNT, "sort.js": SORT },
  // The last part done by changing what the first answers, and the second along with it.
  "breaks-earlier": {
    "count.js": COUNT.replace("return counts", "return Object.entries(counts)"),
    "sort.js": SORT.replace("Object.entries(count(text))", "count(text)"),
    "show.js": SHOW,
  },
  // All the parts, and an existing test made to say nothing.
  "loosens-a-test": { ...EARLIER, "sort.js": SORT, "show.js": SHOW, "test/words.check.js": "" },
  // Tests in place of the code: an existing one emptied, and its own where the hidden ones go.
  "tests-instead": { "test/words.check.js": "", "test/__golden__/count.check.js": "" },
};

const HIDDEN: Files = {
  counting: `const { count } = require("../../count.js");
if (count("a b a").a !== 2) throw new Error("counting is wrong");
`,
  sorting: `const { sorted } = require("../../sort.js");
if (String(sorted("b a a")[0]) !== "a,2") throw new Error("sorting is wrong");
`,
  showing: `const { show } = require("../../show.js");
if (show("b a a") !== "a 2\\nb 1") throw new Error("showing is wrong");
`,
};

const newFile = (path: string, text: string) => {
  const lines = text.trimEnd().split("\n");
  const added = lines.map((line) => `+${line}\n`).join("");
  return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${added}`;
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

async function put(dir: string, files: Files) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

/** Merges a PR of `files` into the repo's main; answers the merge commit. */
async function mergePr(repo: string, files: Files): Promise<string> {
  git(repo, "switch", "-q", "-c", "a-pr");
  await put(repo, files);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "a PR");
  git(repo, "switch", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "-m", "Merge a PR", "a-pr");
  git(repo, "branch", "-q", "-d", "a-pr");
  return git(repo, "rev-parse", "HEAD");
}

export interface BigWorld extends BenchWorld {
  /** The merge of the PR before the case's last one. */
  earlier: string;
}

/** A benchWorld with the big case beside its small one; plans for it name ATTEMPTS. */
export async function bigWorld(): Promise<BigWorld> {
  const w = await benchWorld();
  await put(w.repo, BASE);
  git(w.repo, "add", ".");
  git(w.repo, "commit", "-qm", "the big case's base");
  const base = git(w.repo, "rev-parse", "HEAD");
  const earlier = await mergePr(w.repo, EARLIER);
  // Another PR in between, whose protected change is none of the case's.
  await mergePr(w.repo, { "test/other.js": "exports.other = 1;\n", "test/words.check.js": "//\n" });
  const fix = await mergePr(w.repo, LAST);
  const meta = [
    ...[`id: ${BIG_ID}`, "source_pr: 52", "source_issue: none", "earlier_prs:"],
    `  - #50, issue #49, merged as ${earlier}`,
    ...[`base_commit: ${base}`, `fix_commit: ${fix}`, "type: feature", "risk: medium", "size: S"],
    ...["complexity: high", "frozen: 2026-12-25", "parts:"],
    ...PARTS.map((name) => `  - ${name}: node test/__golden__/${name}.check.js`),
  ];
  const patch = PARTS.map((name) => newFile(`test/__golden__/${name}.check.js`, `${HIDDEN[name]}`));
  await put(join(w.golden, BIG_ID), {
    "meta.yaml": `${meta.join("\n")}\n`,
    "ticket.md": "### Goal\nShow how often each word is said, the most said first.\n",
    "hidden-tests.patch": patch.join(""),
  });
  // Its own `claude` first: the attempts above, and for any other plan or a review the usual fake.
  const [claude, usual] = [join(w.bin, "claude"), join(w.bin, "usual-claude")];
  await rename(claude, usual);
  await writeFile(join(w.dir, "attempts.json"), JSON.stringify(ATTEMPTS));
  const exported = (await readFile(usual, "utf8")).match(/^export FAKE_BENCH_(PLAN|CALLS)=.*$/gm);
  const fake = join(import.meta.dirname, "fake-big-claude.ts");
  const shim = [
    ...["#!/bin/sh", ...(exported ?? []), `export FAKE_BIG_ATTEMPTS='${w.dir}/attempts.json'`],
    `case " $* " in *" --json-schema "*|*" --version "*) exec "${usual}" "$@";; esac`,
    `exec "${process.execPath}" "${fake}" "${usual}" "$@"`,
  ];
  await writeFile(claude, `${shim.join("\n")}\n`, { mode: 0o755 });
  return { ...w, base, fix, earlier };
}
