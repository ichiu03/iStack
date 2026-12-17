import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { BOT, type GitHub } from "../proof-comment.ts";
import {
  APPROVAL_LABEL,
  type Approval,
  approvalComment,
  CONTEXT,
  type Comment,
  headToApprove,
  judge,
  type LabelEvent,
  latestApproval,
  protectedChanges,
  removeLabel,
  runGuard,
  TRIGGER_WORKFLOW,
  touchedChanges,
} from "../test-guard.ts";

/** `git diff --name-status -z` output: each entry's fields end in a NUL. */
const z = (...entries: string[][]) => entries.map((fields) => `${fields.join("\0")}\0`).join("");
const changedPaths = (prDiff: string) => protectedChanges(prDiff).map((change) => change.paths[0]);
const bot = { login: BOT };
const SHA = "a".repeat(40);
const OLDER = "b".repeat(40);
/** A time `s` seconds into the test's day, as the API writes it. */
const at = (s: number) =>
  new Date(Date.UTC(2026, 11, 17, 0, 0, s)).toISOString().replace(".000", "");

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
        ["M", "docs/ci/notes.md"],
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
    "ci/run-test-guard.ts",
    "ci/proof-comment.ts",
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

describe("latestApproval", () => {
  it("takes the latest approval the guard's bot recorded", () => {
    const comments = [
      { user: bot, body: approvalComment(OLDER), created_at: at(1) },
      { user: bot, body: "The proof table: ...", created_at: at(2) },
      { user: bot, body: approvalComment(SHA), created_at: at(3) },
    ];
    expect(latestApproval(comments)).toEqual({ sha: SHA, at: at(3) });
  });

  it("ignores approvals posted by anyone but the bot, as the user's own login would be", () => {
    const comments = [
      { user: bot, body: approvalComment(OLDER), created_at: at(1) },
      { user: { login: "ichiu03" }, body: approvalComment(SHA), created_at: at(2) },
      { user: null, body: approvalComment(SHA), created_at: at(3) },
    ];
    expect(latestApproval(comments)).toEqual({ sha: OLDER, at: at(1) });
  });

  it("is null when none was recorded", () => {
    const comments = [{ user: bot, body: "<!-- test-guard approved nope -->", created_at: at(1) }];
    expect(latestApproval(comments)).toBe(null);
  });
});

