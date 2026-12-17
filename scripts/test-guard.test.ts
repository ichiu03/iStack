import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../test-support/ledger-fixtures.ts";
import { APPROVAL_LABEL, judge, protectedChanges, pushedChanges } from "./test-guard.ts";

/** `git diff --name-status -z` output: each entry's fields end in a NUL. */
const z = (...entries: string[][]) => entries.map((fields) => `${fields.join("\0")}\0`).join("");
const changedPaths = (prDiff: string) => protectedChanges(prDiff).map((change) => change.paths[0]);

describe("protectedChanges", () => {
  it.each([
    ["modified", z(["M", "engine/test/api.test.ts"]), ["engine/test/api.test.ts"]],
    [
      "deleted",
      z(["D", ".claude/skills/alfred/test-voice-mode.sh"]),
      [".claude/skills/alfred/test-voice-mode.sh"],
    ],
    [
      "renamed (by its base path)",
      z(["R087", "e2e/app.spec.ts", "e2e/moved.spec.ts"]),
      ["e2e/app.spec.ts"],
    ],
    ["type-changed", z(["T", "e2e/fixtures/data.json"]), ["e2e/fixtures/data.json"]],
    [
      "added",
      z(["A", "engine/test/new.test.ts"], ["A", "e2e/new.spec.ts"], ["A", "REVIEW.md"]),
      [],
    ],
    // A new workflow could fake another check's result, so even an added one needs approval.
    ["added workflow", z(["A", ".github/workflows/ci-2.yml"]), [".github/workflows/ci-2.yml"]],
    [
      "file renamed into the workflows folder",
      z(["R100", "docs/notes.yml", ".github/workflows/notes.yml"]),
      ["docs/notes.yml"],
    ],
    [
      "not protected",
      z(
        ["M", "engine/src/server.ts"],
        ["D", "docs/test-plan.md"],
        ["R100", "engine/src/old.ts", "engine/test/old.test.ts"],
        // Look-alikes the patterns' anchors keep out.
        ["M", "engine/src/x.test.ts.snap"],
        ["M", "foo-e2e/x.ts"],
        ["M", "contest/x.ts"],
        ["M", "scripts/mytest-x.sh"],
        ["M", ".claude/skills/alfred/test-x.sh.bak"],
        ["M", "app/package.json"],
        ["M", "docs/tsconfig-notes.md"],
        ["M", "engine/src/gh-extra.ts"],
      ),
      [],
    ],
  ])("%s", (_kind, prDiff, expected) => {
    expect(changedPaths(prDiff)).toEqual(expected);
  });

  // The checks that judge the tests are protected like the tests themselves.
  it.each([
    "engine/src/colocated.test.ts",
    "test-support/helpers.ts",
    "engine/test/fixtures/sample.json",
    "vitest.config.ts",
    "playwright.config.ts",
    "biome.json",
    ".jscpd.json",
    "tsconfig.build.json",
    ".github/workflows/ci.yml",
    "scripts/test-guard.ts",
    "engine/src/cli-run.ts",
    "engine/src/gh.ts",
    "REVIEW.md",
    ".claude/hooks/fast-tests.sh",
    "package.json",
  ])("protects %s", (path) => {
    expect(changedPaths(z(["M", path]))).toEqual([path]);
  });

  it("lists every protected change in a mixed diff and skips the rest", () => {
    const prDiff = z(
      ["A", "engine/test/new.test.ts"],
      ["M", "app/test/launch-mode.test.ts"],
      ["R100", "engine/test/a.test.ts", "engine/test/b.test.ts"],
      ["M", "engine/src/api.ts"],
      ["D", "e2e/app.spec.ts"],
    );
    expect(changedPaths(prDiff)).toEqual([
      "app/test/launch-mode.test.ts",
      "engine/test/a.test.ts",
      "e2e/app.spec.ts",
    ]);
  });
});

describe("pushedChanges", () => {
  const changes = protectedChanges(
    z(
      ["M", "engine/test/sum.test.ts"],
      ["R090", "e2e/old.spec.ts", "e2e/new.spec.ts"],
      ["M", "package.json"],
    ),
  );

  it.each([
    ["no push", "", []],
    ["a push touching one of them", z(["M", "package.json"]), ["package.json"]],
    [
      "a push editing a renamed test at its new path",
      z(["M", "e2e/new.spec.ts"]),
      ["e2e/old.spec.ts"],
    ],
    // Merging the base branch in brings its own edits; the PR's protected changes are untouched.
    ["a push touching other files", z(["M", "engine/src/sum.ts"], ["M", "app/test/x.test.ts"]), []],
    [
      "a force-push (no push diff)",
      null,
      ["engine/test/sum.test.ts", "e2e/old.spec.ts", "package.json"],
    ],
  ])("%s", (_kind, pushDiff, expected) => {
    expect(pushedChanges(changes, pushDiff)).toEqual(expected);
  });
});

describe("judge", () => {
  const changed = ["engine/test/sum.test.ts"];

  it("passes a PR that changes nothing protected", () => {
    expect(judge([], [], false)).toMatchObject({ pass: true, removeLabel: false });
  });

  it("fails an unapproved PR, listing the files and naming the label", () => {
    const verdict = judge(changed, changed, false);
    expect(verdict).toMatchObject({ pass: false, removeLabel: false });
    expect(verdict.message).toContain('  "engine/test/sum.test.ts"');
    expect(verdict.message).toContain(`add the ${APPROVAL_LABEL} label`);
  });

  it("passes an approved PR whose latest push left its protected changes alone", () => {
    expect(judge(changed, [], true)).toMatchObject({ pass: true, removeLabel: false });
  });

  it("fails an approved PR whose latest push changed protected files, and removes the label", () => {
    const verdict = judge(changed, changed, true);
    expect(verdict).toMatchObject({ pass: false, removeLabel: true });
    expect(verdict.message).toContain('  "engine/test/sum.test.ts"');
    expect(verdict.message).toContain("The label was removed");
  });
});

