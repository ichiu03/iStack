import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
    ["added", z(["A", "engine/test/new.test.ts"], ["A", "e2e/new.spec.ts"]), []],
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
        ["M", "scripts/test-x.sh.bak"],
        ["M", "app/package.json"],
        ["M", "docs/tsconfig-notes.md"],
        ["M", "docs/ci/notes.md"],
        ["A", ".gitignore.bak"],
        ["A", "docs/.node-version"],
        ["A", "docs/.claude.md"],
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
  const labelled = (s: number, type = "User"): LabelEvent => ({
    event: "labeled",
    label: { name: APPROVAL_LABEL },
    actor: { type },
    created_at: at(s),
  });
  const runs = [
    { head_sha: OLDER, created_at: at(10) },
    { head_sha: SHA, created_at: at(20) },
    { head_sha: "c".repeat(40), created_at: at(30) },
  ];

  it.each([
    ["the head of the latest run before the label went on", [labelled(25)], SHA],
    ["the latest of several label events", [labelled(15), labelled(25)], SHA],
    // A push in the same second as the label counts as after it: the older head is approved.
    ["a run in the label's own second as after it", [labelled(20)], OLDER],
    ["nothing without a run before the label", [labelled(5)], null],
    // A workflow's token can add labels too; only a person's label approves.
    ["nothing for a label a bot added", [labelled(25, "Bot")], null],
    ["nothing when a bot re-added it after a person", [labelled(15), labelled(25, "Bot")], null],
    [
      "nothing for other labels or events",
      [
        { ...labelled(25), label: { name: "bug" } },
        { ...labelled(25), event: "unlabeled" },
      ],
      null,
    ],
  ])("%s", (_kind, events, expected) => {
    expect(headToApprove(events, runs)).toBe(expected);
  });
});

