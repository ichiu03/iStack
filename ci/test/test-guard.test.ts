import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import {
  APPROVAL_LABEL,
  type Approval,
  approvalComment,
  approvedSha,
  judge,
  protectedChanges,
  removeLabel,
  touchedChanges,
} from "../test-guard.ts";

/** `git diff --name-status -z` output: each entry's fields end in a NUL. */
const z = (...entries: string[][]) => entries.map((fields) => `${fields.join("\0")}\0`).join("");
const changedPaths = (prDiff: string) => protectedChanges(prDiff).map((change) => change.paths[0]);
const BOT = { login: "github-actions[bot]" };
const SHA = "a".repeat(40);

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
        ["A", ".gitignore.bak"],
        ["A", "docs/.node-version"],
        ["A", ".claude/settings.jsonx"],
        ["A", "docs/biome.json.md"],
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
    ".jscpd.json",
    "tsconfig.build.json",
    "ci/test-guard.ts",
    "ci/proof-comment.ts",
    "engine/src/cli-run.ts",
    "engine/src/gh.ts",
    "REVIEW.md",
    ".claude/hooks/fast-tests.sh",
    "package.json",
  ])("protects %s", (path) => {
    expect(changedPaths(z(["M", path]))).toEqual([path]);
  });

  // These could fake or switch off a check, so even adding one needs approval.
  it.each([
    ".github/workflows/ci-2.yml",
    ".github/actions/setup/action.yml",
    ".gitignore",
    "app/.gitignore",
    "biome.json",
    "app/biome.jsonc",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".node-version",
  ])("protects %s even when added", (path) => {
    expect(changedPaths(z(["A", path]))).toEqual([path]);
  });

  it("lists every protected change in a mixed diff and skips the rest", () => {
    const prDiff = z(
      ["A", "engine/test/new.test.ts"],
      ["M", "app/test/launch-mode.test.ts"],
      ["R100", "engine/test/a.test.ts", "engine/test/b.test.ts"],
      ["C075", "engine/src/api.ts", "engine/src/api-copy.ts"],
      ["D", "e2e/app.spec.ts"],
    );
    expect(changedPaths(prDiff)).toEqual([
      "app/test/launch-mode.test.ts",
      "engine/test/a.test.ts",
      "e2e/app.spec.ts",
    ]);
  });
});

describe("touchedChanges", () => {
  const changes = protectedChanges(
    z(
      ["M", "engine/test/sum.test.ts"],
      ["R090", "e2e/old.spec.ts", "e2e/new.spec.ts"],
      ["M", "package.json"],
    ),
  );

  it.each([
    ["nothing since", "", []],
    ["one of them", z(["M", "package.json"]), ["package.json"]],
    ["a renamed test at its new path", z(["M", "e2e/new.spec.ts"]), ["e2e/old.spec.ts"]],
    // Merging the base branch in brings its own edits; the PR's protected changes are untouched.
    ["only other files", z(["M", "engine/src/sum.ts"], ["M", "app/test/x.test.ts"]), []],
  ])("%s", (_kind, sinceApproval, expected) => {
    expect(touchedChanges(changes, sinceApproval)).toEqual(expected);
  });
});

describe("approvedSha", () => {
  const older = "b".repeat(40);

  it("takes the latest approval the guard's bot recorded", () => {
    const comments = [
      { user: BOT, body: approvalComment(older) },
      { user: BOT, body: "The proof table: ..." },
      { user: BOT, body: approvalComment(SHA) },
    ];
    expect(approvedSha(comments)).toBe(SHA);
  });

  it("ignores approvals posted by anyone but the bot, as the user's own login would be", () => {
    const comments = [
      { user: BOT, body: approvalComment(older) },
      { user: { login: "ichiu03" }, body: approvalComment(SHA) },
      { user: null, body: approvalComment(SHA) },
    ];
    expect(approvedSha(comments)).toBe(older);
  });

  it("is null when none was recorded", () => {
    expect(approvedSha([{ user: BOT, body: "<!-- test-guard approved not-a-sha -->" }])).toBe(null);
  });
});