// The guard as the workflow runs it: the real script on a real git repo with a base and a PR branch,
// and a fake `gh` that records the calls it gets.
describe("the guard on a real repo", () => {
  // A test whose name would inject a workflow command if printed raw.
  const EVIL = "e2e/x\n::warning::injected.spec.ts";
  const script = resolve(import.meta.dirname, "test-guard.ts");
  let repo = "";
  let ghLog = "";
  // Isolate git from the user's own config (signing, hooks, quoting).
  const env = () => ({
    ...process.env,
    PATH: `${join(repo, ".bin")}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GITHUB_REPOSITORY: "owner/repo",
    PR: "7",
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env: env(), encoding: "utf8" }).trim();
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  };
  /** Commits these files on `name` (a new branch off main unless it exists); returns the head. */
  const commit = async (name: string, files: Record<string, string>) => {
    git("checkout", "-q", ...(git("branch", "--list", name) ? [name] : ["-b", name, "main"]));
    for (const [path, text] of Object.entries(files)) await write(path, text);
    git("add", "-A");
    git("commit", "-q", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const guard = async (head: string, approved: boolean, before = "") => {
    const run = promisify(execFile)(process.execPath, [script, "main", head], {
      cwd: repo,
      env: { ...env(), TESTS_APPROVED: String(approved), BEFORE: before },
    });
    return run.then(
      ({ stdout }) => ({ code: 0, output: stdout }),
      (error: { code: number; stderr: string }) => ({ code: error.code, output: error.stderr }),
    );
  };
  const ghCalls = async () => (await readFile(ghLog, "utf8").catch(() => "")).trim();

  beforeAll(async () => {
    repo = await tempDir();
    ghLog = join(repo, ".bin", "calls");
    await write(".bin/gh", `#!/bin/sh\necho "$*" >> "${ghLog}"\n`);
    await chmod(join(repo, ".bin", "gh"), 0o755);
    git("init", "-q", "-b", "main");
    await write(".gitignore", ".bin/\n");
    await write("engine/test/sum.test.ts", "expect(sum(1, 2)).toBe(3);\n");
    await write("e2e/über.spec.ts", "test('opens', () => {});\n");
    await write(EVIL, "test('runs', () => {});\n");
    await write("engine/src/sum.ts", "export const sum = (a, b) => a + b;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });

  it("blocks a PR that weakens an existing test, listing it and naming the label", async () => {
    const head = await commit("weaken", {
      "engine/test/sum.test.ts": "expect(sum(1, 2)).toBeDefined();\n",
      "e2e/über.spec.ts": "test.skip('opens', () => {});\n",
      [EVIL]: "test.skip('runs', () => {});\n",
    });
    const result = await guard(head, false);
    expect(result.code).toBe(1);
    expect(result.output).toContain("engine/test/sum.test.ts");
    expect(result.output).toContain("e2e/über.spec.ts");
    expect(result.output).toContain(`add the ${APPROVAL_LABEL} label`);
    // Each name is printed JSON-quoted, so none can start a line as a workflow command.
    expect(result.output).toContain(JSON.stringify(EVIL));
    expect(result.output.split("\n").filter((line) => line.startsWith("::"))).toEqual([]);
  });

  it("passes the same PR once the user approves it with the label", async () => {
    const result = await guard(git("rev-parse", "weaken"), true);
    expect(result.code).toBe(0);
    expect(result.output).toContain("engine/test/sum.test.ts");
  });

  it("keeps the approval when a later push leaves the protected files alone", async () => {
    const before = git("rev-parse", "weaken");
    const head = await commit("weaken", { "engine/src/sum.ts": "export const sum = 1;\n" });
    expect((await guard(head, true, before)).code).toBe(0);
    expect(await ghCalls()).toBe("");
  });

  it("removes the label and fails when a later push changes a protected file again", async () => {
    const before = git("rev-parse", "weaken");
    const head = await commit("weaken", {
      "engine/test/sum.test.ts": "expect(true).toBe(true);\n",
    });
    const result = await guard(head, true, before);
    expect(result.code).toBe(1);
    expect(result.output).toContain("The label was removed");
    expect(await ghCalls()).toBe(
      `api -X DELETE repos/owner/repo/issues/7/labels/${APPROVAL_LABEL}`,
    );
  });

  it("treats a force-push as changing every protected file in the PR", async () => {
    // The same edit, committed again on a rewritten branch: the old head is no longer an ancestor.
    const edit = { "engine/test/sum.test.ts": "// gone\n" };
    const before = await commit("old-history", edit);
    const head = await commit("new-history", edit);
    expect((await guard(head, true, before)).output).toContain("The label was removed");
  });

  it("passes a PR that only adds tests", async () => {
    const head = await commit("add-only", {
      "engine/test/sum-more.test.ts": "expect(sum(2, 2)).toBe(4);\n",
      "engine/src/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
    });
    const result = await guard(head, false);
    expect(result).toEqual({ code: 0, output: "No existing tests or checks changed.\n" });
  });

  it("ignores test edits made on the base branch after the PR branched off it", async () => {
    const head = await commit("behind", { "engine/src/sum.ts": "export const sum = 0;\n" });
    git("checkout", "-q", "main");
    await write("engine/test/sum.test.ts", "expect(sum(2, 3)).toBe(5);\n");
    git("commit", "-q", "-am", "main edits a test");
    const result = await guard(head, false);
    expect(result).toEqual({ code: 0, output: "No existing tests or checks changed.\n" });
  });
});
