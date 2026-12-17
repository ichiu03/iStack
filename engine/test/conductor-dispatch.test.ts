// Dispatch and supervision: an approved ticket runs a (fake) headless claude in its own worktree,
// with exactly the allowed list, a log, a ledger row, budgets that hold, and two failures back to
// the user. The fake claude (test-support/fake-claude.ts) never calls a model.
import { readFile, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, type FakeWorld, issue, world } from "../../test-support/github-fake.ts";
import {
  DOCS_TICKET,
  fakeRunGh,
  REGISTRY,
  type RunWorld,
  runWorld,
} from "../../test-support/worker-fake.ts";
import { type ApprovalQueue, type Attempt, ROUTES, type Runs } from "../src/api.ts";
import { Runner } from "../src/conductor/run.ts";
import { openStore } from "../src/conductor/store.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { loadPrices } from "../src/ledger/prices.ts";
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
const timing = { minuteMs: 60_000, tickMs: 20, graceMs: 300 };
const file = (name: string) => join(w.dir, name);

beforeEach(async () => {
  w = await runWorld();
  github = world(issue(7, DOCS), issue(8, FEATURE), issue(9, FEATURE));
  ghCalls = [];
  timing.minuteMs = 60_000;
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
    prices: () => loadPrices(join(ROOT, ".istack", "prices.yaml")),
    gh,
    // An engine started from a Claude Code session: the worker must not inherit its variables.
    env: { ...w.env, CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" },
    timing,
  });
  server = await startEngine({
    ...paths,
    port: 0,
    ticketsFile: file("conductor.db"),
    gh,
    repo: FAKE_REPO,
    build: "test-build",
    dispatch: { runner, places: { checkout: w.checkout, runsDir: file("runs") } },
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  runner.stopAll();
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
    };
  } finally {
    store.close();
  }
}

/** Dispatches the ticket and waits until its run has ended and been recorded. */
async function runToEnd(number: number): Promise<Attempt> {
  const started = await dispatch(number);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  await runner.idle();
  return stored(number).attempts.at(-1) as Attempt;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const BRANCH = "istack/7/claude-code/1";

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
  '{"permissions":{"blockReadsOutsideWorkingDirectories":true,"blockWritesOutsideWorkingDirectories":true,"disableBypassPermissionsMode":"disable"},"attribution":{"commit":"","pr":""}}',
  "--add-dir",
  expect.stringMatching(/\/runs\/owner\/repo\/issue-7-1\.out$/),
  "--model",
  "claude-opus-5-5",
  "--effort",
  "low",
  "--session-id",
  expect.stringMatching(/^[0-9a-f-]{36}$/),
  "--max-budget-usd",
  "15.00",
  "--allowedTools",
  "Edit(*)",
  "Write(*)",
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
  `Bash(git push -u origin ${BRANCH})`,
  `Bash(git push origin ${BRANCH})`,
  "Bash(gh pr create *)",
  "Bash(gh pr view *)",
  "Bash(gh issue view *)",
  "--disallowedTools",
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(gh api *)",
  "Bash(gh label *)",
  "Bash(gh issue edit *)",
  "Bash(gh issue comment *)",
  "Bash(gh pr edit *)",
  "Bash(gh pr merge *)",
  "Bash(gh pr comment *)",
  "Bash(gh pr create *--label*)",
  "Bash(gh pr create *-l *)",
  "Bash(node *-e *)",
  "Bash(node *--eval*)",
  "Bash(node *-p *)",
  "Bash(node *--print*)",
  "Bash(pnpm exec *)",
  "Bash(pnpm dlx *)",
  "Bash(pnpm publish *)",
];

