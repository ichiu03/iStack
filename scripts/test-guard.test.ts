import { execFile, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../test-support/ledger-fixtures.ts";
import { APPROVAL_LABEL, changedTests } from "./test-guard.ts";

/** `git diff --name-status -z` output: each entry's fields end in a NUL. */
const z = (...entries: string[][]) => entries.map((fields) => `${fields.join("\0")}\0`).join("");

describe("changedTests", () => {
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
    ["added", z(["A", "engine/test/new.test.ts"], ["A", "e2e/new.spec.ts"]), []],
    [
      "not a test",
      z(
        ["M", "engine/src/server.ts"],
        ["M", "test-support/helpers.ts"],
        ["D", "docs/test-plan.md"],
        ["M", "scripts/test-guard.ts"],
        ["R100", "engine/src/old.ts", "engine/test/old.test.ts"],
      ),
      [],
    ],
  ])("%s", (_kind, nameStatus, expected) => {
    expect(changedTests(nameStatus)).toEqual(expected);
  });

  it("lists every changed test in a mixed diff and skips the rest", () => {
    const nameStatus = z(
      ["A", "engine/test/new.test.ts"],
      ["M", "app/test/launch-mode.test.ts"],
      ["R100", "engine/test/a.test.ts", "engine/test/b.test.ts"],
      ["M", "engine/src/api.ts"],
      ["D", "e2e/app.spec.ts"],
    );
    expect(changedTests(nameStatus)).toEqual([
      "app/test/launch-mode.test.ts",
      "engine/test/a.test.ts",
      "e2e/app.spec.ts",
    ]);
  });
});

// The guard as the workflow runs it: the real script on a real git repo with a base and a PR branch.
describe("the guard on a real repo", () => {
  const script = resolve(import.meta.dirname, "test-guard.ts");
  // Isolate git from the user's own config (signing, hooks, quoting).
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  let repo = "";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  };
  /** A PR branch off main with these files written, committed; returns its head commit. */
  const branch = async (name: string, files: Record<string, string>) => {
    git("checkout", "-q", "-b", name, "main");
    for (const [path, text] of Object.entries(files)) await write(path, text);
    git("add", "-A");
    git("commit", "-q", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const guard = async (head: string, approved: boolean) => {
    const run = promisify(execFile)(process.execPath, [script, "main", head], {
      cwd: repo,
      env: { ...env, TESTS_APPROVED: String(approved) },
    });
    return run.then(
      ({ stdout }) => ({ code: 0, output: stdout }),
      (error: { code: number; stderr: string }) => ({ code: error.code, output: error.stderr }),
    );
  };

  beforeAll(async () => {
    repo = await tempDir();
    git("init", "-q", "-b", "main");
    await write("engine/test/sum.test.ts", "expect(sum(1, 2)).toBe(3);\n");
    await write("e2e/über.spec.ts", "test('opens', () => {});\n");
    await write("engine/src/sum.ts", "export const sum = (a, b) => a + b;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });

  it("blocks a PR that weakens an existing test, listing it and naming the label", async () => {
    const head = await branch("weaken", {
      "engine/test/sum.test.ts": "expect(sum(1, 2)).toBeDefined();\n",
      "e2e/über.spec.ts": "test.skip('opens', () => {});\n",
    });
    const result = await guard(head, false);
    expect(result.code).toBe(1);
    expect(result.output).toContain("engine/test/sum.test.ts");
    expect(result.output).toContain("e2e/über.spec.ts");
    expect(result.output).toContain(`add the ${APPROVAL_LABEL} label`);
  });

  it("passes the same PR once the user approves it with the label", async () => {
    const result = await guard(git("rev-parse", "weaken"), true);
    expect(result.code).toBe(0);
    expect(result.output).toContain("engine/test/sum.test.ts");
  });

  it("passes a PR that only adds tests", async () => {
    const head = await branch("add-only", {
      "engine/test/sum-more.test.ts": "expect(sum(2, 2)).toBe(4);\n",
      "engine/src/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
    });
    const result = await guard(head, false);
    expect(result).toEqual({ code: 0, output: "No existing tests changed.\n" });
  });
});
