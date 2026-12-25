// The guard's one exception: the exact undo of a merge that broke the base branch passes without the
// label. Real git, on a repo of its own; GitHub's API is a pretend one.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import type { GitHub } from "../proof-comment.ts";
import { CONTEXT, runGuard, TRIGGER_WORKFLOW } from "../test-guard.ts";

const FLOW = { timeout: 60_000 }; // real git, many times over
const TEST = "engine/test/sum.test.ts";
const SUM = "engine/src/sum.ts";
const GAP = "\n".repeat(8);
type Files = Record<string, string | null>;

let dir: string;
let merge: string;
/** What the required check came to in the base branch's own runs, by commit; those on any not named passed. */
let runs: {
  sha: string;
  conclusion: string;
  event?: string;
  branch?: string;
  job?: string;
  cut?: string;
}[];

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
/** GitHub's list of the runs on a commit that `event` started. */
function runsOn(head_sha: string, event: string) {
  const known = runs.map((one) => ({ event: "push", branch: "main", ...one }));
  const passed = { conclusion: "success", event: "push", branch: "main", sha: head_sha };
  const unnamed = !known.some((one) => one.sha === head_sha);
  // The one added is the first past those named, whose jobs all passed.
  const workflow_runs = [...known, ...(unnamed ? [passed] : [])].flatMap((one, i) => {
    if (one.sha !== head_sha || one.event !== event) return [];
    const run = { id: 100 + i, event, head_sha, head_branch: one.branch, status: "completed" };
    return [{ ...run, conclusion: one.conclusion, path: ".github/workflows/ci.yml" }];
  });
  return { workflow_runs };
}
/** The jobs of one: the required check, `job` in place of it, or a job cut short that it gathers. */
function jobsOf(run: number) {
  const { conclusion = "success", job = "check", cut } = runs[run - 100] ?? {};
  const one = { id: 1, status: "completed", steps: [{}] }; // as of a job that ran
  const passed = job === "check" ? [] : [{ ...one, name: "check", conclusion: "success" }];
  const part = cut ? [{ ...one, name: "windows", conclusion: cut }] : [];
  return { jobs: [{ ...one, name: job, conclusion }, ...passed, ...part] };
}
/** A commit as GitHub tells of it. */
function commitAt(ref: string) {
  const [own, tree, ...parents] = git(["log", "-1", "--format=%H %T %P", ref]).trim().split(" ");
  const commit = { tree: { sha: tree }, committer: { date: "2026-12-24T00:00:00Z" } };
  return { sha: own, parents: parents.map((one) => ({ sha: one })), commit };
}
const required_status_checks = [{ context: "check" }, { context: "test-guard" }];
const RULES = [{ type: "required_status_checks", parameters: { required_status_checks } }];
/** What GitHub says of the required checks, and of a commit. */
const READS: [RegExp, (...found: string[]) => unknown][] = [
  [/\/rules\/branches\/main/, () => RULES],
  [/head_sha=(\w+)&event=(\w+)/, (of = "", event = "") => runsOn(of, event)],
  [/\/runs\/(\d+)\/jobs/, (run) => jobsOf(Number(run))],
  [/\/commits\/([0-9a-f]{40})$/, (ref = "") => commitAt(ref)],
];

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
      const known = READS.find(([pattern]) => pattern.test(path));
      if (known) return known[1](...(known[0].exec(path) ?? []).slice(1)) as T;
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
/** Someone's own commit on the base branch, on which the checks came to `conclusion`. */
function onMain(path: string, conclusion: string, event = "push") {
  git(["checkout", "-q", "main"]);
  runs.push({ sha: save({ [path]: "x\n" }), conclusion, event });
}
/** The base branch's checks fail on its newest commit as well. */
const stillFails = () => runs.push({ sha: sha("main"), conclusion: "failure" });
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

describe("the exact undo of a merge that broke the base branch", FLOW, () => {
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
    stillFails();
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(passes);
  });
});

