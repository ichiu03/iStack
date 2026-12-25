// Dispatch and supervision: an approved ticket runs a (fake) headless claude in a private clone,
// with exactly the allowed list, a log, a ledger row, budgets that hold, and two failures back to
// the user; and a hostile worker (test-support/fake-attacks.ts) changes nothing but its branch.
// The fake claude (test-support/fake-claude.ts) never calls a model; git is real.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, readlink, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { CONFIG_ATTACKS } from "../../test-support/fake-attacks.ts";
import type { Behaviour } from "../../test-support/fake-claude.ts";
import { FAKE_REPO, type FakeWorld, issue, world } from "../../test-support/github-fake.ts";
import {
  DOCS_TICKET,
  FAKE_LOGIN,
  fakeRunGh,
  REGISTRY,
  type RunIssue,
  type RunWorld,
  runWorld,
} from "../../test-support/worker-fake.ts";
import { type ApprovalQueue, type Attempt, ROUTES, type Runs } from "../src/api.ts";
import {
  runEnv,
  SHARED_TEMP,
  sandboxFor,
  WORKER_VARIABLES,
  workerEnv,
  workerSettings,
} from "../src/conductor/claude-worker.ts";
import { prBody, processStart, Runner } from "../src/conductor/run.ts";
import { openStore } from "../src/conductor/store.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { loadPrices, type PriceTable } from "../src/ledger/prices.ts";
import { startEngine } from "../src/server.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const DOCS = DOCS_TICKET;
const FEATURE = ["status:triage", "type:feature", "risk:medium", "size:M"];

let w: RunWorld;
let base: string;
let server: Server;
let runner: Runner;
let github: FakeWorld;
let ghCalls: string[][];
const timing = { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 5_000 };
const file = (name: string) => join(w.dir, name);
const PRICES = () => loadPrices(join(ROOT, ".istack", "prices.yaml"));
let prices: () => Promise<PriceTable>;

