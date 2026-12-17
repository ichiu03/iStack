import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readCase, readCases } from "../src/bench/golden.ts";
import { renderResults, skipPattern, validateCases } from "../src/bench/validate.ts";

// A tiny source repo: the base commit's lib.sh prints "old", the fix commit's prints "new". The
// hidden test checks for "new". Its suite is suite.sh, run by a fake pnpm, so no install happens.
let repo: string;
let base: string;
let fix: string;
let fakePnpm: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd })
    .toString()
    .trim();

async function commit(files: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(files)) await writeFile(join(repo, name), text);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "step");
  return git(repo, "rev-parse", "HEAD");
}

const PATCH = (check: string) => `diff --git a/test/__golden__/check.sh b/test/__golden__/check.sh
new file mode 100644
--- /dev/null
+++ b/test/__golden__/check.sh
@@ -0,0 +1 @@
+${check}
`;

type Case = { id: string; fixCommit?: string; check?: string; flaky?: string[] };

async function caseFolder(root: string, { id, fixCommit = fix, check, flaky = [] }: Case) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  const flakyLines = flaky.map((name) => `  - ${name}\n`).join("");
  await writeFile(
    join(dir, "meta.yaml"),
    `# A test case\nid: ${id}\nsource_pr: 7\nsource_issue: 6\nbase_commit: ${base}\nfix_commit: ${fixCommit}\ntype: bugfix\nrisk: low\nsize: S\ncomplexity: low\nfrozen: 2026-12-17\nhidden_tests:\n  - sh test/__golden__/check.sh\nflaky_tests:\n${flakyLines}ticket_edit: none, so PR #7 stays unnamed\n`,
  );
  await writeFile(join(dir, "ticket.md"), "Print new.\n");
  await writeFile(join(dir, "hidden-tests.patch"), PATCH(check ?? '[ "$(sh lib.sh)" = new ]'));
  return dir;
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "istack-test-"));
  repo = join(dir, "repo");
  await mkdir(repo);
  git(repo, "init", "-q");
  // The suite fails on its second run in a checkout holding a .flaky marker, and when flaky tests
  // are listed it insists on getting vitest's -t filter.
  const suite = [
    'if [ -e .flaky ] && [ -e .ran ]; then echo "second run broke"; exit 1; fi',
    "touch .ran",
    'if [ -e .needs-skip ] && ! printf "%s\\n" "$@" | grep -qx -- -t; then echo "no -t"; exit 1; fi',
  ].join("\n");
  base = await commit({ "lib.sh": "echo old\n", "suite.sh": suite, "package.json": "{}" });
  fix = await commit({ "lib.sh": "echo new\n" });
  fakePnpm = join(dir, "pnpm.sh");
  await writeFile(
    fakePnpm,
    'cmd=$1; shift\ncase $cmd in install) exit 0;; test) exec sh suite.sh "$@";; esac\nexit 9\n',
  );
});

const options = (workRoot: string) => ({
  repo,
  workRoot,
  concurrency: 2,
  pnpm: async () => ["sh", fakePnpm],
});