describe("judge", () => {
  const changed = ["engine/test/sum.test.ts"];
  const cases: [string, Approval, boolean, boolean, string][] = [
    ["not labelled", { kind: "unlabeled" }, false, false, `add the ${APPROVAL_LABEL} label`],
    ["labelled, no approval recorded", { kind: "unrecorded" }, false, true, "no approval"],
    ["approved commit rewritten away", { kind: "rewritten", sha: SHA }, false, true, "history"],
    [
      "protected files changed since approval",
      { kind: "changed", sha: SHA, since: changed },
      false,
      true,
      `changed these since ${SHA}`,
    ],
    ["approved, nothing changed since", { kind: "current", sha: SHA }, true, false, `at ${SHA}`],
  ];

  it.each(cases)("%s", (_kind, approval, pass, removeLabel, says) => {
    const verdict = judge(changed, approval);
    expect(verdict).toMatchObject({ pass, removeLabel });
    expect(verdict.message).toContain(says);
    expect(verdict.message).toContain('  "engine/test/sum.test.ts"');
    if (removeLabel) expect(verdict.message).toContain("The label was removed");
  });

  it("passes a PR that changes nothing protected, whatever the label", () => {
    expect(judge([], { kind: "unrecorded" })).toMatchObject({ pass: true, removeLabel: false });
  });
});

describe("removeLabel", () => {
  it("treats a label that's already gone as removed", async () => {
    const gone = async () => {
      throw new Error("Command failed: gh api\ngh: Label does not exist (HTTP 404)");
    };
    await expect(removeLabel(gone, "repos/o/r/issues/7")).resolves.toBeUndefined();
  });

  it("fails on any other error, so the verdict never claims a removal that didn't happen", async () => {
    const forbidden = async () => {
      throw new Error("Command failed: gh api\ngh: Resource not accessible (HTTP 403)");
    };
    await expect(removeLabel(forbidden, "repos/o/r/issues/7")).rejects.toThrow("HTTP 403");
  });
});