describe("the label is needed as ever", FLOW, () => {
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
    stillFails();
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("when the base branch has moved on without it", async () => {
    revert();
    git(["checkout", "-q", "main"]);
    save({ "docs/a.md": "a\n" });
    stillFails();
    git(["checkout", "-q", "undo"]);
    expect(await judged()).toMatchObject(waits);
  });

  it("when it was made on an older commit, so that merging it keeps some of what broke", async () => {
    // Its pull request had two commits: the first brought a test, the second the change that broke main.
    git(["checkout", "-q", "main"]);
    const old = sha();
    git(["checkout", "-q", "-B", "work"]);
    const first = save({ "price.test.ts": "expect(price()).toBe(1);\n" });
    save({ "price.ts": "broken\n" });
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "Merge", "work"]);
    runs = [{ sha: sha(), conclusion: "failure" }];
    git(["checkout", "-q", "-B", "undo", first]);
    git(["read-tree", "-u", "--reset", old]); // every file as it was before the merge
    git(["commit", "-qm", "Undo"]);
    expect(await judged()).toMatchObject(waits);

    // What GitHub would have made of it: the test gone, and what broke main still in.
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "Merge", "undo"]);
    expect(git(["ls-files"])).toContain("price.ts\n");
    expect(git(["ls-files"])).not.toContain("price.test.ts");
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
    runs = [sha("main"), inner].map((one) => ({ sha: one, conclusion: "failure" }));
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
    ["never ran", [{ event: "workflow_run" }]],
    ["were cancelled", [{ conclusion: "cancelled" }]],
    ["ran out of time", [{ conclusion: "timed_out" }]],
    ["failed only for a job cut short", [{ conclusion: "failure", cut: "timed_out" }]],
    ["failed only in a job GitHub doesn't require", [{ conclusion: "failure", job: "nightly" }]],
    ["failed only on a pull request", [{ conclusion: "failure", event: "pull_request" }]],
    ["failed only on another branch", [{ conclusion: "failure", branch: "other" }]],
  ])("when the merge's checks %s", async (_, came) => {
    runs = came.map((one) => ({ sha: merge, conclusion: "success", ...one }));
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it.each(["failure", "cancelled"])("when the commit before the merge came to: %s", async (was) => {
    runs.push({ sha: sha("main~1"), conclusion: was });
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("when the very same files had passed on the merge's own pull request", async () => {
    runs.push({ sha: sha("main^2"), conclusion: "success", event: "pull_request" });
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it.each<[string, string, string?]>([
    ["passed", "success"],
    ["was cancelled", "cancelled"],
    ["never ran", "failure", "workflow_run"],
  ])("when a check after the merge %s, and only then failed again", async (_, came, event) => {
    onMain("docs/a.md", came, event);
    onMain("b.ts", "failure"); // what broke the base branch now, for all anyone knows
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("once more has gone in since than anyone looks through", async () => {
    for (let i = 0; i < 10; i++) onMain(`docs/${i}.md`, "failure");
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(passes);
    onMain("docs/last.md", "failure");
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
  });

  it("when what it undoes merged two pull requests at once", async () => {
    for (const name of ["one", "two"]) {
      git(["checkout", "-q", "-b", name, "main"]);
      save({ [`${name}.test.ts`]: "x\n" });
    }
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "Merge", "one", "two"]);
    runs = [{ sha: sha(), conclusion: "failure" }];
    git(["checkout", "-q", "-B", "undo"]);
    revert(sha());
    expect(await judged()).toMatchObject(waits);
  });

  it("when the base branch passes again, or nobody knows yet that it still fails", async () => {
    git(["checkout", "-q", "main"]);
    save({ "docs/a.md": "a\n" });
    git(["checkout", "-q", "-B", "undo"]);
    revert();
    expect(await judged()).toMatchObject(waits);
    runs.push({ sha: sha("main"), conclusion: "cancelled" });
    expect(await judged()).toMatchObject(waits);
  });
});
