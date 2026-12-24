// The guard's one exception: the exact undo of a merge that broke the base branch passes without the
// label. Real git, on a repo of its own; GitHub's API is a pretend one.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import type { GitHub } from "../proof-comment.ts";
import { CONTEXT, runGuard, TRIGGER_WORKFLOW } from "../test-guard.ts";

const TEST = "engine/test/sum.test.ts";
const SUM = "engine/src/sum.ts";
const GAP = "\n".repeat(8);
type Files = Record<string, string | null>;

let dir: string;
let merge: string;
/** What the base branch's own runs came to, by commit. */
let runs: { sha: string; conclusion: string; event?: string; branch?: string }[];

const git = (args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
const sha = (ref = "HEAD") => git(["rev-parse", ref]).trim();
/** Commits files on the branch checked out. */
function save(files: Files) {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) git(["rm", "-q", path]);
    else {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }
  git(["add", "-A"]);
  git(["commit", "-qm", "work"]);
  return sha();
}
/** A pull request's work merged into `main` as GitHub's button does. */
function merged(files: Files) {
  git(["checkout", "-q", "-B", "work", "main"]);
  save(files);
  git(["checkout", "-q", "main"]);
  git(["merge", "-q", "--no-ff", "-m", "Merge", "work"]);
  return sha();
}
/** What the guard says of a pull request into `main` whose head is what is checked out. */
async function judged() {
  const head = sha();
  git(["update-ref", "refs/remotes/origin/main", "main"]);
  git(["update-ref", "refs/pull/7/head", head]);
  const repo = { full_name: "owner/repo" };
  const pull = {
    number: 7,
    state: "open",
    head: { sha: head, ref: "x", repo },
    base: { ref: "main" },
  };
  const trigger = { head_sha: head, event: "pull_request", path: TRIGGER_WORKFLOW };
  const statuses: { state: string; context: string; description: string }[] = [];
  const github: GitHub = {
    get: async <T>(path: string) => {
      if (path.includes("head_sha=")) {
        const workflow_runs = runs.map(({ sha: head_sha, conclusion, event, branch }, id) => ({
          ...{ id, head_sha, conclusion, path: ".github/workflows/ci.yml" },
          ...{ event: event ?? "push", head_branch: branch ?? "main" },
        }));
        return { workflow_runs } as T;
      }
      if (/\/actions\/runs\/1$/.test(path)) return { ...trigger, head_repository: repo } as T;
      if (/\/commits\/\w+\/pulls/.test(path)) return [pull] as T;
      if (/\/labels/.test(path)) return [] as T;
      throw new Error(`unexpected ${path}`);
    },
    send: async (_method, _path, body) => {
      statuses.push(body as (typeof statuses)[number]);
    },
    download: async () => Buffer.from(""),
  };
  const site = { repo: "owner/repo", server: "https://github.com" } as Parameters<
    typeof runGuard
  >[1];
  await runGuard(github, site, 1, (args) => git(args));
  const last = statuses.filter((one) => one.context === CONTEXT).at(-1);
  return { state: last?.state, says: last?.description };
}
const revert = (commit = merge) => git(["revert", "--no-edit", "-m", "1", commit]);
const passes = { state: "success", says: expect.stringContaining("no label needed") };
const waits = { state: "failure", says: expect.stringContaining("add the tests-approved label") };

beforeEach(async () => {
  dir = await tempDir();
  git(["init", "-q", "-b", "main"]);
  // It is its own `origin`: only `refs/remotes/origin/main` is what the guard goes by.
  git(["remote", "add", "origin", dir]);
  save({ [TEST]: "expect(sum(1, 2)).toBe(3);\n", [SUM]: `// top\n${GAP}a + b\n` });
  merge = merged({
    [TEST]: "expect(sum(1, 2)).toBe(4);\n",
    [SUM]: `// top\n${GAP}a + b + 1\n`,
    "new.test.ts": "x\n",
  });
  runs = [{ sha: merge, conclusion: "failure" }];
  git(["checkout", "-q", "-b", "undo", "main"]);
});

describe("the exact undo of a merge that broke the base branch", () => {
  it("needs no label, though it takes tests back", async () => {
    revert();
    expect(await judged()).toMatchObject(passes);
  });

  it("needs none when the first of its files is one the merge brought in", async () => {
    git(["checkout", "-q", "main"]);
    merge = merged({ "a/new.md": "x\n", [TEST]: "// weaker\n" });
    runs = [{ sha: merge, conclusion: "failure" }];
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(passes);
  });

  it("needs none when others changed other files since", async () => {
    git(["checkout", "-q", "main"]);
    save({ "docs/a.md": "a\n" });
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(passes);
  });
});

describe("the label is needed as ever", () => {
  it.each<[string, () => void]>([
    ["it changes one more file", () => save({ "docs/a.md": "a\n" })],
    ["it keeps some of the merge", () => save({ [SUM]: `// top\n${GAP}a + b + 1\n` })],
    ["it gives a test back otherwise than it was", () => save({ [TEST]: "\n" })],
  ])("when %s", async (_, change) => {
    revert();
    change();
    expect(await judged()).toMatchObject(waits);
  });

  it("when anyone changed one of the merge's files since", async () => {
    git(["checkout", "-q", "main"]);
    save({ [SUM]: `// ours\n${GAP}a + b + 1\n` });
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("when the base branch has moved on without it", async () => {
    revert();
    git(["checkout", "-q", "main"]);
    save({ "docs/a.md": "a\n" });
    git(["checkout", "-q", "undo"]);
    expect(await judged()).toMatchObject(waits);
  });

  it("when it changes anything in .github, however harmless", async () => {
    git(["checkout", "-q", "main"]);
    merge = merged({ ".github/CODEOWNERS": "x\n", [TEST]: "// weaker\n" });
    runs = [{ sha: merge, conclusion: "failure" }];
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("when it undoes a merge inside a pull request, not one of the base branch's own", async () => {
    // A branch that took main in, whose undo would take out what main had.
    git(["checkout", "-q", "-B", "work", "main~1"]);
    save({ "docs/b.md": "b\n" });
    git(["merge", "-q", "--no-ff", "-m", "Take main in", "main"]);
    const inner = sha();
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "Merge", "work"]);
    runs = [inner, sha()].map((one) => ({ sha: one, conclusion: "failure" }));
    git(["checkout", "-q", "-B", "undo"]);
    revert(inner);
    runs = runs.filter((one) => one.sha === inner);
    expect(await judged()).toMatchObject(waits);
  });

  it("when what it undoes is a commit of its own, not a merge", async () => {
    git(["checkout", "-q", "main"]);
    const own = save({ [TEST]: "// by hand\n" });
    runs = [{ sha: own, conclusion: "failure" }];
    git(["checkout", "-q", "-B", "undo"]);
    git(["revert", "--no-edit", own]);
    expect(await judged()).toMatchObject(waits);
  });

  it.each<[string, Partial<(typeof runs)[number]>[]]>([
    ["passed", [{ conclusion: "success" }]],
    ["passed when run again", [{ conclusion: "failure" }, { conclusion: "success" }]],
    ["never ran", []],
    ["failed only on a pull request", [{ conclusion: "failure", event: "pull_request" }]],
    ["failed only on another branch", [{ conclusion: "failure", branch: "other" }]],
  ])("when the merge's checks %s", async (_, came) => {
    runs = came.map((one) => ({ sha: merge, conclusion: "success", ...one }));
    revert();
    expect(await judged()).toMatchObject(waits);
  });
});