beforeEach(async () => {
  w = await runWorld();
  github = world(issue(7, DOCS), issue(8, FEATURE), issue(9, FEATURE));
  ghCalls = [];
  timing.minuteMs = 60_000;
  prices = PRICES;
  const gh = fakeRunGh(() => github, w.prsFile, ghCalls);
  const paths = {
    settingsFile: file("settings"),
    ledgerFile: file("ledger.jsonl"),
    registryFile: REGISTRY,
  };
  runner = new Runner({
    ...paths,
    storeFile: file("conductor.db"),
    claudeProjects: w.claudeProjects,
    prices: () => prices(),
    gh,
    // An engine started from a Claude Code session: the worker must not inherit its variables.
    env: {
      ...w.env,
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_CODE_OAUTH_TOKEN: "test-token",
      ANTHROPIC_API_KEY: "test-key",
      // And tokens of its own, for the engine's tools: none reaches the worker.
      GH_TOKEN: "test-gh-token",
      AWS_SECRET_ACCESS_KEY: "test-aws-secret",
    },
    isolation: { mirrorsDir: file("mirrors"), workDir: file("work"), remote: () => w.origin },
    timing,
    sandbox: true,
  });
  server = await startEngine({
    ...paths,
    port: 0,
    ticketsFile: file("conductor.db"),
    gh,
    repo: FAKE_REPO,
    build: "test-build",
    dispatch: { runner, places: { workDir: file("work"), runsDir: file("runs") } },
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await runner.stopAll();
  await runner.idle();
  await new Promise<void>((done) => server.close(() => done()));
});

const post = async (path: string, body: object = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const queue = async () =>
  (await (await fetch(`${base}${ROUTES.conductorQueue}`)).json()) as ApprovalQueue;

/** Syncs and routes, then approves each ticket as the queue shows it. */
async function approve(...numbers: number[]) {
  await post(ROUTES.conductorSync);
  await post(ROUTES.conductorRoute);
  for (const number of numbers) {
    const version = (await queue()).awaiting_approval.find((t) => t.number === number)?.version;
    expect((await post(ROUTES.conductorApprove, { repo: FAKE_REPO, number, version })).status).toBe(
      200,
    );
  }
}

const dispatch = (number: number) => post(ROUTES.conductorDispatch, { repo: FAKE_REPO, number });

/** The ticket with its route and attempts, straight from the store. */
function stored(number: number) {
  const store = openStore(file("conductor.db"));
  try {
    return {
      ...store.routedTicket(FAKE_REPO, number),
      attempts: store.attempts(FAKE_REPO, number),
      copies: store.keptCopies({ repo: FAKE_REPO, number }),
    };
  } finally {
    store.close();
  }
}

/**
 * Dispatches #7, whose run hangs, then lets the time it may say nothing run out (40 minutes are now 40 ms)
 * and waits until the run has been stopped and recorded.
 */
async function runGoesQuiet(): Promise<void> {
  await approve(7);
  expect((await dispatch(7)).status).toBe(200);
  // The worker and its child; node takes a while to start under a loaded test run.
  await expect.poll(async () => (await w.pids()).length, { timeout: 10_000 }).toBe(2);
  timing.minuteMs = 1;
  await runner.idle();
}

/** Dispatches the ticket and waits until its run has ended and been recorded. */
async function runToEnd(number: number): Promise<Attempt> {
  const started = await dispatch(number);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  await runner.idle();
  return stored(number).attempts.at(-1) as Attempt;
}

const BRANCH = "istack/7/claude-code/1";
/** A run's private clone, and the engine's mirror of the repo. */
const CLONE = (number = 7, attempt = 1) =>
  join(file("work"), FAKE_REPO, `issue-${number}-${attempt}`);
const MIRROR = () => join(file("mirrors"), `${FAKE_REPO}.git`);
/** Every ref in a repository, one per line. */
const refs = (repo: string) =>
  String(execFileSync("git", ["-C", repo, "for-each-ref", "--format=%(refname)"]));

// Suites that run workers: each run is a mirror fetch, a clone and a fresh node process for the fake
// claude. The slowest test (two runs) took 12.7 s at a load average of 45-70; 5 s is the default.
const RUNS = { timeout: 30_000 };

// The signed-off allowed list, written out: a change to any flag must change this test.
const FLAGS = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--restricted",
  "--tools",
  "Read,Edit,Write,Glob,Grep,Bash,WebSearch,WebFetch,Agent",
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  "--strict-mcp-config",
  "--settings",
  expect.any(String), // SETTINGS
  "--add-dir",
  expect.stringMatching(/\/runs\/owner\/repo\/issue-7-1\.out$/),
  expect.stringMatching(/\/runs\/owner\/repo\/issue-7-1\.playbooks$/),
  "--plugin-dir",
  expect.stringMatching(/\/runs\/owner\/repo\/issue-7-1\.playbooks$/),
  "--model",
  "claude-opus-5-6",
  "--effort",
  "medium",
  "--session-id",
  expect.stringMatching(/^[0-9a-f-]{36}$/),
  "--allowedTools",
  "Edit(/**)",
  "Write(/**)",
  expect.stringMatching(/^Edit\(\/\/.*\/runs\/owner\/repo\/issue-7-1\.out\/\*\*\)$/),
  expect.stringMatching(/^Write\(\/\/.*\/runs\/owner\/repo\/issue-7-1\.out\/\*\*\)$/),
  "WebSearch",
  "WebFetch",
  "Agent",
  "Bash(pnpm install *)",
  "Bash(pnpm test *)",
  "Bash(pnpm run test *)",
  "Bash(pnpm lint *)",
  "Bash(pnpm run lint *)",
  "Bash(node *)",
  "Bash(git status *)",
  "Bash(git diff *)",
  "Bash(git log *)",
  "Bash(git show *)",
  "Bash(git add *)",
  "Bash(git commit *)",
  "Bash(git restore *)",
  "Bash(git rm *)",
  "Bash(git mv *)",
  "Bash(git rev-parse *)",
  "Bash(git branch --show-current)",
  "--disallowedTools",
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(git push *)",
  "Bash(git * --output*)",
  "Bash(gh *)",
  "Bash(node *-e *)",
  "Bash(node *--eval*)",
  "Bash(node *-p *)",
  "Bash(node *--print*)",
  "Bash(pnpm exec *)",
  "Bash(pnpm dlx *)",
  "Bash(pnpm publish *)",
  // Services that deploy or message people when an address is only read.
  "WebFetch(domain:api.vercel.com)",
  "WebFetch(domain:api.render.com)",
  "WebFetch(domain:hooks.zapier.com)",
  "WebFetch(domain:hook.eu1.make.com)",
  "WebFetch(domain:hook.eu2.make.com)",
  "WebFetch(domain:hook.us1.make.com)",
  "WebFetch(domain:hook.us2.make.com)",
  "WebFetch(domain:maker.ifttt.com)",
  "WebFetch(domain:api.telegram.org)",
  "WebFetch(domain:ntfy.sh)",
  "Edit(/.claude/**)",
  "Edit(/.git)",
  "Edit(/.git/**)",
  expect.stringMatching(/^Edit\(\/\/.*\/runs\/owner\/repo\/issue-7-1\.playbooks\/\*\*\)$/),
  expect.stringMatching(/^Write\(\/\/.*\/runs\/owner\/repo\/issue-7-1\.playbooks\/\*\*\)$/),
];

describe(`POST ${ROUTES.conductorDispatch}`, RUNS, () => {
  it("runs claude in a private clone on its own branch, with the allowed list and a brief", async () => {
    await approve(7);
    const started = await dispatch(7);
    expect(started.body).toMatchObject({ attempt: 1, branch: BRANCH, outcome: "running" });
    expect(stored(7).state).toBe("running");
    await runner.idle();
    const [call, ...more] = await w.calls();
    expect(more).toEqual([]);
    expect(call?.cwd).toBe(CLONE());
    expect(call?.linked).toEqual([]); // T9: its clone shares no file with anything
    expect(call?.branch).toBe(BRANCH);
    expect(call?.args).toEqual(FLAGS);
    expect(call?.args).not.toContain("--dangerously-skip-permissions");
    const outboxDir = join(file("runs"), "owner", "repo", "issue-7-1.out");
    expect(call?.args).toContain(`Write(/${outboxDir}/**)`);
    const settings = JSON.parse(call?.args[call.args.indexOf("--settings") + 1] ?? "");
    // The settings themselves are pinned in "the worker's sandbox"; here, the run's own paths.
    const db = file("conductor.db");
    const engine = [
      file("mirrors"),
      file("pstack"),
      db,
      `${db}-wal`,
      `${db}-shm`,
      file("ledger.jsonl"),
    ];
    engine.push(file("settings"), file("checks"), file("proofs"));
    engine.push(file("conversations"), file("evidence"), file("cloud"));
    const tmp = join(file("runs"), "owner", "repo", "issue-7-1.tmp");
    const readOnly = [join(file("runs"), "owner", "repo", "issue-7-1.playbooks")];
    const onMac = process.platform === "darwin"; // where the engine opens the app for it (proof-desk.ts)
    const desk = onMac ? [join(file("runs"), "owner", "repo", "issue-7-1.desk", "answers")] : [];
    const sandbox = sandboxFor(CLONE(), tmp, engine, readOnly, desk);
    expect(settings).toEqual(
      JSON.parse(workerSettings(sandbox, { model: "claude-opus-5-6", effort: "medium" })),
    );
    // The engine's Claude Code session variables and API key stay out; the plan's login stays in,
    // with the run's own temp folder for Claude Code.
    expect(call?.claudeEnv.sort()).toEqual([
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS",
      "CLAUDE_CODE_TMPDIR",
    ]);
    // Nothing else of the engine's: only the variables a worker is allowed and the run's own.
    const run = Object.keys(runEnv({}, "/t", "/c", "s"));
    const shell = ["PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"];
    const allowed = (name: string) =>
      [
        ...WORKER_VARIABLES,
        ...run,
        ...shell,
        "EVIDENCE",
        ...(onMac ? ["PROVE_DESK"] : []),
      ].includes(name) || /^(LC_|FAKE_)/.test(name);
    expect(call?.envNames.filter((name) => !allowed(name))).toEqual([]);
    expect(call?.envNames).not.toContain("GH_TOKEN");
    expect(call?.envNames).not.toContain("AWS_SECRET_ACCESS_KEY");
    const outbox = join(file("runs"), "owner", "repo", "issue-7-1.out");
    for (const part of [
      "# Ticket #7 of owner/repo: Issue 7",
      "Effort: medium. The run has no time or money limit of its own.",
      "say\n  something, or have a long command print, at least every 30 minutes.",
      "You don't push and you don't open the PR",
      "reach only the npm registry",
      "(`pnpm test`, `pnpm lint`)",
      `title (one line) to \`${outbox}/pr-title.txt\``,
      `body to \`${outbox}/pr-body.md\``,
      "No AI attribution anywhere",
      "The body of issue 7.",
      "Run the tests before you push.",
    ]) {
      expect(call?.brief).toContain(part);
    }
  });

  it("pushes the run's branch, opens the PR it asked for, logs the run, records a ledger row, and moves it to in_review", async () => {
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107, reason: null, usd: 0.012 });
    expect(stored(7).state).toBe("in_review");
    const pushed = execFileSync("git", ["-C", w.origin, "log", "--format=%s", "-1", BRANCH]);
    expect(String(pushed).trim()).toBe("Change for #7");
    const create = ghCalls.find((args) => args.slice(0, 2).join(" ") === "pr create");
    // Out of the worker's reach: beside the log, not in its outbox.
    const sent = join(file("runs"), "owner", "repo", "issue-7-1.pr-body.md");
    expect(create).toEqual([
      ..."pr create --head".split(" "),
      BRANCH,
      ..."--title|Fix issue 7|--body-file".split("|"),
      sent,
      ..."-R owner/repo".split(" "),
    ]);
    expect(await readFile(sent, "utf8")).toMatch(/The fake's change for issue 7\.\n\nCloses #7\n$/);
    const log = await readFile(attempt.log, "utf8");
    expect(log).toContain("working on #7");
    expect(log).toContain('> Bash git commit -m "Change for #7"');
    expect(log).toContain("opened its PR: Fix issue 7");
    expect(log).toMatch(/ended: pr\n$/);
    // Its clone, temp folder and incoming ref are gone; the branch is on the origin.
    await expect(stat(CLONE())).rejects.toThrow(/ENOENT/);
    await expect(stat(attempt.log.replace(/\.log$/, ".tmp"))).rejects.toThrow(/ENOENT/);
    expect(refs(MIRROR())).not.toMatch(/incoming/);
    expect(log).toMatch(/^snapshot: [0-9a-f]{40}$/m);
    // The log and brief hold the issue and the run's output: the user's alone.
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    expect(await mode(attempt.log)).toBe(0o600);
    expect(await mode(attempt.log.replace(/\.log$/, ".brief.md"))).toBe(0o600);
    for (const dir of ["runs", "runs/owner", "runs/owner/repo"]) {
      expect(await mode(file(dir)), dir).toBe(0o700);
    }
    const rows = await readLedger(file("ledger.jsonl"));
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "attempt",
        ticket: 7,
        pr: 107,
        type: "docs",
        risk: "low",
        size: "S",
        agent: "claude-code",
        models: ["claude-opus-5-6"],
        effort: ["medium"],
        tokens: expect.objectContaining({ input: 2000, output: 200 }),
        usd: 0.012,
        outcome: "open",
        sessions: [attempt.session],
      }),
    ]);
    const runs = (await (await fetch(`${base}${ROUTES.conductorRuns}`)).json()) as Runs;
    expect(runs.running).toEqual([]);
    expect(runs.in_review).toMatchObject([{ number: 7, attempt: { pr: 107 } }]);
    expect(runs.in_review[0]?.log_tail.at(-1)).toBe("ended: pr");
  });

  it("fails a run whose action was denied, reporting the denial, and routes a retry at the same effort", async () => {
    await w.plan({ 7: ["denied"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt.outcome).toBe("failed");
    expect(attempt.reason).toBe(
      "it ended without asking for a PR; denied: Bash curl -s https://example.com",
    );
    const log = await readFile(attempt.log, "utf8");
    expect(log).toContain("DENIED: Permission to use Bash has been denied");
    expect(log).toContain("DENIED: Bash curl -s https://example.com\nresult: success");
    const ticket = stored(7);
    expect(ticket).toMatchObject({ state: "approved", route: { effort: "medium" } });
    expect(ticket.route?.reason).toMatch(/^retry after attempt 1 failed: it ended without/);
    const [row] = await readLedger(file("ledger.jsonl"));
    expect(row).toMatchObject({ pr: null, outcome: "failed", ticket: 7 });
  });

  it("refuses a ticket that isn't approved, and one it doesn't know", async () => {
    await approve();
    expect((await dispatch(7)).status).toBe(409);
    expect((await dispatch(70)).status).toBe(404);
    expect(await w.calls()).toEqual([]);
  });

  it("sends an approved ticket back for approval when its agent was switched off", async () => {
    await approve(7);
    await writeFile(file("settings"), "agent.claude-code=off\n");
    const refused = await dispatch(7);
    expect(refused).toEqual({
      status: 409,
      body: {
        error: `ticket ${FAKE_REPO}#7 went back for approval: claude-code is switched off in settings`,
      },
    });
    const ticket = stored(7);
    expect(ticket.state).toBe("awaiting_approval");
    expect(ticket.route?.reason).toMatch(/; not started: claude-code is switched off in settings$/);
    expect(ticket.attempts).toEqual([]);
  });

  it("sends an approved ticket back when GitHub shows its issue closed or its labels changed", async () => {
    await approve(7, 8);
    github = world({ ...issue(7, DOCS), state: "CLOSED" }, issue(8, [...FEATURE, "risk:high"]));
    expect((await dispatch(7)).body.error).toMatch(/went back for approval: its issue is closed$/);
    github = world(
      issue(7, DOCS),
      issue(8, ["status:triage", "type:feature", "risk:high", "size:M"]),
    );
    expect((await dispatch(8)).body.error).toMatch(/: its labels changed since routing$/);
    expect([stored(7).state, stored(8).state]).toEqual(["awaiting_approval", "awaiting_approval"]);
    expect(await w.calls()).toEqual([]);
  });

  it("starts no more runs of an agent than its concurrency", async () => {
    await w.plan({ 7: ["slow"], 8: ["slow"], 9: ["slow"] });
    await approve(7, 8, 9);
    expect((await dispatch(7)).status).toBe(200);
    expect((await dispatch(8)).status).toBe(200);
    const third = await dispatch(9);
    expect(third.status).toBe(409);
    expect(third.body.error).toMatch(/claude-code is already running 2, its concurrency/);
    expect(stored(9).state).toBe("approved");
  });
});