/** A fake `gh` for PR 7: labels and comments in a JSON state file, each call logged. */
const fakeGh = (state: string, log: string) => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
const save = () => fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(state));
const path = args.find((arg) => arg.startsWith("repos/"));
const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
if (method === "POST") {
  const body = args[args.indexOf("-f") + 1].slice("body=".length);
  state.comments.push({ user: { login: "github-actions[bot]" }, body });
  save();
  console.log("{}");
} else if (method === "DELETE") {
  const name = path.split("/").pop();
  if (!state.labels.includes(name)) {
    console.error("gh: Label does not exist (HTTP 404)");
    process.exit(1);
  }
  state.labels = state.labels.filter((label) => label !== name);
  save();
} else if (path.endsWith("/labels")) {
  console.log(JSON.stringify([state.labels.map((name) => ({ name }))]));
} else {
  console.log(JSON.stringify([state.comments]));
}
`;

interface GhState {
  labels: string[];
  comments: { user: { login: string } | null; body: string }[];
}

// The guard as the workflow runs it: the real script on a real git repo with a base and a PR branch,
// and a fake `gh` holding the PR's live labels and comments.
describe("the guard on a real repo", () => {
  // A test whose name would inject a workflow command if printed raw.
  const EVIL = "e2e/x\n::warning::injected.spec.ts";
  // Long enough that git still sees a renamed copy with one line changed as a rename.
  const LONG = Array.from({ length: 12 }, (_, i) => `expect(${i}).toBe(${i});\n`).join("");
  const script = resolve(import.meta.dirname, "..", "test-guard.ts");
  let repo = "";
  let stateFile = "";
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
  const commit = async (name: string, files: Record<string, string | null>) => {
    git("checkout", "-q", ...(git("branch", "--list", name) ? [name] : ["-b", name, "main"]));
    for (const [path, text] of Object.entries(files)) {
      if (text === null) git("rm", "-q", path);
      else await write(path, text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", name);
    return git("rev-parse", "HEAD");
  };
  const setGh = (state: GhState) => writeFile(stateFile, JSON.stringify(state));
  const gh = async () => JSON.parse(await readFile(stateFile, "utf8")) as GhState;
  const ghCalls = async () => (await readFile(join(repo, ".bin", "calls"), "utf8")).trim();
  /** The PR labelled, with the bot's approval of `sha` recorded. */
  const approved = (sha: string) =>
    setGh({ labels: [APPROVAL_LABEL], comments: [{ user: BOT, body: approvalComment(sha) }] });
  /** Runs the guard on `head`; `labeled` is the label a `labeled` event added. */
  const guard = async (head: string, labeled = "") => {
    const run = promisify(execFile)(process.execPath, [script, "main", head], {
      cwd: repo,
      env: { ...env(), LABELED: labeled },
    });
    return run.then(
      ({ stdout }) => ({ code: 0, output: stdout }),
      (error: { code: number; stderr: string }) => ({ code: error.code, output: error.stderr }),
    );
  };

  /** Runs the guard on `head`, expecting it to fail and remove the label; returns its output. */
  const expectReset = async (head: string) => {
    const result = await guard(head);
    expect(result.code).toBe(1);
    expect((await gh()).labels).toEqual([]);
    return result.output;
  };

  beforeAll(async () => {
    repo = await tempDir();
    stateFile = join(repo, ".bin", "state.json");
    await write(".bin/gh", fakeGh(stateFile, join(repo, ".bin", "calls")));
    await chmod(join(repo, ".bin", "gh"), 0o755);
    git("init", "-q", "-b", "main");
    await write(".git/info/exclude", ".bin/\n");
    await write("engine/test/sum.test.ts", "expect(sum(1, 2)).toBe(3);\n");
    await write("engine/test/long.test.ts", LONG);
    await write("e2e/über.spec.ts", "test('opens', () => {});\n");
    await write(EVIL, "test('runs', () => {});\n");
    await write("engine/src/sum.ts", "export const sum = (a, b) => a + b;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });

  it("blocks a PR that weakens an existing test, listing it and naming the label", async () => {
    await setGh({ labels: [], comments: [] });
    const head = await commit("weaken", {
      "engine/test/sum.test.ts": "expect(sum(1, 2)).toBeDefined();\n",
      "e2e/über.spec.ts": "test.skip('opens', () => {});\n",
      [EVIL]: "test.skip('runs', () => {});\n",
    });
    const result = await guard(head);
    expect(result.code).toBe(1);
    expect(result.output).toContain("engine/test/sum.test.ts");
    expect(result.output).toContain("e2e/über.spec.ts");
    expect(result.output).toContain(`add the ${APPROVAL_LABEL} label`);
    // Each name is printed JSON-quoted, so none can start a line as a workflow command.
    expect(result.output).toContain(JSON.stringify(EVIL));
    expect(result.output.split("\n").filter((line) => line.startsWith("::"))).toEqual([]);
  });

  it("records the approved commit when the user adds the label, and passes", async () => {
    const head = git("rev-parse", "weaken");
    await setGh({ labels: [APPROVAL_LABEL], comments: [] });
    const result = await guard(head, APPROVAL_LABEL);
    expect(result.code).toBe(0);
    expect(result.output).toContain(`Recorded the user's approval of ${head}`);
    expect(approvedSha((await gh()).comments)).toBe(head);
  });

  it("keeps the approval when a later push leaves the protected files alone", async () => {
    await approved(git("rev-parse", "weaken"));
    const head = await commit("weaken", { "engine/src/sum.ts": "export const sum = 1;\n" });
    expect((await guard(head)).code).toBe(0);
    expect((await gh()).labels).toEqual([APPROVAL_LABEL]);
  });

  // Two pushes within seconds: the second push's run may finish first, and its own push changed
  // nothing protected. Approval is tied to a commit, so both runs see the test edit since then.
  it("resets on two quick pushes, whichever run finishes first", async () => {
    const approvedAt = git("rev-parse", "weaken");
    await approved(approvedAt);
    const weakened = await commit("weaken", { "engine/test/sum.test.ts": "expect(1).toBe(1);\n" });
    const after = await commit("weaken", { "engine/src/sum.ts": "export const sum = 2;\n" });
    expect(await expectReset(after)).toContain(`changed these since ${approvedAt}`);
    expect((await guard(weakened)).code).toBe(1);
  });

  it("resets on a reopen after a push to the closed PR", async () => {
    // A reopen event carries no push range; the guard never needs one.
    const approvedAt = await commit("reopen", { "engine/test/sum.test.ts": "// edited\n" });
    await approved(approvedAt);
    await expectReset(await commit("reopen", { "engine/test/sum.test.ts": "// gutted\n" }));
  });

  it("removes a label with no approval recorded by the bot", async () => {
    await setGh({ labels: [APPROVAL_LABEL], comments: [] });
    expect(await expectReset(git("rev-parse", "weaken"))).toContain("no approval");
  });

  it("ignores an approval comment posted by the user's own login", async () => {
    const head = git("rev-parse", "weaken");
    const forged = { user: { login: "ichiu03" }, body: approvalComment(head) };
    await setGh({ labels: [APPROVAL_LABEL], comments: [forged] });
    await expectReset(head);
  });

  it("resets when the approved commit was force-pushed away", async () => {
    const edit = { "engine/test/sum.test.ts": "// gone\n" };
    await approved(await commit("old-history", edit));
    expect(await expectReset(await commit("new-history", edit))).toContain("history");
  });

  // An older labelled run (for the head the user saw) can finish after a newer push's run.
  it("judges each head by its own approval, whichever order runs finish in", async () => {
    await setGh({ labels: [APPROVAL_LABEL], comments: [] });
    const seen = await commit("late-label", { "engine/test/sum.test.ts": "// reviewed\n" });
    const pushed = await commit("late-label", { "engine/test/sum.test.ts": "// sneaked\n" });
    expect((await guard(pushed)).code).toBe(1); // the push's run, before the approval was recorded
    await setGh({ labels: [APPROVAL_LABEL], comments: [] }); // the user adds the label again
    expect((await guard(seen, APPROVAL_LABEL)).code).toBe(0); // the labelled run, finishing late
    expect((await guard(pushed)).code).toBe(1); // the push since that approval still resets it
  });

  it("resets when a renamed test is edited at its new path", async () => {
    const approvedAt = await commit("rename", {
      "engine/test/long.test.ts": null,
      "engine/test/moved.test.ts": LONG,
    });
    await approved(approvedAt);
    const head = await commit("rename", {
      "engine/test/moved.test.ts": LONG.replace("toBe(0)", "toBeDefined()"),
    });
    expect(await expectReset(head)).toContain('"engine/test/long.test.ts"');
  });

  it("only reads, never changes, the PR when nothing protected changed", async () => {
    await setGh({ labels: [], comments: [] });
    const head = await commit("add-only", {
      "engine/test/sum-more.test.ts": "expect(sum(2, 2)).toBe(4);\n",
      "engine/src/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
    });
    const calls = await ghCalls();
    const result = await guard(head);
    expect(result).toEqual({ code: 0, output: "No existing tests or checks changed.\n" });
    expect(await ghCalls()).toBe(calls);
  });

  it("ignores test edits made on the base branch after the PR branched off it", async () => {
    await setGh({ labels: [], comments: [] });
    const head = await commit("behind", { "engine/src/sum.ts": "export const sum = 0;\n" });
    git("checkout", "-q", "main");
    await write("engine/test/sum.test.ts", "expect(sum(2, 3)).toBe(5);\n");
    git("commit", "-q", "-am", "main edits a test");
    const result = await guard(head);
    expect(result).toEqual({ code: 0, output: "No existing tests or checks changed.\n" });
  });
});
