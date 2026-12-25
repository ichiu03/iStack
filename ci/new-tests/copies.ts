// Copies of the repo the new-tests check runs tests in, and what a PR changes about the tests. The
// old copy is the base commit's code with the PR's tests and their helpers laid over it, so the only
// thing that differs from the PR's own copy is the code under test.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Tests, and what only tests use: laid over the old code, and never what a test covers. */
const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_SIDE = [
  TEST,
  /(^|\/)(e2e|test)\//,
  /(^|\/)test-[^/]*\.sh$/,
  /^test-support\//,
  /^(vitest|playwright)\.config\.ts$/,
];
const TEST_FILE = [TEST, /(^|\/)test-[^/]*\.sh$/];

const matches = (patterns: RegExp[], path: string) => patterns.some((p) => p.test(path));
export const isTestSide = (path: string) => matches(TEST_SIDE, path);
/** Tests Vitest or Playwright could run, not a shell script. */
export const canRun = (path: string) => TEST.test(path);
/** What the tests don't run. Skills and agents' rules are text too, but the code reads those. */
const DOCS = /^(docs|reports|research_notes)\/|(^|\/)README\.md$/;

/** Whether a PR changes nothing but tests, their helpers and docs, so nothing they test can change. */
export const onlyTests = (changes: Change[]) =>
  changes
    .flatMap(({ old, now }) => [old, now])
    .every((path) => path === null || isTestSide(path) || DOCS.test(path));

export const isTestFile = (path: string) => matches(TEST_FILE, path);

/** A file the PR changes: its path on each side, null where it isn't there. */
export interface Change {
  old: string | null;
  now: string | null;
}

const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });

/** Parses `git diff --name-status -z -M`, where a rename carries both paths. */
export function parseChanges(nameStatus: string): Change[] {
  const fields = nameStatus.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const [status, path] = [fields[i], fields[i + 1]];
    const renamed = status.startsWith("R");
    changes.push({
      old: status === "A" ? null : path,
      now: status === "D" ? null : renamed ? fields[i + 2] : path,
    });
    i += renamed ? 3 : 2;
  }
  return changes;
}

/** The lines of `path` the PR wrote, from a `git diff -U0`'s hunk headers. */
export function parseChangedLines(diff: string): Set<number> {
  const lines = new Set<number>();
  for (const [, start, count = "1"] of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))
    for (let i = 0; i < Number(count); i++) lines.add(Number(start) + i);
  return lines;
}

/** One PR's two commits, and the copies made of them under `scratch`. */
export class Copies {
  readonly repo: string;
  readonly scratch: string;
  /** Where the PR left its branch, so later work there isn't taken for the PR's. */
  readonly base: string;
  readonly head: string;

  constructor(repo: string, scratch: string, base: string, head: string) {
    this.repo = repo;
    // A Mac's temp folder is reached through a symlink, and Playwright finds tests by real path.
    this.scratch = realpathSync(scratch);
    this.base = git(repo, ["merge-base", base, head]).trim();
    this.head = head;
  }

  changes(): Change[] {
    const range = `${this.base}..${this.head}`;
    return parseChanges(git(this.repo, ["diff", "--name-status", "-z", "-M", range]));
  }

  changedLines(path: string): Set<number> {
    const args = ["diff", "-U0", "-M", `${this.base}..${this.head}`, "--", path];
    return parseChangedLines(git(this.repo, args));
  }

  has(at: "base" | "head", path: string): boolean {
    return git(this.repo, ["ls-tree", "--name-only", this[at], "--", path]) !== "";
  }

  /** The text of `path` at the base or the head. */
  read(at: "base" | "head", path: string): string {
    return git(this.repo, ["show", `${this[at]}:${path}`]);
  }

  /** The TypeScript files at the head that aren't on the tests' side: the code under test. */
  sources(): string[] {
    const files = git(this.repo, ["ls-tree", "-r", "-z", "--name-only", this.head]).split("\0");
    return files.filter((file) => /(?<!\.d)\.tsx?$/.test(file) && !isTestSide(file));
  }

  /** A fresh copy of a commit, sharing the installed packages. It is a clone, so its git can be told to
   * pass over the link to them (`.gitignore` names only a folder), which a test that lists the repo's
   * files would take for one; and what a test does with git there stays there. */
  make(name: string, at: "base" | "head"): string {
    const dir = join(this.scratch, name);
    // By its id: `head` may be a name, which a clone doesn't have.
    const commit = git(this.repo, ["rev-parse", `${this[at]}^{commit}`]).trim();
    git(this.repo, ["clone", "--quiet", "--shared", "--no-checkout", this.repo, dir]);
    git(dir, ["checkout", "--quiet", "--detach", commit]);
    const packages = join(this.repo, "node_modules");
    if (existsSync(packages)) symlinkSync(packages, join(dir, "node_modules"));
    const info = join(dir, ".git/info");
    mkdirSync(info, { recursive: true });
    writeFileSync(join(info, "exclude"), "/node_modules\n");
    return dir;
  }

  /** Lays the PR's tests and their helpers from its own copy over the old one. */
  layTests(changes: Change[], from: string, over: string): void {
    for (const { old, now } of changes) {
      if (old && isTestSide(old)) rmSync(join(over, old), { force: true });
      if (!now || !isTestSide(now)) continue;
      mkdirSync(dirname(join(over, now)), { recursive: true });
      cpSync(join(from, now), join(over, now), { verbatimSymlinks: true });
    }
  }

  /** Takes the copies away, and all the runs left beside them. */
  remove(): void {
    for (const left of readdirSync(this.scratch))
      rmSync(join(this.scratch, left), { recursive: true, force: true });
  }
}

export const readCopy = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