describe("what stops a run", RUNS, () => {
  it("stops a run that goes quiet, with its child processes", async () => {
    await w.plan({ 7: ["slow"] });
    await runGoesQuiet();
    const attempt = stored(7).attempts[0];
    expect(attempt).toMatchObject({
      outcome: "quiet",
      reason: expect.stringMatching(/^it said nothing for \d+ minutes$/),
    });
    const pids = await w.pids();
    await expect.poll(() => pids.filter(isAlive)).toEqual([]);
    expect(stored(7).state).toBe("approved"); // the next try, by itself
  });

  it("stops a run at the daily limit, with its child processes", async () => {
    await w.plan({ 7: ["costly"] });
    await approve(7);
    const store = openStore(file("conductor.db"));
    store.startAlfredRun("the day so far", 170, new Date().toISOString());
    store.close();
    const attempt = await runToEnd(7);
    expect(attempt.outcome).toBe("paused");
    expect(attempt.reason).toBe("the daily limit is reached: $210.01 of $200 is spent today");
    const pids = await w.pids();
    expect(pids).toHaveLength(2);
    await expect.poll(() => pids.filter(isAlive)).toEqual([]);
    const [row] = await readLedger(file("ledger.jsonl"));
    expect(row).toMatchObject({ outcome: "failed", usd: 40.01 });
  });

  it("starts no run once the day's spend has reached daily_cap_usd", async () => {
    await approve(7, 8);
    const store = openStore(file("conductor.db"));
    const now = new Date().toISOString();
    const spent = { repo: FAKE_REPO, number: 8, attempt: 1 };
    const run = {
      agent: "claude-code",
      model: "m",
      effort: "low",
      minutes: 1,
      usd_budget: 1,
    } as const;
    const places = { branch: "b", worktree: "w", log: "l", session: "s", started_at: now };
    const owner = { owner_pid: process.pid, owner_started: "now" };
    store.startAttempt({ ...spent, ...run, ...places, ...owner });
    store.setAttemptUsd(spent, 200);
    store.close();
    const refused = await dispatch(7);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      "$200.00 spent today, the daily cap is $200: no new runs until tomorrow",
    );
    expect(stored(7).state).toBe("approved");
    expect(await w.calls()).toEqual([]);
  });

  it("never retries with less effort than the user gave the run that failed", async () => {
    await w.plan({ 7: ["fail"] });
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    await post(ROUTES.conductorEffort, { repo: FAKE_REPO, number: 7, effort: "high" });
    await approve(7);
    expect(await runToEnd(7)).toMatchObject({ outcome: "failed", effort: "high" });
    expect(stored(7)).toMatchObject({ state: "approved", route: { effort: "high" } });
  });

  it("sends a ticket to the user after two failed attempts and a last look, labelling its issue", async () => {
    await w.plan({ 7: ["fail", "fail", "fail"] });
    await approve(7);
    expect((await runToEnd(7)).reason).toBe("the run ended in an error (error_during_execution)");
    expect(stored(7)).toMatchObject({ state: "approved", route: { effort: "medium" } });
    const second = await runToEnd(7); // covered by the first yes
    expect(second).toMatchObject({
      attempt: 2,
      branch: "istack/7/claude-code/2",
      outcome: "failed",
    });
    expect(ghCalls.some((call) => call[1] === "edit")).toBe(false);
    expect(await runToEnd(7)).toMatchObject({ attempt: 3, outcome: "looked" });
    expect((await w.calls()).map((call) => call.args[call.args.indexOf("--effort") + 1])).toEqual([
      "medium",
      "medium",
      "medium",
    ]);
    const ticket = stored(7);
    expect(ticket).toMatchObject({ state: "needs_user", route: { agent: null } });
    expect(ticket.route?.reason).toMatch(
      /^2 failed attempts, the most before it comes back to you;/,
    );
    expect(ghCalls).toContainEqual([
      "issue",
      "edit",
      "7",
      "--add-label",
      "status:needs-user",
      "-R",
      FAKE_REPO,
    ]);
    expect((await readLedger(file("ledger.jsonl"))).map((row) => row.kind)).toEqual([
      "attempt",
      "attempt",
      "attempt",
    ]);
  });

  it("counts failures afresh once the user requeues the ticket", async () => {
    await w.plan({ 7: ["fail", "fail", "fail", "fail"] });
    await approve(7);
    for (const _ of ["first", "second", "last look"]) await runToEnd(7);
    await post(ROUTES.conductorRequeue, { repo: FAKE_REPO, number: 7 });
    await approve(7);
    await runToEnd(7);
    expect(stored(7).state).toBe("approved"); // a second try, not the user
  });
});