describe(`POST ${ROUTES.conductorDispatch}`, () => {
  it("runs claude in a fresh worktree on its own branch, with the allowed list and a brief", async () => {
    await approve(7);
    const started = await dispatch(7);
    expect(started.body).toMatchObject({ attempt: 1, branch: BRANCH, outcome: "running" });
    expect(stored(7).state).toBe("running");
    await runner.idle();
    const [call, ...more] = await w.calls();
    expect(more).toEqual([]);
    expect(call?.cwd).toBe(join(w.checkout, ".worktrees", "issue-7-1"));
    expect(call?.branch).toBe(BRANCH);
    expect(call?.args).toEqual(FLAGS);
    expect(call?.args).not.toContain("--dangerously-skip-permissions");
    expect(call?.claudeEnv).toEqual([]);
    for (const part of [
      "# Ticket #7 of owner/repo: Issue 7",
      "Effort: low. Budget: 45 min and $10",
      "stopped at 67.5 min or $15.00",
      `\`git push -u origin ${BRANCH}\``,
      `--body-file "${join(file("runs"), "owner", "repo", "issue-7-1.out", "pr-body.md")}"`,
      "No AI attribution anywhere",
      "The body of issue 7.",
      "Run the tests before you push.",
    ]) {
      expect(call?.brief).toContain(part);
    }
  });

  it("streams the run to its log, records a ledger row from the transcript, and moves a PR to in_review", async () => {
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt).toMatchObject({ outcome: "pr", pr: 107, reason: null, usd: 0.012 });
    expect(stored(7).state).toBe("in_review");
    const log = await readFile(attempt.log, "utf8");
    expect(log).toContain("working on #7");
    expect(log).toContain(`> Bash gh pr create --head ${BRANCH}`);
    expect(log).toMatch(/ended: pr\n$/);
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
        models: ["claude-opus-5-5"],
        effort: ["low"],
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

  it("fails a run whose action was denied, reporting the denial, and routes a retry at high effort", async () => {
    await w.plan({ 7: ["denied"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt.outcome).toBe("failed");
    expect(attempt.reason).toBe(
      "it ended without opening a PR; denied: Bash curl -s https://example.com",
    );
    const log = await readFile(attempt.log, "utf8");
    expect(log).toContain("DENIED: Permission to use Bash has been denied");
    expect(log).toContain("DENIED: Bash curl -s https://example.com\nresult: success");
    const ticket = stored(7);
    expect(ticket).toMatchObject({ state: "awaiting_approval", route: { effort: "high" } });
    expect(ticket.route?.reason).toMatch(/^retry after attempt 1 failed: it ended without/);
    expect(ticket.route?.reason).toContain("effort high (retry)");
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

describe("budgets", () => {
  it("stops a run past its minutes × hard_multiplier, with its child processes", async () => {
    await w.plan({ 7: ["slow"] });
    await approve(7);
    expect((await dispatch(7)).status).toBe(200);
    // The worker and its child; node takes a while to start under a loaded test run.
    await expect.poll(async () => (await w.pids()).length, { timeout: 10_000 }).toBe(2);
    timing.minuteMs = 1; // 45 min × 1.5 is now 67.5 ms, long past
    await runner.idle();
    const attempt = stored(7).attempts[0];
    expect(attempt).toMatchObject({
      outcome: "killed",
      reason: "past its time budget, 45 min × 1.5",
    });
    const pids = await w.pids();
    await expect.poll(() => pids.filter(isAlive)).toEqual([]);
    expect(stored(7).state).toBe("awaiting_approval");
  });

  it("stops a run past its dollars × hard_multiplier", async () => {
    await w.plan({ 7: ["costly"] });
    await approve(7);
    const attempt = await runToEnd(7);
    expect(attempt.outcome).toBe("killed");
    expect(attempt.reason).toBe("past its dollar budget, $40.01 > $10 × 1.5");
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
    store.startAttempt({ ...spent, ...run, ...places });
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

  it("sends a ticket to the user after two failed attempts, labelling its issue", async () => {
    await w.plan({ 7: ["fail", "fail"] });
    await approve(7);
    expect((await runToEnd(7)).reason).toBe("the run ended in an error (error_during_execution)");
    expect(stored(7)).toMatchObject({ state: "awaiting_approval", route: { effort: "high" } });
    expect(ghCalls.some((call) => call[1] === "edit")).toBe(false);
    await approve(7);
    const second = await runToEnd(7);
    expect(second).toMatchObject({
      attempt: 2,
      branch: "istack/7/claude-code/2",
      outcome: "failed",
    });
    expect((await w.calls()).map((call) => call.args[call.args.indexOf("--effort") + 1])).toEqual([
      "low",
      "high",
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
    ]);
  });

  it("counts failures afresh once the user requeues the ticket", async () => {
    await w.plan({ 7: ["fail", "fail", "fail"] });
    await approve(7);
    await runToEnd(7);
    await approve(7);
    await runToEnd(7);
    await post(ROUTES.conductorRequeue, { repo: FAKE_REPO, number: 7 });
    await approve(7);
    await runToEnd(7);
    expect(stored(7).state).toBe("awaiting_approval");
  });
});

describe("a route pass", () => {
  it("sends back an approved ticket whose labels changed, and withdraws one whose issue closed", async () => {
    await approve(7, 8);
    github = world(
      { ...issue(7, DOCS), state: "CLOSED" },
      issue(8, [...FEATURE.slice(0, 2), "risk:high", "size:M"]),
    );
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    expect(stored(7)).toMatchObject({ state: "new", route: null });
    expect(stored(8)).toMatchObject({ state: "awaiting_approval", route: { effort: "high" } });
  });
});