describe("validating golden cases", () => {
  it("passes a good case and fails each broken one with its reason, in order", async () => {
    const root = await mkdtemp(join(tmpdir(), "istack-test-"));
    const cases = [
      await caseFolder(root, { id: "a-good" }),
      // Deliberately broken: the "fix" is the base commit, so the hidden test can't pass there.
      await caseFolder(root, { id: "b-no-fix", fixCommit: base }),
      // A hidden test that doesn't need the fix: it passes at the base commit already.
      await caseFolder(root, { id: "c-passes-at-base", check: "true" }),
    ];
    const golden = await readCases(root);
    expect(golden.map((one) => one.dir)).toEqual(cases);
    const { results } = await validateCases(golden, options(join(root, "work")));

    expect(results.map((one) => [one.id, one.ok])).toEqual([
      ["a-good", true],
      ["b-no-fix", false],
      ["c-passes-at-base", false],
    ]);
    expect(results[0]?.steps.every((step) => step.ok)).toBe(true);
    expect(results[1]?.reason).toMatch(/^hidden at fix: `sh test\/__golden__\/check.sh` failed/);
    expect(results[2]?.reason).toMatch(/^hidden at base: `sh test\/__golden__\/check.sh` passed/);
    const table = renderResults(results);
    expect(table).toContain("| a-good | #7 | yes | yes | yes | yes | pass |");
    expect(table).toContain("| b-no-fix | #7 | yes | NO | yes | yes | FAIL |");
    expect(table).toContain("1 of 3 cases pass validation.");
  }, 60_000);

  it("fails a case whose base suite flakes, and leaves listed flaky tests out", async () => {
    const root = await mkdtemp(join(tmpdir(), "istack-test-"));
    await caseFolder(root, { id: "flaky" });
    await caseFolder(root, { id: "listed", flaky: ["slow one", "a (b)"] });
    // Each case's base is the base plus a marker the suite looks for, tagged so it stays fetchable.
    const marked = async (marker: string) => {
      git(repo, "reset", "-q", "--hard", base);
      const sha = await commit({ [marker]: "" });
      git(repo, "tag", marker.slice(1), sha);
      git(repo, "reset", "-q", "--hard", fix);
      return sha;
    };
    const bases = { flaky: await marked(".flaky"), listed: await marked(".needs-skip") };
    const golden = (await readCases(root)).map((one) => ({
      ...one,
      baseCommit: one.id === "flaky" ? bases.flaky : bases.listed,
    }));
    const { results } = await validateCases(golden, options(join(root, "work")));

    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.reason).toMatch(
      /^suite run 2 failed at the base commit\n.*second run broke/s,
    );
    expect(results[1]?.steps).toEqual([
      { step: "suite run 1", ok: true },
      { step: "suite run 2", ok: true },
      { step: "hidden at base", ok: true },
      { step: "hidden at fix", ok: true },
    ]);
  }, 60_000);

  it("leaves the source repo as it was and refuses a work root inside it", async () => {
    const root = await mkdtemp(join(tmpdir(), "istack-test-"));
    await caseFolder(root, { id: "good" });
    const refs = git(repo, "show-ref");
    const status = git(repo, "status", "--porcelain");
    await validateCases(await readCases(root), options(join(root, "work")));
    expect(git(repo, "show-ref")).toBe(refs);
    expect(git(repo, "status", "--porcelain")).toBe(status);

    await expect(validateCases([], options(join(repo, "work")))).rejects.toThrow(/is inside/);
  }, 60_000);
});

describe("the case format", () => {
  it("names the missing field or file", async () => {
    const root = await mkdtemp(join(tmpdir(), "istack-test-"));
    const dir = await caseFolder(root, { id: "one" });
    const meta = join(dir, "meta.yaml");
    const text = execFileSync("cat", [meta]).toString();
    await writeFile(meta, text.replace(/^fix_commit: .*\n/m, ""));
    await expect(readCase(dir)).rejects.toThrow(`${meta}: fix_commit is missing`);
    await writeFile(meta, text.replace(/^base_commit: .*$/m, "base_commit: abc123"));
    await expect(readCase(dir)).rejects.toThrow("base_commit must be a full commit id");
    await writeFile(meta, text.replace("  - sh test/__golden__/check.sh\n", ""));
    await expect(readCase(dir)).rejects.toThrow("hidden_tests lists no command");
    await writeFile(meta, text.replace("id: one", "id: two"));
    await expect(readCases(root)).rejects.toThrow("id must match the folder name");
    await writeFile(meta, text);
    expect((await readCase(dir)).flakyTests).toEqual([]);
  });

  it("builds a -t filter that skips exactly the listed tests", () => {
    expect(skipPattern([])).toEqual([]);
    const [flag, pattern = ""] = skipPattern(["slow one", "a (b)"]);
    expect(flag).toBe("-t");
    const runs = (name: string) => new RegExp(pattern).test(name);
    expect(["slow one", "a (b)"].map(runs)).toEqual([false, false]);
    expect(["slow one too", "fast", "a b"].map(runs)).toEqual([true, true, true]);
  });
});