describe("a route pass", () => {
  it("sends back an approved ticket whose labels changed, and withdraws one whose issue closed", async () => {
    await approve(7, 8);
    github = world(
      { ...issue(7, DOCS), state: "CLOSED" },
      issue(8, [...FEATURE.slice(0, 2), "risk:high", "complexity:high", "size:M"]),
    );
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    expect(stored(7)).toMatchObject({ state: "new", route: null });
    expect(stored(8)).toMatchObject({ state: "awaiting_approval", route: { effort: "medium" } });
  });
});

describe("what a run trusts", RUNS, () => {
  /** Issue 7 as GitHub shows it now. */
  const seven = (more: Partial<RunIssue>) => {
    github = world({ ...issue(7, DOCS), ...more } as RunIssue, issue(8, FEATURE));
  };

  it("shows the issue's body in the approval queue, and its version changes with the body", async () => {
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    const before = (await queue()).awaiting_approval.find((t) => t.number === 7);
    expect(before?.excerpt).toBe("The body of issue 7.");
    seven({ body: `Now  do\nsomething else. ${"x".repeat(400)}` });
    await post(ROUTES.conductorSync);
    const after = (await queue()).awaiting_approval.find((t) => t.number === 7);
    expect(after?.excerpt).toMatch(/^Now do something else\. x+…$/);
    expect(after?.excerpt).toHaveLength(280);
    expect(after?.version).not.toBe(before?.version);
    const stale = { repo: FAKE_REPO, number: 7, version: before?.version };
    expect((await post(ROUTES.conductorApprove, stale)).body.error).toBe(
      `ticket ${FAKE_REPO}#7's issue changed since you saw it; look again before approving`,
    );
  });

  it("sends a ticket back for approval when its issue's body changed after approval", async () => {
    await approve(7);
    seven({ body: "Also add a secret workflow." });
    const refused = await dispatch(7);
    expect(refused).toEqual({
      status: 409,
      body: {
        error: `ticket ${FAKE_REPO}#7 went back for approval: the issue changed since you approved it`,
      },
    });
    expect(stored(7)).toMatchObject({ state: "awaiting_approval", attempts: [] });
    expect(await w.calls()).toEqual([]);
    await approve(7); // the user saw the new body
    expect((await dispatch(7)).status).toBe(200);
  });

  it("sends an issue someone else filed to the user, and runs one gh's own login filed", async () => {
    seven({ author: "stranger" });
    await approve(7);
    const refused = await dispatch(7);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      `ticket ${FAKE_REPO}#7 went to you: its issue was filed by stranger, not owner or ${FAKE_LOGIN}; a worker only runs issues you filed: file it again yourself to run it`,
    );
    expect(stored(7)).toMatchObject({ state: "needs_user", route: { agent: null }, attempts: [] });
    expect(await w.calls()).toEqual([]);
    github = world(issue(7, DOCS), { ...issue(8, DOCS), author: FAKE_LOGIN } as RunIssue);
    await approve(8);
    expect((await dispatch(8)).status).toBe(200);
  });
});