describe("judge", () => {
  const changed = ["engine/test/sum.test.ts"];
  const cases: [string, Approval, boolean, boolean, string][] = [
    ["not labelled", { kind: "unlabeled" }, false, false, `add the ${APPROVAL_LABEL} label`],
    ["labelled, approved head unknown", { kind: "unrecorded" }, false, true, "can't tell"],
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

// The default branch's ci/ runs with a write token, so it must not reach code a PR could change
// without the guard noticing: every import stays inside ci/ (protected) or is a node: built-in.
it("keeps the CI scripts' imports inside ci/", async () => {
  const dir = join(import.meta.dirname, "..");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".ts"));
  const imports = await Promise.all(
    files.map(async (name) =>
      [...(await readFile(join(dir, name), "utf8")).matchAll(/from "([^"]+)"/g)].map((m) => m[1]),
    ),
  );
  expect(imports.flat().filter((spec) => !/^(node:|\.\/[\w-]+\.ts$)/.test(spec))).toEqual([]);
});

interface PrState {
  base: string;
  open: boolean;
  labels: string[];
  comments: Comment[];
  events: LabelEvent[];
}

// The guard as the workflow runs it, on real git repos: `origin` serves each PR's head at
// `refs/pull/<n>/head`, `work` is where PRs are pushed from, and `runner` is the guard's checkout
// of the default branch. GitHub is an in-memory fake holding the PRs' live state. Each test runs
// git 20-40 times (commits, pushes, fetches): 0.4-1.1 s alone, but up to 5.5 s, past Vitest's 5 s,
// with other agents' tests running (load average 75-105 on 8 cores). Hence 30 s.
describe("the guard on a real repo", { timeout: 30_000 }, () => {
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
    prs: Record<number, PrState>;
    runs: {
      id: number;
      head_sha: string;
      created_at: string;
      path: string;
      fork?: boolean;
      pr?: number;
    }[];
    statuses: { sha: string; state: string; context: string; description: string }[];
    reads: string[];
    failErrorStatus?: boolean;
  };

  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    // No background upkeep after each commit, push and fetch: one process fewer for each.
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "maintenance.auto",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "gc.auto",
    GIT_CONFIG_VALUE_1: "0",
  };
  const gitIn = (dir: string) => (args: string[]) =>
    execFileSync("git", args, { cwd: join(root, dir), env, encoding: "utf8", stdio: "pipe" });
  const work = (...args: string[]) => gitIn("work")(args).trim();
  const tick = () => at(++clock);
  const pr = (n = 7) => world.prs[n];

  type Body = Record<string, string>;
  /** What the fake API answers, by method and path (the repo prefix and query dropped). */
  const reads: [RegExp, (match: RegExpExecArray) => unknown][] = [
    [/^\/actions\/runs\/(\d+)$/, (m) => trigger(Number(m[1]))],
    // Every open PR is on the shared head here; the guard must judge each one.
    [/^\/commits\/[0-9a-f]+\/pulls$/, () => Object.keys(world.prs).reverse().map(Number).map(pull)],
    [/^\/issues\/(\d+)\/labels$/, (m) => pr(Number(m[1])).labels.map((name) => ({ name }))],
    [/^\/issues\/(\d+)\/comments$/, (m) => pr(Number(m[1])).comments],
    [/^\/issues\/(\d+)\/events$/, (m) => pr(Number(m[1])).events],
    [
      /^\/actions\/workflows\/test-guard-trigger\.yml\/runs$/,
      () => ({ workflow_runs: world.runs.map((one) => trigger(one.id)) }),
    ],
  ];
  const writes: [RegExp, (match: RegExpExecArray, body: Body) => void][] = [
    [
      /^POST \/statuses\/([0-9a-f]{40})$/,
      (m, body) => {
        if (world.failErrorStatus && body.state === "error")
          throw new Error("POST status: HTTP 500");
        world.statuses.push({
          sha: m[1],
          state: body.state,
          context: body.context,
          description: body.description,
        });
      },
    ],
    [
      /^POST \/issues\/(\d+)\/comments$/,
      (m, body) =>
        pr(Number(m[1])).comments.push({ user: bot, body: body.body, created_at: tick() }),
    ],
    [
      new RegExp(`^DELETE /issues/(\\d+)/labels/${APPROVAL_LABEL}$`),
      (m) => {
        const state = pr(Number(m[1]));
        if (!state.labels.includes(APPROVAL_LABEL)) throw new Error(`${m[0]}: HTTP 404`);
        state.labels = [];
        state.events.push({
          event: "unlabeled",
          label: { name: APPROVAL_LABEL },
          actor: { type: "Bot" },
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
  const pull = (number: number) => ({
    number,
    state: pr(number).open ? "open" : "closed",
    head: { sha: world.head, ref: branch, repo: { full_name: REPO } },
    base: { ref: pr(number).base },
  });
  const trigger = (id: number) => {
    const one = world.runs.find((r) => r.id === id);
    if (!one) throw new Error(`GET run ${id}: HTTP 404`);
    return {
      ...one,
      event: "pull_request",
      head_repository: { full_name: one.fork ? "someone/fork" : REPO },
      pull_requests: [{ number: one.pr ?? 7 }],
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
  /** Commits these files on the checked-out branch, returning the new commit. */
  const save = async (files: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) work("rm", "-q", path);
      else await write(path, text);
    }
    work("add", "-A");
    work("commit", "-q", "-m", `change ${world.runs.length}.${clock}`);
    return work("rev-parse", "HEAD");
  };
  /** Commits on the PR branch and pushes it, with no event (as for a closed PR). */
  const commit = async (files: Record<string, string | null>) => publish(await save(files));
  const publish = (head: string) => {
    world.head = head;
    const refs = Object.keys(world.prs).map((n) => `HEAD:refs/pull/${n}/head`);
    work("push", "-q", "-f", "origin", `HEAD:refs/heads/${branch}`, ...refs);
    return world.head;
  };
  /** A push to the open PR, and the trigger run it starts; returns that run's id. */
  const push = async (files: Record<string, string | null>) => {
    await commit(files);
    return event();
  };
  /** Someone adds the label (a person unless `type` says otherwise); a trigger run follows. */
  const label = (n = 7, type = "User") => {
    pr(n).labels.push(APPROVAL_LABEL);
    pr(n).events.push({
      event: "labeled",
      label: { name: APPROVAL_LABEL },
      actor: { type },
      created_at: tick(),
    });
    return event({ pr: n });
  };
  /** The guard run for trigger run `id` (the latest by default), from a fresh checkout of main. */
  const guard = async (id = world.runs.length) => {
    // Only base branches: the guard must fetch the PR's commits itself.
    gitIn("runner")([
      "fetch",
      "-q",
      "origin",
      "+refs/heads/main:refs/remotes/origin/main",
      "+refs/heads/base-*:refs/remotes/origin/base-*",
    ]);
    try {
      return await runGuard(github, SITE, id, gitIn("runner"), "https://github.com/run/1");
    } catch (error) {
      return `threw: ${(error as Error).message}`;
    }
  };
  const verdict = (sha = world.head) =>
    world.statuses.filter((s) => s.sha === sha && s.context === CONTEXT).at(-1)?.state;
  const approvals = (n = 7) => pr(n).comments.flatMap((c) => latestApproval([c])?.sha ?? []);
  /** Runs the guard on the latest run, expecting a fail that removes the label. */
  const expectReset = async (id?: number) => {
    const log = await guard(id);
    expect(verdict()).toBe("failure");
    expect(pr().labels).toEqual([]);
    return log;
  };
  /** A PR whose test change the user approved through the label. */
  const approvedPr = async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    label();
    expect(await guard()).toContain("pass");
    return world.head;
  };
  const newPr = (base = "main"): PrState => ({
    base,
    open: true,
    labels: [],
    comments: [],
    events: [],
  });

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
    world = {
      head: work("rev-parse", "HEAD"),
      prs: { 7: newPr() },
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

  it("blocks a new file that would take an existing test's place on a Mac's disk", async () => {
    // Straight into git: written to a Mac's disk, it would replace the test here too.
    const blob = work("rev-parse", "HEAD:engine/test/sum.test.ts");
    work("update-index", "--add", "--cacheinfo", `100644,${blob},engine/test/SUM.test.ts`);
    work("commit", "-q", "-m", "a test in another's place");
    publish(work("rev-parse", "HEAD"));
    event();
    expect(await guard()).toContain('"engine/test/SUM.test.ts"');
    expect(verdict()).toBe("failure");
  });

  // In pieces, or this file would need the label itself.
  const IGNORE = ["biome", "ignore lint: x"].join("-");
  const wide = (text: string) => [...text].join("\0"); // UTF-16, which TypeScript reads too

  it.each<[string, Record<string, string>]>([
    ["a line comment", { "engine/src/new.ts": `// ${IGNORE}\ndebugger;\n` }],
    ["a block comment", { "app/static/a.css": `a {\n  /* it's "so"\n   * ${IGNORE} */\n}\n` }],
    ["in changed code", { "engine/src/sum.ts": `export const s = "'"; // @TS-${"no"}Check\n` }],
    ["a line that begins as git's own headings do", { "engine/src/n.ts": `++ n; // ${IGNORE}\n` }],
    ["a new test", { "engine/test/new.test.ts": `/* @ts-${"expect"}-error */\n` }],
    [
      "a file git takes for a binary one",
      { "engine/src/new.ts": `\0// jscpd:${"ignore"}-start\n` },
    ],
    ["one in UTF-16", { "engine/src/new.ts": wide(`// @ts-${"ignore"}\n`) }],
    ["a name git reads as a pattern", { ":!*.ts": `// ${IGNORE}\n` }],
  ])("blocks one that adds a line that can silence a check: %s", async (_where, files) => {
    await push(files);
    const log = await guard();
    expect(verdict()).toBe("failure");
    expect(log).toContain(JSON.stringify(Object.keys(files)[0]));
    expect(log).toContain("can silence a check");

    label();
    expect(await guard()).toContain("Approved by the user");
    await push({ "engine/src/b.ts": `// ${IGNORE}: another\n` });
    expect(await expectReset()).toContain('"engine/src/b.ts"');
  });

  it("blocks one that takes out the line that ended a silencer, which then goes on", async () => {
    const [biome, jscpd] = [
      `// ${IGNORE.split(" ")[0]}-end lint: x\n`,
      `// jscpd:${"ignore"}-end\n`,
    ];
    await push({ "engine/src/a.ts": `${LONG}${biome}`, "engine/src/b.ts": `${LONG}${jscpd}` });
    work("push", "-q", "-f", "origin", "HEAD:refs/heads/base-ends");
    branch = `${branch}-next`; // the next PR, on top of what is there now
    world.prs = { 8: newPr("base-ends") };
    for (const file of ["engine/src/a.ts", "engine/src/b.ts"]) {
      await commit({ [file]: LONG });
      event({ pr: 8 });
      expect(await guard()).toContain(JSON.stringify(file));
      expect(verdict()).toBe("failure");
    }
  });

  it("blocks a link, by which a check reads what is free where it stands", async () => {
    await push({
      "docs/x.md": `// @ts-${"no"}check\nconst a: string = 1;\n`,
      "engine/src/b.ts": "export const b = 1;\n",
    });
    expect(await guard()).toContain("No existing tests or checks changed.");
    const link = async (path: string) => {
      const at = join(root, "work", path);
      await rm(at, { force: true });
      await symlink("../../docs/x.md", at);
      await push({});
      const log = await guard();
      expect(log).toContain("adds links");
      expect(log).toContain(JSON.stringify(path));
      expect(verdict()).toBe("failure");
    };
    await link("engine/src/x.ts");
    label();
    expect(await guard()).toContain("Approved by the user");
    await link("engine/src/b.ts"); // a file that was there before
    expect(pr().labels).toEqual([]);
  });

  it("blocks code put where lint and the duplicate check don't look, not more of it there", async () => {
    await push({ "engine/src/a.ts": LONG, "app/static/a.css": "a {}\n", "tools/a.md": "Hi\n" });
    expect(await guard()).toContain("No existing tests or checks changed.");
    const away = async (files: Record<string, string | null>, path: string) => {
      await push(files);
      const log = await guard();
      expect(log).toContain("lint, the types or the duplicate check pass over");
      expect(log).toContain(JSON.stringify(path));
      expect(verdict()).toBe("failure");
    };
    await away({ "engine/src/a.ts": null, "tools/a.ts": LONG }, "tools/a.ts");
    await away({ "app/static/a.css": null, "app/dist/a.css": "a {}\n" }, "app/dist/a.css");
    await away({ "tools/a.ts": null, "engine/src/a.js": LONG }, "engine/src/a.js");
    await away({ "engine/src/a.js": null, "engine/.env/a.ts": LONG }, "engine/.env/a.ts");
    work("push", "-q", "-f", "origin", "HEAD:refs/heads/base-away");
    branch = `${branch}-next`; // the next PR, on top of what is there now
    world.prs = { 8: newPr("base-away") };
    await commit({ "engine/.env/a.ts": null, "tools/b.ts": `${LONG}// more\n` });
    event({ pr: 8 });
    expect(await guard()).toContain("No existing tests or checks changed.");
  });

  it.each<[string, Record<string, string>]>([
    ["changes that code", { "tools/a.ts": `${LONG}// more\n` }],
    ["puts more there", { "tools/b.ts": LONG }],
  ])("resets a yes to code no check looks at when a later push %s", async (_what, later) => {
    await push({ "tools/a.ts": LONG });
    label();
    expect(await guard()).toContain("Approved by the user");
    await push(later);
    expect(await expectReset()).toContain(JSON.stringify(Object.keys(later)[0]));
  });

  it.each([
    ["the file", "../../docs/x.md", "engine/src/x.ts"],
    ["the folder it is in", "../../docs", "engine/src/x"],
    ["a link to that", "../../docs/l/x.md", "engine/src/x.ts"],
  ])("resets a yes to a link when what it leads to changes: %s", async (_how, to, path) => {
    const link = async (from: string, name: string) => {
      await mkdir(dirname(join(root, "work", name)), { recursive: true });
      await symlink(from, join(root, "work", name));
    };
    await write("docs/x.md", "Hi\n");
    await link(".", "docs/l");
    await link(to, path);
    await push({});
    label();
    expect(await guard()).toContain("Approved by the user");
    await push({ "README.md": "Hi\n" }); // nothing the link leads to
    expect(await guard()).toContain("Approved by the user");
    await push({ "docs/x.md": "Hi there\n" });
    expect(await expectReset()).toContain(JSON.stringify(path));
  });

  it("holds links that lead into themselves or to one another, and comes to an end", async () => {
    for (const [name, to] of [
      ["l", "l/x"],
      ["m", "n"],
      ["n", "m"],
      ["top", "/etc"],
    ] as const)
      await symlink(to, join(root, "work", name));
    await push({});
    const log = await guard();
    for (const name of ["l", "m", "n", "top"]) expect(log).toContain(JSON.stringify(name));
    expect(verdict()).toBe("failure");
  });

  it("reads what a link leads to as code, Markdown too, once the link is there", async () => {
    await write("docs/x.md", "export const a = 1;\n");
    await mkdir(join(root, "work/engine/src"), { recursive: true });
    await symlink("../../docs/x.md", join(root, "work/engine/src/x.ts"));
    await push({ "docs/y.md": "Hi\n" });
    work("push", "-q", "-f", "origin", "HEAD:refs/heads/base-led");
    branch = `${branch}-next`; // the next PR, on top of what is there now
    world.prs = { 8: newPr("base-led") };
    await commit({ "docs/y.md": `// @ts-${"no"}check\n` });
    event({ pr: 8 });
    expect(await guard()).toContain("No existing tests or checks changed.");
    await commit({ "docs/x.md": `// @ts-${"no"}check\nexport const a: string = 1;\n` });
    event({ pr: 8 });
    const log = await guard();
    expect(log).toContain("can silence a check");
    expect(log).toContain('"docs/x.md"');
    expect(verdict()).toBe("failure");
  });

  it("takes one out, moves one or writes of one without the label, but not out of prose", async () => {
    const text = `# Notes\n${LONG}// ${IGNORE}\n`;
    await push({ "docs/notes.md": text });
    expect(await guard()).toContain("No existing tests or checks changed.");
    await commit({ "engine/src/c.ts": text });
    branch = `${branch}-next`; // the next PR, on top of what is there now
    work("push", "-q", "-f", "origin", "HEAD:refs/heads/base-c");
    world.prs = { 8: newPr("base-c") };
    await commit({ "engine/src/c.ts": null, "engine/src/d.ts": text });
    event({ pr: 8 });
    expect(await guard()).toContain("No existing tests or checks changed.");
    await commit({ "engine/src/d.ts": LONG });
    event({ pr: 8 });
    expect(await guard()).toContain("No existing tests or checks changed.");
    await commit({ "docs/notes.md": null, "engine/src/notes.ts": text });
    event({ pr: 8 });
    expect(await guard()).toContain('"engine/src/notes.ts"');
    expect(verdict()).toBe("failure");
  });

  it("approves the head the user saw when they added the label, and notes it", async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    expect(await guard()).toContain("fail");
    label();
    expect(await guard()).toContain(`Approved by the user at ${world.head}`);
    expect(verdict()).toBe("success");
    expect(approvals()).toEqual([world.head]);
    await guard(); // a later run notes nothing new
    expect(approvals()).toEqual([world.head]);
  });

  it("keeps the approval when a later push leaves the protected files alone", async () => {
    await approvedPr();
    await push({ "engine/src/sum.ts": "export const sum = 1;\n" });
    await guard();
    expect(verdict()).toBe("success");
    expect(pr().labels).toEqual([APPROVAL_LABEL]);
  });

  // The trigger is the PR's own code, so it could claim anything; with no new label event from a
  // person, nothing new is approved, whatever the run says.
  it("resets when a later push changes a protected file", async () => {
    const approvedAt = await approvedPr();
    await push({ "engine/test/sum.test.ts": "// gutted\n" });
    expect(await expectReset()).toContain(`changed these since ${approvedAt}`);
    expect(approvals()).toEqual([approvedAt]);
  });

  // Two pushes within seconds, the second touching only source: whichever run goes first, each
  // judges the PR's current head, on everything since approval.
  it.each([
    ["the second push's run first", [1, 0]],
    ["the first push's run first", [0, 1]],
  ])("resets on two quick pushes, %s", async (_order, order) => {
    await approvedPr();
    const runs = [
      await push({ "engine/test/sum.test.ts": "expect(1).toBe(1);\n" }),
      await push({ "engine/src/sum.ts": "export const sum = 2;\n" }),
    ];
    for (const i of order) await guard(runs[i]);
    expect(verdict()).toBe("failure");
    expect(pr().labels).toEqual([]);
  });

  // One run at a time per branch: a newer queued run can be replaced by an older one, so the run
  // that goes must judge the head as it is now, not as it was when its trigger ran.
  it("judges the current head from a run for an older one", async () => {
    await approvedPr();
    const older = await push({ "engine/test/sum.test.ts": "// gutted\n" });
    await push({ "engine/src/sum.ts": "export const sum = 3;\n" }); // its run is dropped
    await expectReset(older);
  });

  it("resets on a reopen after a push to the closed PR", async () => {
    await approvedPr();
    pr().open = false;
    await commit({ "engine/test/sum.test.ts": "// gutted\n" }); // no event while closed
    pr().open = true;
    event(); // reopened
    await expectReset();
  });

  it("resets a label with no earlier run to say which head the user saw", async () => {
    await commit({ "engine/test/sum.test.ts": "// edited\n" }); // pushed before the trigger existed
    label();
    expect(await expectReset()).toContain("can't tell");
  });

  it("ignores a label a bot added", async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    label(7, "Bot");
    expect(await expectReset()).toContain("can't tell");
  });

  // The approval note is information only: neither the bot's nor anyone's grants anything.
  it.each([
    ["the bot", bot],
    ["the user's own login", { login: "ichiu03" }],
  ])("ignores an approval comment from %s", async (_who, user) => {
    await approvedPr();
    const forged = await commit({ "engine/test/sum.test.ts": "// sneaked\n" });
    pr().comments.push({ user, body: approvalComment(forged), created_at: tick() });
    event();
    await expectReset();
  });

  // A run just before the label from anything but this PR's own trigger says nothing about the
  // head the user saw; approving it here would approve the sneaked head.
  it.each([
    ["another PR's run", { pr: 8 }],
    ["a fork's run", { fork: true }],
    ["another workflow's run", { path: ".github/workflows/fake.yml" }],
  ])("doesn't approve %s from just before the label", async (_kind, foreign) => {
    const seen = await push({ "engine/test/sum.test.ts": "// reviewed\n" });
    await commit({ "engine/test/sum.test.ts": "// sneaked\n" });
    event(foreign);
    label();
    expect(await expectReset()).toContain(`since ${world.runs[seen - 1].head_sha}`);
  });

  it("resets when the approved commit was force-pushed away", async () => {
    await approvedPr();
    work("reset", "-q", "--hard", "origin/main");
    await push({ "engine/test/sum.test.ts": "// edited\n" }); // same content, new history
    expect(await expectReset()).toContain("history");
  });

  // The user adds the label, and a push lands at once; either run may be judged first.
  it("approves only the head the user saw when a push lands right after the label", async () => {
    const seen = await push({ "engine/test/sum.test.ts": "// reviewed\n" });
    const labelled = label();
    await push({ "engine/test/sum.test.ts": "// sneaked\n" });
    await expectReset(labelled);
    expect(approvals()).toEqual([world.runs[seen - 1].head_sha]);
    await guard();
    expect(verdict()).toBe("failure");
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

  // A commit status belongs to the commit, so every PR on that head shares it: one failing PR
  // fails it, whichever PR the trigger ran for.
  it("fails a head that one of two PRs on it fails, judging each against its own base", async () => {
    await save({ "engine/test/sum.test.ts": "// changed in the parent\n" });
    work("push", "-q", "-f", "origin", `HEAD:refs/heads/base-${branch}`);
    world.prs[8] = newPr(`base-${branch}`); // the same branch into the parent: no test changes
    await push({ "engine/src/sum.ts": "export const sum = 4;\n" });
    const log = await guard();
    expect(log).toContain("PR #8");
    expect(log).toContain("PR #7");
    expect(verdict()).toBe("failure");
  });

  it("removes the label only from the PR whose approval doesn't hold", async () => {
    world.prs[8] = newPr();
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    event({ pr: 8 });
    label(8);
    label(7, "Bot");
    await guard();
    expect(verdict()).toBe("failure");
    expect(pr(8).labels).toEqual([APPROVAL_LABEL]);
    expect(pr(7).labels).toEqual([]);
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
    pr().base = "no-such-branch";
    expect(await guard()).toContain("threw");
    expect(verdict()).toBe("error");
  });

  it("keeps the guard's own error when reporting it fails too", async () => {
    await push({ "engine/test/sum.test.ts": "// edited\n" });
    pr().base = "no-such-branch";
    world.failErrorStatus = true;
    const log = await guard();
    expect(log).toContain("no-such-branch");
    expect(log).not.toContain("HTTP 500");
  });
});