describe("headToApprove", () => {
  const labelled = (s: number): LabelEvent => ({
    event: "labeled",
    label: { name: APPROVAL_LABEL },
    created_at: at(s),
  });
  const runs = [
    { head_sha: OLDER, created_at: at(10) },
    { head_sha: SHA, created_at: at(20) },
    { head_sha: "c".repeat(40), created_at: at(30) },
  ];

  it.each([
    ["the head of the latest run before the label went on", [labelled(25)], null, SHA],
    ["the latest of several label events", [labelled(15), labelled(25)], null, SHA],
    // A push in the same second as the label counts as after it: the older head is approved.
    ["a run in the label's own second as after it", [labelled(20)], null, OLDER],
    ["nothing when that label is already recorded", [labelled(25)], { at: at(26) }, null],
    ["a newer label after an older record", [labelled(25)], { at: at(12) }, SHA],
    ["nothing without a run before the label", [labelled(5)], null, null],
    [
      "nothing for other labels or events",
      [
        { event: "labeled", label: { name: "bug" }, created_at: at(25) },
        { ...labelled(25), event: "unlabeled" },
      ],
      null,
      null,
    ],
  ])("%s", (_kind, events, recorded, expected) => {
    expect(headToApprove(events as LabelEvent[], recorded, runs)).toBe(expected);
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
  const failing = (status: number) =>
    ({
      send: async (method: string, path: string) => {
        throw new Error(`${method} ${path}: HTTP ${status}`);
      },
    }) as unknown as GitHub;

  it("treats a label that's already gone as removed", async () => {
    await expect(removeLabel(failing(404), "/repos/o/r/issues/7")).resolves.toBeUndefined();
  });

  it("fails on any other error, so the verdict never claims a removal that didn't happen", async () => {
    await expect(removeLabel(failing(403), "/repos/o/r/issues/7")).rejects.toThrow("HTTP 403");
  });
});

// The guard as the workflow runs it, on real git repos: `origin` serves the PR's head at
// `refs/pull/7/head`, `work` is where the PR is pushed from, and `runner` is the guard's checkout
// of the default branch. GitHub is an in-memory fake holding the PR's live state.
describe("the guard on a real repo", () => {
  const REPO = "owner/repo";
  const SITE = { server: "https://github.com", repo: REPO };
  // A test whose name would inject a workflow command if printed raw.
  const EVIL = "e2e/x\n::warning::injected.spec.ts";
  // Long enough that git still sees a renamed copy with one line changed as a rename.
  const LONG = Array.from({ length: 12 }, (_, i) => `expect(${i}).toBe(${i});\n`).join("");
  let root = "";
  let clock = 0;
  let branch = "";
  let world: {
    head: string;
    base: string;
    open: boolean;
    labels: string[];
    comments: Comment[];
    events: LabelEvent[];
    runs: { id: number; head_sha: string; created_at: string; path: string; fork?: boolean }[];
    statuses: { sha: string; state: string; context: string; description: string }[];
    reads: string[];
  };

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const gitIn = (dir: string) => (args: string[]) =>
    execFileSync("git", args, { cwd: join(root, dir), env, encoding: "utf8", stdio: "pipe" });
  const work = (...args: string[]) => gitIn("work")(args).trim();
  const tick = () => at(++clock);

  /** The fake API: every path the guard reads or writes, over `world`. */
  type Body = Record<string, string>;
  /** What the fake API answers, by method and path (the repo prefix and query dropped). */
  const reads: [RegExp, (match: RegExpExecArray) => unknown][] = [
    [/^\/actions\/runs\/(\d+)$/, (m) => trigger(Number(m[1]))],
    [/^\/commits\/[0-9a-f]+\/pulls$/, () => [pull()]],
    [/^\/issues\/7\/labels$/, () => world.labels.map((name) => ({ name }))],
    [/^\/issues\/7\/comments$/, () => world.comments],
    [/^\/issues\/7\/events$/, () => world.events],
    [
      /^\/actions\/workflows\/test-guard-trigger\.yml\/runs$/,
      () => ({ workflow_runs: world.runs.map((one) => trigger(one.id)) }),
    ],
  ];
  const writes: [RegExp, (match: RegExpExecArray, body: Body) => void][] = [
    [
      /^POST \/statuses\/([0-9a-f]{40})$/,
      (m, body) =>
        world.statuses.push({
          sha: m[1],
          state: body.state,
          context: body.context,
          description: body.description,
        }),
    ],
    [
      /^POST \/issues\/7\/comments$/,
      (_m, body) => world.comments.push({ user: bot, body: body.body, created_at: tick() }),
    ],
    [
      new RegExp(`^DELETE /issues/7/labels/${APPROVAL_LABEL}$`),
      (m) => {
        if (!world.labels.includes(APPROVAL_LABEL)) throw new Error(`${m[0]}: HTTP 404`);
        world.labels = [];
        world.events.push({
          event: "unlabeled",
          label: { name: APPROVAL_LABEL },
          created_at: tick(),
        });
      },
    ],
  ];
  const answer = <T>(table: [RegExp, T][], key: string) => {
    for (const [pattern, handler] of table) {
      const match = pattern.exec(key);
      if (match) return [match, handler] as const;
    }
    throw new Error(`unexpected ${key}`);
  };
  const route = (path: string) => path.replace(/^\/repos\/owner\/repo/, "").replace(/\?.*$/, "");
  const github: GitHub = {
    get: async <T>(path: string) => {
      world.reads.push(path);
      if (/[?&]page=([2-9]|\d\d)$/.test(path)) return [] as T; // one page of everything
      const [match, handler] = answer(reads, route(path));
      return handler(match) as T;
    },
    send: async (method, path, body) => {
      const [match, handler] = answer(writes, `${method} ${route(path)}`);
      handler(match, body as Body);
    },
    download: async () => Buffer.from(""),
  };
  const pull = () => ({
    number: 7,
    state: world.open ? "open" : "closed",
    head: { sha: world.head, ref: branch, repo: { full_name: REPO } },
    base: { ref: world.base },
  });
  const trigger = (id: number) => {
    const one = world.runs.find((r) => r.id === id);
    if (!one) throw new Error(`GET run ${id}: HTTP 404`);
    return {
      ...one,
      event: "pull_request",
      head_repository: { full_name: one.fork ? "someone/fork" : REPO },
      pull_requests: [{ number: 7 }],
    };
  };
  /** A PR event: the trigger workflow runs on the head as it is now. */
  const event = (extra: Partial<(typeof world.runs)[number]> = {}) => {
    world.runs.push({
      id: world.runs.length + 1,
      head_sha: world.head,
      created_at: tick(),
      path: TRIGGER_WORKFLOW,
      ...extra,
    });
    return world.runs.length;
  };
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, "work", path)), { recursive: true });
    await writeFile(join(root, "work", path), text);
  };
  /** Commits these files on the PR branch and pushes it (no event, as for a closed PR). */
  const commit = async (files: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) work("rm", "-q", path);
      else await write(path, text);
    }
    work("add", "-A");
    work("commit", "-q", "-m", `change ${world.runs.length}.${clock}`);
    work("push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`, "HEAD:refs/pull/7/head");
    world.head = work("rev-parse", "HEAD");
    return world.head;
  };
  /** A push to the open PR, and the trigger run it starts; returns that run's id. */
  const push = async (files: Record<string, string | null>) => {
    await commit(files);
    return event();
  };
  /** The user adds the label, which starts a trigger run of its own. */
  const label = () => {
    world.labels.push(APPROVAL_LABEL);
    world.events.push({ event: "labeled", label: { name: APPROVAL_LABEL }, created_at: tick() });
    return event();
  };
  /** The guard run for trigger run `id` (the latest by default), from a fresh checkout of main. */
  const guard = async (id = world.runs.length) => {
    // Only the base branch: the guard must fetch the PR's commits itself.
    gitIn("runner")(["fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    try {
      return await runGuard(github, SITE, id, gitIn("runner"), "https://github.com/run/1");
    } catch (error) {
      return `threw: ${(error as Error).message}`;
    }
  };
  const verdict = (sha = world.head) =>
    world.statuses.filter((s) => s.sha === sha && s.context === CONTEXT).at(-1)?.state;
  const approvals = () => world.comments.flatMap((c) => latestApproval([c])?.sha ?? []);
  /** Runs the guard on the latest run, expecting a fail that removes the label. */
  const expectReset = async () => {
    const log = await guard();
    expect(verdict()).toBe("failure");
    expect(world.labels).toEqual([]);
    return log;
  };
  /** A PR whose test change the user approved through the label. */
  const approvedPr = async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    label();
    expect(await guard()).toContain("pass");
    return world.head;
  };

  beforeAll(async () => {
    root = await tempDir();
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin")], { env });
    execFileSync("git", ["clone", "-q", join(root, "origin"), join(root, "work")], { env });
    work("checkout", "-q", "-b", "main");
    await write("engine/test/sum.test.ts", "expect(sum(1, 2)).toBe(3);\n");
    await write("engine/test/long.test.ts", LONG);
    await write("e2e/über.spec.ts", "test('opens', () => {});\n");
    await write(EVIL, "test('runs', () => {});\n");
    await write("engine/src/sum.ts", "export const sum = (a, b) => a + b;\n");
    work("add", "-A");
    work("commit", "-q", "-m", "base");
    work("push", "-q", "origin", "main");
    execFileSync("git", ["clone", "-q", join(root, "origin"), join(root, "runner")], { env });
  });

  // Each test is its own PR 7, on a fresh branch off main.
  beforeEach((context) => {
    branch = `pr-${context.task.id}`;
    work("checkout", "-q", "-B", branch, "origin/main");
    const head = work("rev-parse", "HEAD");
    world = {
      head,
      base: "main",
      open: true,
      labels: [],
      comments: [],
      events: [],
      runs: [],
      statuses: [],
      reads: [],
    };
  });

  it("blocks a PR that weakens an existing test, naming the files and the label", async () => {
    await push({
      "engine/test/sum.test.ts": "expect(sum(1, 2)).toBeDefined();\n",
      "e2e/über.spec.ts": "test.skip('opens', () => {});\n",
      [EVIL]: "test.skip('runs', () => {});\n",
    });
    const log = await guard();
    expect(world.statuses.map((s) => s.state)).toEqual(["pending", "failure"]);
    expect(world.statuses.at(-1)?.description).toContain(`add the ${APPROVAL_LABEL} label`);
    expect(log).toContain('"engine/test/sum.test.ts"');
    expect(log).toContain('"e2e/über.spec.ts"');
    // Each name is printed JSON-quoted, so none can start a line as a workflow command.
    expect(log).toContain(JSON.stringify(EVIL));
    expect(log.split("\n").filter((line) => line.startsWith("::"))).toEqual([]);
  });

  it("records the head the user saw when they added the label, and passes", async () => {
    const head = await push({ "engine/test/sum.test.ts": "// edited\n" });
    expect(await guard()).toContain("fail");
    label();
    expect(await guard()).toContain(`Approved by the user at ${world.head}`);
    expect(verdict()).toBe("success");
    expect(approvals()).toEqual([world.runs[head - 1].head_sha]);
  });

  it("keeps the approval when a later push leaves the protected files alone", async () => {
    await approvedPr();
    await push({ "engine/src/sum.ts": "export const sum = 1;\n" });
    await guard();
    expect(verdict()).toBe("success");
    expect(world.labels).toEqual([APPROVAL_LABEL]);
  });

  // The trigger is the PR's own code, so it could claim anything; with the label already on, no
  // new label event means no new approval, whatever the run says.
  it("resets when a later push changes a protected file, and records nothing new", async () => {
    const approvedAt = await approvedPr();
    await push({ "engine/test/sum.test.ts": "// gutted\n" });
    expect(await expectReset()).toContain(`changed these since ${approvedAt}`);
    expect(approvals()).toEqual([approvedAt]);
  });

  // Two pushes within seconds, the second touching only source: whichever run goes first, the
  // older head is no longer the PR's, and the newest is judged on everything since approval.
  it.each([
    ["the second push's run first", [1, 0]],
    ["the first push's run first", [0, 1]],
  ])("resets on two quick pushes, %s", async (_order, order) => {
    await approvedPr();
    const runs = [
      await push({ "engine/test/sum.test.ts": "expect(1).toBe(1);\n" }),
      await push({ "engine/src/sum.ts": "export const sum = 2;\n" }),
    ];
    const logs = [];
    for (const i of order) logs[i] = await guard(runs[i]);
    expect(logs[0]).toContain("Skipped: no open PR");
    expect(verdict()).toBe("failure");
    expect(world.labels).toEqual([]);
  });

  it("resets on a reopen after a push to the closed PR", async () => {
    await approvedPr();
    world.open = false;
    await commit({ "engine/test/sum.test.ts": "// gutted\n" }); // no event while closed
    world.open = true;
    event(); // reopened
    await expectReset();
  });

  it("resets a label with no earlier run to say which head the user saw", async () => {
    await commit({ "engine/test/sum.test.ts": "// edited\n" }); // pushed before the trigger existed
    label();
    expect(await expectReset()).toContain("no approval");
  });

  it("ignores an approval comment posted by the user's own login", async () => {
    await approvedPr();
    const forged = await commit({ "engine/test/sum.test.ts": "// sneaked\n" });
    world.comments.push({
      user: { login: "ichiu03" },
      body: approvalComment(forged),
      created_at: tick(),
    });
    event();
    await expectReset();
  });

  it("resets when the approved commit was force-pushed away", async () => {
    await approvedPr();
    work("reset", "-q", "--hard", "origin/main");
    await push({ "engine/test/sum.test.ts": "// edited\n" }); // same content, new history
    expect(await expectReset()).toContain("history");
  });

  // The user adds the label, and a push lands at once; its run may be judged first.
  it("approves only the head the user saw when a push lands right after the label", async () => {
    const seen = await push({ "engine/test/sum.test.ts": "// reviewed\n" });
    const labelled = label();
    await push({ "engine/test/sum.test.ts": "// sneaked\n" });
    await expectReset();
    expect(approvals()).toEqual([world.runs[seen - 1].head_sha]);
    expect(await guard(labelled)).toContain("Skipped: no open PR");
  });

  it("approves again when the user re-adds the label after a reset", async () => {
    await approvedPr();
    await push({ "engine/test/sum.test.ts": "// gutted\n" });
    await expectReset();
    label();
    await guard();
    expect(verdict()).toBe("success");
    expect(approvals().at(-1)).toBe(world.head);
  });

  it("resets when a renamed test is edited at its new path", async () => {
    await push({ "engine/test/long.test.ts": null, "engine/test/moved.test.ts": LONG });
    label();
    await guard();
    await push({ "engine/test/moved.test.ts": LONG.replace("toBe(0)", "toBeDefined()") });
    expect(await expectReset()).toContain('"engine/test/long.test.ts"');
  });

  it("passes a PR that changes nothing protected without reading its labels", async () => {
    await push({
      "engine/test/sum-more.test.ts": "expect(sum(2, 2)).toBe(4);\n",
      "engine/src/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
    });
    expect(await guard()).toContain("No existing tests or checks changed.");
    expect(verdict()).toBe("success");
    expect(world.reads.filter((path) => path.includes("/issues/"))).toEqual([]);
  });

  it("ignores test edits made on the base branch after the PR branched off it", async () => {
    await push({ "engine/src/sum.ts": "export const sum = 0;\n" });
    work("checkout", "-q", "-B", "main", "origin/main");
    await write("engine/test/sum.test.ts", "expect(sum(2, 3)).toBe(5);\n");
    work("commit", "-q", "-am", "main edits a test");
    work("push", "-q", "origin", "main");
    work("checkout", "-q", branch);
    await guard();
    expect(verdict()).toBe("success");
  });

  it.each([
    [
      "a run of another workflow, such as a PR's own one named like the trigger",
      { path: ".github/workflows/fake.yml" },
      "not .github/workflows/test-guard-trigger.yml",
    ],
    ["a run on a fork's branch", { fork: true }, "fork"],
  ])("skips %s, reporting nothing", async (_kind, extra, says) => {
    await commit({ "engine/test/sum.test.ts": "// edited\n" });
    expect(await guard(event(extra))).toContain(says);
    expect(world.statuses).toEqual([]);
  });

  it("reports an error status when the guard itself fails", async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    world.base = "no-such-branch";
    expect(await guard()).toContain("threw");
    expect(verdict()).toBe("error");
  });
});