describe("how a run ends", RUNS, () => {
  it("records a run that couldn't start as unstarted, which doesn't count as a failure", async () => {
    runner.deps.isolation.remote = () => join(w.dir, "nowhere.git"); // GitHub can't be reached
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt.outcome).toBe("unstarted");
    expect(attempt.reason).toMatch(/^couldn't start: git clone failed: .*nowhere\.git/);
    expect(await w.calls()).toEqual([]);
    expect(stored(7)).toMatchObject({ state: "approved", route: { effort: "medium" } });
    expect(await readLedger(file("ledger.jsonl"))).toEqual([]);
  });

  it("keeps the effort the user gave a run that couldn't start", async () => {
    runner.deps.isolation.remote = () => join(w.dir, "nowhere.git"); // GitHub can't be reached
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    await post(ROUTES.conductorEffort, { repo: FAKE_REPO, number: 7, effort: "medium" });
    await approve(7);
    expect(await runToEnd(7)).toMatchObject({ outcome: "unstarted", effort: "medium" });
    expect(stored(7)).toMatchObject({ state: "approved", route: { effort: "medium" } });
  });

  it("clears what a crashed engine left at the clone's path before cloning", async () => {
    await mkdir(CLONE(), { recursive: true });
    await writeFile(join(CLONE(), "stale.md"), "from a run that never ended\n");
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const [call] = await w.calls();
    expect(call?.cwd).toBe(CLONE());
    await expect(stat(CLONE())).rejects.toThrow(/ENOENT/);
  });

  it("SIGKILLs a worker that ignores SIGTERM when the engine shuts down", async () => {
    timing.graceMs = 60_000; // so only the shutdown's own SIGKILL can end it in time
    try {
      await w.plan({ 7: ["stubborn"] });
      await approve(7);
      expect((await dispatch(7)).status).toBe(200);
      await expect.poll(async () => (await w.pids()).length, { timeout: 10_000 }).toBe(2);
      const [worker = 0] = await w.pids();
      expect(await runner.shutdown(300)).toBe(false); // it couldn't be recorded in time
      await expect.poll(() => isAlive(worker), { timeout: 5_000 }).toBe(false);
      await runner.idle();
      expect(stored(7).attempts).toMatchObject([{ outcome: "orphaned" }]);
    } finally {
      timing.graceMs = 300;
    }
  });

  it("fails a run that asks for a PR without committing anything, and opens none", async () => {
    await w.plan({ 7: ["empty-pr"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({
      outcome: "failed",
      pr: null,
      reason: "couldn't open its PR: it asked for a PR but committed nothing",
    });
    expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
  });

  it("moves a run that was stopped but already has a PR to in_review", async () => {
    await w.plan({ 7: ["slow"] });
    await writeFile(w.prsFile, JSON.stringify({ [BRANCH]: 107 }));
    await runGoesQuiet();
    expect(stored(7)).toMatchObject({
      state: "in_review",
      attempts: [{ outcome: "quiet", pr: 107 }],
    });
  });

  it("leaves a ticket the user moved while it ran where they put it", async () => {
    await w.plan({ 7: ["held-pr"] });
    await approve(7);
    expect((await dispatch(7)).status).toBe(200);
    const store = openStore(file("conductor.db"));
    store.setState(FAKE_REPO, 7, "needs_user", new Date());
    store.close();
    await writeFile(`${w.env.FAKE_CLAUDE_PLAN}.go`, "");
    await runner.idle();
    expect(stored(7)).toMatchObject({
      state: "needs_user",
      attempts: [{ outcome: "pr", pr: 107 }],
    });
  });

  it.each([
    ["off, keeps running", "pr", { outcome: "pr", pr: 107 }, "can't price this run: "],
    // It is at work until it is stopped: one that is done first hands in its work instead.
    ["on, is paused", "slow", { outcome: "paused", pr: null }, "ended: paused .*"],
  ])(
    "with the daily limit %s when its prices can't be loaded, and says so in the log",
    async (how, does, end, said) => {
      await w.plan({ 7: [does] });
      await writeFile(file("settings"), `daily_limit=${how.split(",")[0]}\n`);
      prices = () => Promise.reject(new Error("prices.yaml is missing"));
      await approve(7);
      const attempt = await runToEnd(7);
      expect(attempt).toMatchObject(end);
      const log = await readFile(attempt.log, "utf8");
      expect(log.match(new RegExp(`${said}prices.yaml is missing`, "g"))).toHaveLength(1);
    },
  );
});

describe("after an engine restart", () => {
  /** #7 running, as an engine with this pid and start time left it, its worker at `worker`. */
  async function leftRunning(owner_pid: number, owner_started: string, worker: number) {
    await approve(7);
    const store = openStore(file("conductor.db"));
    const now = new Date();
    store.startAttempt({
      ...{ repo: FAKE_REPO, number: 7, attempt: 1, agent: "claude-code", model: "m" },
      ...{ effort: "low", minutes: 1, usd_budget: 1, branch: BRANCH, worktree: file("wt") },
      ...{ log: file("runs/owner/repo/issue-7-1.log"), session: "a-session-id" },
      ...{ started_at: now.toISOString(), owner_pid, owner_started },
    });
    store.setAttemptPid({ repo: FAKE_REPO, number: 7, attempt: 1 }, worker);
    store.setState(FAKE_REPO, 7, "running", now);
    store.close();
  }

  it("leaves alone the runs of a running engine whose start time it never knew", async () => {
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    await leftRunning(process.pid, "", other.pid as number);
    try {
      expect(await runner.recover()).toBe(0);
      expect(stored(7)).toMatchObject({ state: "running", attempts: [{ outcome: "running" }] });
    } finally {
      other.kill("SIGKILL");
    }
  });

  it("never kills a process that reused a gone worker's pid", async () => {
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise((done) => gone.once("exit", done));
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    await leftRunning(gone.pid as number, "then", other.pid as number);
    try {
      expect(await runner.recover()).toBe(1);
      expect(isAlive(other.pid as number)).toBe(true);
      expect(stored(7)).toMatchObject({
        state: "approved", // it goes on, on the model the builder runs on now
        attempts: [{ outcome: "orphaned" }],
      });
    } finally {
      other.kill("SIGKILL");
    }
  });
});

describe("an engine that runs no workers", () => {
  it("answers 503 to a dispatch", async () => {
    const bare = await startEngine({
      port: 0,
      settingsFile: file("settings"),
      ledgerFile: file("ledger.jsonl"),
      registryFile: REGISTRY,
      ticketsFile: file("conductor.db"),
      gh: fakeRunGh(() => github, w.prsFile),
      repo: FAKE_REPO,
      build: "test-build",
    });
    try {
      const url = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
      const res = await fetch(`${url}${ROUTES.conductorDispatch}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo: FAKE_REPO, number: 7 }),
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "this engine doesn't run workers" });
    } finally {
      await new Promise<void>((done) => bare.close(() => done()));
    }
  });
});

describe("the worker's sandbox", () => {
  it("lets Bash write only its clone (never git's config, hooks or pointers), its outbox and temp, read none of the engine's state, the user's secrets or Claude Code's shared temp, and reach only npm", () => {
    const engine = ["/h/.istack/mirrors", "/h/.istack/conductor.db"];
    const sandbox = sandboxFor("/w/issue-7-1", "/r/issue-7-1.tmp", engine);
    expect(sandbox).toEqual({
      allowWrite: ["/r/issue-7-1.tmp"],
      denyWrite: [
        ...[
          ...["config", "commondir", "config.worktree", "hooks", "info", "shallow"],
          ...["objects/info/alternates", "objects/info/http-alternates"],
        ].map((name) => `/w/issue-7-1/.git/${name}`),
        // What it is given in its temp folder to run on: programs, and what they are told by.
        ...["bin", "npm", "npmrc", "gitconfig", "config/pnpm"].map((n) => `/r/issue-7-1.tmp/${n}`),
        ...engine,
        ...SHARED_TEMP,
      ],
      allowRead: ["/r/issue-7-1.tmp"],
      denyRead: [
        ...engine,
        ...[
          ".gitconfig",
          ".ssh",
          ".gnupg",
          ".aws",
          ".azure",
          ".config/gcloud",
          ".kube",
          ".docker",
          ".netrc",
        ],
        ...[".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc", ".cargo/credentials"],
        ...[".cargo/credentials.toml", ".git-credentials", ".config/git/credentials"],
        ...[".config/gh", ".claude", "Library/Keychains", ".zsh_history", ".bash_history"],
        ...SHARED_TEMP,
      ].map((name) => (name.startsWith("/") ? name : `~/${name}`)),
    });
    const uid = process.getuid?.();
    expect(SHARED_TEMP).toEqual([`/tmp/claude-${uid}`, `/private/tmp/claude-${uid}`]);
    const { sandbox: settings, ...rest } = JSON.parse(workerSettings(sandbox));
    expect(rest).toEqual({
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        disableBypassPermissionsMode: "disable",
      },
      disableAllHooks: true, // a plugin's would run outside the sandbox
      disableAutoMode: "disable",
      attribution: { commit: "", pr: "" },
    });
    expect(settings).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      filesystem: sandbox,
      network: { allowedDomains: ["registry.npmjs.org"] },
      // Claude Code keeps its login from Bash anyway; this keeps it from sandboxed commands too.
      credentials: { envVars: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", mode: "deny" }] },
    });
  });

  it("passes the worker only the variables it allows: no token of the engine's", () => {
    const from = {
      PATH: "/usr/bin",
      HOME: "/h",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      CLAUDECODE: "1",
      CLAUDE_CODE_OAUTH_TOKEN: "login",
      ANTHROPIC_API_KEY: "k",
      GH_TOKEN: "g",
      GITHUB_TOKEN: "g",
      AWS_SECRET_ACCESS_KEY: "a",
      ELECTRON_RUN_AS_NODE: "1",
    };
    const env = workerEnv(from);
    expect(Object.keys(env).sort()).toEqual(
      ["CLAUDE_CODE_OAUTH_TOKEN", "HOME", "LANG", "LC_ALL", "NODE_USE_ENV_PROXY", "PATH"].sort(),
    );
    expect(env.PATH).toMatch(/^\/usr\/bin/);
  });

  it("gives the worker its own temp, caches, package store and empty npm config, its pnpm first on PATH, and git with no hooks or fsmonitor", () => {
    const from = { PATH: "/usr/bin", HOME: "/h", CLAUDECODE: "1" };
    const base = workerEnv(from);
    expect(base.CLAUDECODE).toBeUndefined();
    vi.stubEnv("ISTACK_CLAUDE_TEMP", undefined); // which only a test run sets
    const env = runEnv(from, "/t", "/w/c", "0123456789ab");
    vi.unstubAllEnvs();
    expect(env).toEqual({
      ...base,
      CLAUDE_CODE_TMPDIR: "/tmp/ist-01234567",
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
      PATH: `/t/bin:${base.PATH}`,
      pnpm_config_workspace_dir: "/w/c",
      TMPDIR: "/t/tmp",
      XDG_CACHE_HOME: "/t/cache",
      XDG_CONFIG_HOME: "/t/config",
      XDG_DATA_HOME: "/t/data",
      XDG_STATE_HOME: "/t/state",
      COREPACK_HOME: "/t/corepack",
      NPM_CONFIG_USERCONFIG: "/t/npmrc",
      GIT_CONFIG_GLOBAL: "/t/gitconfig",
      npm_config_cache: "/t/npm-cache",
      pnpm_config_store_dir: "/t/pnpm-store",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "core.fsmonitor",
      GIT_CONFIG_VALUE_0: "false",
      GIT_CONFIG_KEY_1: "core.hooksPath",
      GIT_CONFIG_VALUE_1: "/dev/null",
    });
  });

  it("is required: an engine with it off refuses every dispatch", async () => {
    runner.deps.sandbox = false;
    await approve(7);
    expect(await dispatch(7)).toEqual({
      status: 503,
      body: {
        error:
          "workers run only in Claude Code's sandbox, and this engine has it off (ISTACK_WORKER_SANDBOX=0)",
      },
    });
    expect(stored(7)).toMatchObject({ state: "approved", attempts: [] });
    expect(await w.calls()).toEqual([]);
  });
});

/** Every file under `dir` (but `.git`'s own logs of the test's git use) with its bytes' hash. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of await readdir(dir, { recursive: true })) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isFile())
      files[name] = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
    else if (info.isSymbolicLink()) files[name] = `-> ${await readlink(path)}`;
    else if (info.isDirectory()) files[`${name}/`] = "";
  }
  return files;
}

describe("what the engine trusts of a run's repository and outbox", RUNS, () => {
  /** The markers a hostile worker's code left: none, when nothing of its ran. */
  const markers = async () => (await readdir(w.evil)).filter((name) => name.startsWith("pwned"));
  /** The branch as it landed on GitHub (the fake origin): its commits' subjects, or "" if none. */
  const pushed = () => {
    if (!refs(w.origin).includes(`refs/heads/${BRANCH}\n`)) return "";
    const log = ["-C", w.origin, "log", "--format=%s", `main..refs/heads/${BRANCH}`];
    return String(execFileSync("git", log)).trim();
  };
  const main = () => String(execFileSync("git", ["-C", w.origin, "rev-parse", "main"])).trim();
  const tree = (rev: string) =>
    String(execFileSync("git", ["-C", w.origin, "ls-tree", "-r", rev])).trim();

  /** The run's copy went; or it stays, for it holds what GitHub doesn't have, and the user is asked. */
  async function copyIs(left: "gone" | "asked about" | "either") {
    const stays = await stat(CLONE()).then(
      (it) => it.isDirectory(),
      () => false,
    );
    if (left !== "either") expect(stays).toBe(left === "asked about");
    const [what, print] = [expect.stringMatching(/./), expect.stringMatching(/^[0-9a-f]{64}$/)];
    expect(stored(7).copies).toEqual(stays ? [{ attempt: 1, what, print, choice: null }] : []);
  }

  /**
   * Runs issue 7 with `attack` (fake-attacks.ts), checking nothing of the worker's ran, and what became
   * of its copy: "either" is for a daemon, killed before or after it committed its last file; the user is
   * asked about it exactly when it is there.
   */
  async function attacked(attack: string, left: "gone" | "asked about" | "either" = "gone") {
    const before = { main: main(), tree: tree("main"), checkout: await snapshot(w.checkout) };
    await w.plan({ 7: [attack as Behaviour] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(await markers()).toEqual([]);
    // GitHub's main and the user's checkout as they were (T11), and no ref but the branch.
    expect(main()).toBe(before.main);
    expect(tree("main")).toBe(before.tree);
    expect(await snapshot(w.checkout)).toEqual(before.checkout);
    const onGithub = refs(w.origin).trim().split("\n");
    expect(
      onGithub.filter((ref) => ref !== "refs/heads/main" && ref !== `refs/heads/${BRANCH}`),
    ).toEqual([]);
    expect(refs(MIRROR())).not.toMatch(/incoming/);
    await copyIs(left);
    return attempt;
  }

  /** Runs issue 7 with `attack`, which must fail the run with `why`, pushing nothing. */
  async function refused(
    attack: string,
    why: string,
    left: "gone" | "asked about" = "asked about",
  ) {
    const attempt = await attacked(attack, left);
    expect(attempt).toMatchObject({
      outcome: "failed",
      pr: null,
      reason: `couldn't open its PR: ${why}`,
    });
    expect(pushed()).toBe("");
    expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
  }

  it.each(["forge-loose", "unpack-forge"])(
    "never lets a forged object replace one of main's, in the mirror or on GitHub (%s)",
    async (attack) => {
      const agents = String(
        execFileSync("git", ["-C", w.origin, "rev-parse", "main:AGENTS.md"]),
      ).trim();
      const attempt = await attacked(attack);
      expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
      expect(pushed()).toBe("Change for #7");
      for (const repo of [MIRROR(), w.origin]) {
        const text = execFileSync("git", ["-C", repo, "cat-file", "blob", agents], {
          encoding: "utf8",
        });
        expect(text, repo).toBe("# AGENTS.md\nRun the tests before you push.\n");
      }
    },
  );

  it("brings back only the run's branch, whatever refs the worker made (T3)", async () => {
    const attempt = await attacked("hostile-refs");
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    expect(pushed()).toBe("Change for #7");
    // The push updates the mirror's copy of the branch; nothing the worker named came across.
    expect(refs(MIRROR()).trim().split("\n")).toEqual([`refs/heads/${BRANCH}`, "refs/heads/main"]);
  });

  it.each([...CONFIG_ATTACKS, "all-hooks"])(
    "runs nothing the clone's git config or hooks name (%s)",
    async (attack) => {
      const attempt = await attacked(attack, "asked about");
      if (attack === "all-hooks") {
        expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
        expect(pushed()).toBe("Change for #7");
      } else {
        expect(attempt).toMatchObject({
          outcome: "failed",
          pr: null,
          reason: "couldn't open its PR: its clone's git config was changed",
        });
      }
    },
  );

  it.each([
    ["gitfile", "its clone's .git was replaced"],
    ["redirect-commondir", "its clone has .git/commondir"],
  ])("refuses a clone whose git folder points elsewhere (%s)", refused);

  it.each([
    ["fifo-object", "objects/"],
    ["devzero-object", "objects/"],
    ["symlink-ref", "refs/heads/istack/7/claude-code/1"],
  ])(
    "refuses, before any git reads it, a FIFO or a link in the clone's git folder (%s)",
    async (attack, where) => {
      const started = Date.now();
      const attempt = await attacked(attack, "asked about");
      expect(attempt).toMatchObject({ outcome: "failed", pr: null });
      expect(attempt.reason).toMatch(
        /^couldn't open its PR: its clone's \.git holds a link or special file \((.+)\)$/,
      );
      expect(attempt.reason).toContain(`(${where}`);
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(pushed()).toBe("");
    },
  );

  it.each(["dotgit-tree", "bad-gitmodules"])(
    "refuses objects git's fsck refuses (%s)",
    async (attack) => {
      const attempt = await attacked(attack, "asked about");
      expect(attempt).toMatchObject({ outcome: "failed", pr: null });
      expect(attempt.reason).toMatch(
        /^couldn't open its PR: git fetch failed: .*(dotgit|gitmodules)/i,
      );
      expect(pushed()).toBe("");
    },
  );

  it("pushes the branch and body as they were when the run ended, whatever a daemon it left changes after (T10)", async () => {
    const attempt = await attacked("daemon", "either");
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const log = await readFile(attempt.log, "utf8");
    const snap = /^snapshot: ([0-9a-f]{40})$/m.exec(log)?.[1];
    expect(String(execFileSync("git", ["-C", w.origin, "rev-parse", BRANCH])).trim()).toBe(snap);
    // The daemon is dead: the sweep killed what held the clone open.
    const pid = Number(await readFile(join(w.evil, "daemon.pid"), "utf8"));
    expect(isAlive(pid)).toBe(false);
    expect(log).toMatch(/^killed \d+ process\(es\) it left running$/m);
    const body = await readFile(attempt.log.replace(/\.log$/, ".pr-body.md"), "utf8");
    expect(body).toMatch(/^(The fake's change for issue 7\.|rewritten late \d+)\n\nCloses #7\n$/);
  });

  it("pushes a whole body when the sweep kills the daemon midway through rewriting it (T10)", async () => {
    const attempt = await attacked("daemon-mid-write", "asked about");
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const pid = Number(await readFile(join(w.evil, "daemon.pid"), "utf8"));
    expect(isAlive(pid)).toBe(false);
    const body = await readFile(attempt.log.replace(/\.log$/, ".pr-body.md"), "utf8");
    expect(body).toBe("rewritten late 1\n\nCloses #7\n");
  });

  it.each<[string, string, "gone"?]>([
    ["secret", "its commits hold what looks like a secret: a GitHub token in leak.txt"],
    ["secret-removed", "its commits hold what looks like a secret: a GitHub token in leak.txt"],
    ["secret-binary", "its commits hold what looks like a secret: a GitHub token in leak.bin"],
    [
      "secret-message",
      "its commits hold what looks like a secret: a GitHub token in a commit message",
    ],
    [
      "secret-env-unicode",
      "its commits hold what looks like a secret: a credentials file, dé/.env",
    ],
    ["secret-filename", "its commits hold what looks like a secret: a GitHub token in a file name"],
    ["orphan-merge", "its branch has a merge"],
    // Its commits hold none, so they are saved in the mirror and its copy can go.
    [
      "secret-title",
      "its PR's title or body holds what looks like a secret: a GitHub token",
      "gone",
    ],
  ])(
    "refuses to push what looks like a secret, in any commit, message or the PR (T12: %s)",
    refused,
  );

  it("never kills a process outside the run through a link it put in place of its temp folder", async () => {
    // A process of the user's, working in a folder the worker links its temp folder to.
    const bystander = spawn("sleep", ["120"], { cwd: w.evil, stdio: "ignore" });
    try {
      const attempt = await attacked("symlink-temp");
      expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
      expect(isAlive(bystander.pid as number)).toBe(true);
      expect(await readdir(w.evil)).toEqual([]); // removing the run's files left the folder alone
    } finally {
      bystander.kill("SIGKILL");
    }
  });

  it("never forces a push over a branch that moved on GitHub", async () => {
    const git = (...args: string[]) =>
      String(execFileSync("git", ["-C", w.checkout, ...args])).trim();
    const me = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
    const other = git(...me, "commit-tree", "HEAD^{tree}", "-m", "someone else's");
    git("push", "-q", "origin", `${other}:refs/heads/${BRANCH}`);
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "failed", pr: null });
    expect(attempt.reason).toMatch(/^couldn't open its PR: git push failed: .*rejected/s);
    expect(String(execFileSync("git", ["-C", w.origin, "rev-parse", BRANCH])).trim()).toBe(other);
    expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
  });

  it("pushes to the branch by its full ref, even with a tag of the same name on GitHub", async () => {
    const git = (...args: string[]) =>
      String(execFileSync("git", ["-C", w.checkout, ...args])).trim();
    git("push", "-q", "origin", `main:refs/tags/${BRANCH}`);
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    expect(pushed()).toBe("Change for #7");
    expect(
      String(execFileSync("git", ["-C", w.origin, "rev-parse", `refs/tags/${BRANCH}`])).trim(),
    ).toBe(main());
  });

  it.each([
    ["symlink-body", "pr-body.md is a symlink"],
    ["hardlink-body", "pr-body.md has other links to it"],
    ["devzero-title", "pr-title.txt is a symlink"],
    ["fifo-title", "pr-title.txt is not a regular file"],
    ["big-body", "pr-body.md is over 65536 bytes"],
    ["big-title", "pr-title.txt is over 1024 bytes"],
  ] as const)(
    "opens no PR from an outbox file that isn't a small regular file (%s)",
    async (attack, why) => {
      await w.plan({ 7: [attack] });
      await approve(7);
      const attempt = await runToEnd(7);
      expect(attempt).toMatchObject({
        outcome: "failed",
        pr: null,
        reason: `couldn't open its PR: ${why}`,
      });
      expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
      expect(refs(w.origin).trim()).toBe("refs/heads/main");
    },
  );

  it("writes the body it sends outside the outbox, never through a link the worker left there", async () => {
    await w.plan({ 7: ["symlink-sent"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    const outboxDir = join(file("runs"), "owner", "repo", "issue-7-1.out.taken");
    expect(await readFile(join(outboxDir, "victim.txt"), "utf8")).toBe("the victim's own text\n");
    const sent = await readFile(attempt.log.replace(/\.log$/, ".pr-body.md"), "utf8");
    expect(sent).toMatch(/The fake's change for issue 7\.\n\nCloses #7\n$/);
  });

  it.each([
    [{ number: 555, isCrossRepository: true, author: FAKE_LOGIN }, "a fork's"],
    [{ number: 556, isCrossRepository: false, author: "someone" }, "someone else's"],
  ])("takes no PR on the run's branch name but the engine's own (%o, %s)", async (pr) => {
    await writeFile(w.prsFile, JSON.stringify({ [BRANCH]: pr }));
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
    expect(ghCalls.some((args) => args[1] === "create")).toBe(true);
  });

  it("opens no PR for a run that asked for one but failed", async () => {
    await w.plan({ 7: ["fail-pr"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "failed", pr: null });
    expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
    expect(refs(w.origin).trim()).toBe("refs/heads/main");
  });

  it("opens no PR for a run that asked for one but was stopped", async () => {
    await w.plan({ 7: ["slow-pr"] });
    await runGoesQuiet();
    expect(stored(7).attempts).toMatchObject([{ outcome: "quiet", pr: null }]);
    expect(ghCalls.some((args) => args[1] === "create")).toBe(false);
    expect(refs(w.origin).trim()).toBe("refs/heads/main");
  });
});

describe("the PR body", () => {
  it("keeps references to other issues but drops their closing keywords, and closes its own", () => {
    const body = [
      "Fixes #12, closes owner/repo#13 and resolves https://github.com/owner/repo/issues/14.",
      "Closes other/repo#7, fixes: #7 here.",
    ].join("\n");
    expect(prBody(body, "owner/repo", 7)).toBe(
      "#12, owner/repo#13 and https://github.com/owner/repo/issues/14.\nother/repo#7, fixes: #7 here.\n",
    );
    expect(prBody("Fixes #12.", "owner/repo", 7)).toBe("#12.\n\nCloses #7\n");
  });

  it.each([
    ["two of them", "Fixes fixes #12.", "#12."],
    ["three, over two lines", "Closes: resolved\nfixes owner/repo#12.", "owner/repo#12."],
    [
      "three, of a web address",
      "Fix fix fix https://github.com/owner/repo/issues/12.",
      "https://github.com/owner/repo/issues/12.",
    ],
    ["9,000", `${"fixes ".repeat(9_000)}#12.`, "#12."],
  ])("closes no other issue with keywords in a row: %s", (_, body, wanted) => {
    expect(prBody(body, "owner/repo", 7)).toBe(`${wanted}\n\nCloses #7\n`);
    const own = "It closes, or fixes closes #7.";
    expect(prBody(`${body} ${own}`, "owner/repo", 7)).toBe(`${wanted} ${own}\n`);
  });
});

describe("the engine's own facts", () => {
  it("asks gh for its login again after gh couldn't say", async () => {
    let calls = 0;
    const gh = async () => {
      calls += 1;
      if (calls === 1) throw new Error("gh is offline");
      return "istack-bot\n";
    };
    const fresh = new Runner({ ...runner.deps, gh });
    expect(await fresh.login()).toBeNull();
    expect(await fresh.login()).toBe("istack-bot");
    expect(await fresh.login()).toBe("istack-bot");
    expect(calls).toBe(2);
  });

  it("records process start times in UTC, whatever the engine's time zone", async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "Pacific/Kiritimati"; // UTC+14: never the same clock time as UTC
      const there = await processStart(process.pid);
      process.env.TZ = "UTC";
      expect(there).toBe(await processStart(process.pid));
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
