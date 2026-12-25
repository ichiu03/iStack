// The worker port (worker.ts): a second agent plugs in with an adapter and a registry entry, and
// the conductor routes, starts, budgets, stops and records its runs without a change of its own.
// The adapter here is a fake with its own "VM": no clone, no claude.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue, world } from "../../test-support/github-fake.ts";
import { asLeftByADeadEngine } from "../../test-support/one-owner-world.ts";
import * as runs from "../../test-support/worker-fake.ts";
import { type ApprovalQueue, type Attempt, ROUTES } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { Runner } from "../src/conductor/run.ts";
import { openStore } from "../src/conductor/store.ts";
import type { WorkerAdapter, WorkerContext, WorkerRun } from "../src/conductor/worker.ts";
import type { Gh } from "../src/gh.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { startEngine } from "../src/server.ts";

type Plan = "pr" | "hang" | "fail" | "no-vm" | "unbegun";

/** What the fake adapter was asked to do, run by run. */
interface Seen {
  started: WorkerContext[];
  stopped: number;
  discarded: number;
  /** Each `opened` the Runner passed to pr(). */
  opened: boolean[];
}

/** An agent with its own VM: it opens PR 4242 itself, at $1.50, as its plan for the run says. */
function fakeAdapter(plan: () => Plan, seen: Seen): WorkerAdapter {
  return {
    agent: "fake-agent",
    run(context): WorkerRun {
      let finish = () => {};
      const ended = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const what = plan();
      return {
        pid: undefined,
        async start() {
          if (what === "no-vm") throw new Error("no VM free");
          seen.started.push(context);
          context.log("fake: VM up, working");
          if (what === "unbegun") return { ended }; // its agent has yet to do anything that costs
          context.spent(1.5);
          if (what !== "hang") setTimeout(finish, 10);
          return { ended };
        },
        async recover() {},
        async stop() {
          seen.stopped += 1;
          finish();
        },
        kill() {},
        async settle() {},
        outcome: () =>
          what === "fail" ? { failure: "the VM crashed", denied: [] } : { denied: [] },
        // Any run the Runner says ended well gets PR 4242, whatever its plan.
        pr: async (opened) => {
          seen.opened.push(opened);
          return opened ? 4242 : null;
        },
        async discard() {
          seen.discarded += 1;
          return null;
        },
        usage: async () => ({
          models: ["fake-1"],
          effort: [],
          tokens: { input: 1, output: 1, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 },
          usd: 1.5,
          sessions: ["vm-1"],
        }),
      };
    },
  };
}

/** The repo's registry plus the fake agent, which a first rule sends docs tickets. */
async function registryWithFake(file: string): Promise<void> {
  const text = (await readFile(runs.REGISTRY, "utf8"))
    .replace(
      "agents:\n",
      "agents:\n  fake-agent:\n    enabled: true\n    models:\n      default: fake-1\n    strengths: [docs]\n    concurrency: 1\n",
    )
    .replace(
      "routing:\n",
      "routing:\n  - name: docs-to-fake\n    match: {type: docs}\n    agent: fake-agent\n    model: default\n    fallback: {agent: claude-code, model: default}\n",
    );
  await writeFile(file, text);
}

let w: runs.RunWorld;
let engine: Awaited<ReturnType<typeof startEngine>>;
let runner: Runner;
let plan: Plan;
let seen: Seen;
let prDiff: string | Error;
let prBody: string | Error;
const timing = { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 5_000 };
const file = (name: string) => join(w.dir, name);

/** The engine and its runner, with the fake agent's adapter beside Claude Code's. */
async function startWithFake() {
  const github = runs.fakeRunGh(() => world(issue(7, runs.DOCS_TICKET)), w.prsFile, []);
  // GitHub's view of the fake's PR 4242: its diff (prDiff) and body (prBody); an Error fails.
  const gh: Gh = async (args) => {
    const [noun, verb, number] = args;
    if (noun !== "pr" || number !== "4242") return github(args);
    expect(args.slice(-2)).toEqual(["-R", FAKE_REPO]);
    const shown = { diff: prDiff, view: prBody }[verb ?? ""];
    if (shown instanceof Error) throw shown;
    if (shown !== undefined) return shown;
    return github(args);
  };
  const shared = {
    registryFile: file("agents.yaml"),
    settingsFile: file("settings"),
    ledgerFile: file("ledger.jsonl"),
    gh,
  };
  runner = new Runner({
    ...shared,
    adapters: [claudeCode, fakeAdapter(() => plan, seen)],
    storeFile: file("conductor.db"),
    claudeProjects: w.claudeProjects,
    prices: async () => ({}) as never,
    env: w.env,
    isolation: { remote: () => w.origin, mirrorsDir: file("mirrors"), workDir: file("work") },
    sandbox: true,
    timing,
  });
  const places = { runsDir: file("runs"), workDir: file("work") };
  engine = await startEngine({
    ...shared,
    dispatch: { runner, places },
    ticketsFile: file("conductor.db"),
    repo: FAKE_REPO,
    port: 0,
    build: "test-build",
  });
}

beforeEach(async () => {
  w = await runs.runWorld();
  plan = "pr";
  seen = { started: [], stopped: 0, discarded: 0, opened: [] };
  prDiff = "+a clean change\n";
  prBody = "Closes #7\n";
  timing.minuteMs = 60_000;
  await registryWithFake(file("agents.yaml"));
  await startWithFake();
});

afterEach(async () => {
  await runner.stopAll();
  await runner.idle();
  await new Promise<void>((done) => engine.close(() => done()));
});

/** The engine's answer to a GET (no body) or a POST of `body`. */
async function call(path: string, body?: object) {
  const { port } = engine.address() as { port: number };
  const init = body && {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, body: await res.json() };
}

/** Syncs, routes and approves #7, then runs it (to its end, unless `wait` is false). */
async function runSeven({ wait = true } = {}): Promise<{
  attempt: Attempt;
  state: string | undefined;
}> {
  await call(ROUTES.conductorSync, {});
  await call(ROUTES.conductorRoute, {});
  const queue = (await call(ROUTES.conductorQueue)).body as ApprovalQueue;
  const waiting = queue.awaiting_approval.find((t) => t.number === 7);
  expect(waiting?.route?.agent).toBe("fake-agent");
  const version = waiting?.version;
  expect(
    (await call(ROUTES.conductorApprove, { repo: FAKE_REPO, number: 7, version })).status,
  ).toBe(200);
  const started = await call(ROUTES.conductorDispatch, { repo: FAKE_REPO, number: 7 });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  if (wait) await runner.idle();
  const store = openStore(file("conductor.db"));
  try {
    return {
      attempt: store.attempts(FAKE_REPO, 7).at(-1) as Attempt,
      state: store.routedTicket(FAKE_REPO, 7)?.state,
    };
  } finally {
    store.close();
  }
}

describe("a second agent through the worker port", { timeout: 60_000 }, () => {
  it("is routed to, runs in its own VM, and its PR and cost are recorded", async () => {
    const { attempt, state } = await runSeven();
    expect(state).toBe("in_review");
    expect(attempt).toMatchObject({
      agent: "fake-agent",
      model: "fake-1",
      branch: "istack/7/fake-agent/1",
      outcome: "pr",
      pr: 4242,
      usd: 1.5,
    });
    expect(seen.started).toHaveLength(1);
    expect(seen.started[0]?.title).toBe("Issue 7");
    expect(seen.started[0]?.body).toBe("The body of issue 7.");
    expect(seen.discarded).toBe(1);
    // No clone and no claude: isolation is the adapter's, and this one brings its own.
    expect(existsSync(attempt.worktree)).toBe(false);
    expect(existsSync(file("mirrors"))).toBe(false);
    expect(await w.calls()).toEqual([]);
    const log = await readFile(attempt.log, "utf8");
    expect(log).toContain("fake: VM up, working");
    expect(log).toContain("ended: pr");
    const [row] = await readLedger(file("ledger.jsonl"));
    expect(row).toMatchObject({ agent: "fake-agent", pr: 4242, usd: 1.5, models: ["fake-1"] });
  });

  it("is stopped through its adapter past its time budget", async () => {
    plan = "hang";
    timing.minuteMs = 0.001;
    const { attempt, state } = await runSeven();
    expect(seen.stopped).toBe(1);
    expect(attempt.outcome).toBe("killed");
    expect(attempt.reason).toBe("past its time budget, 45 min × 1.5");
    expect(state).toBe("approved"); // the next try, by itself
  });

  it("fails with the reason its adapter gives, and opens no PR", async () => {
    plan = "fail";
    const { attempt } = await runSeven();
    expect(attempt).toMatchObject({ outcome: "failed", reason: "the VM crashed", pr: null });
    expect(seen.opened).toEqual([false]);
  });

  it("fails a run whose PR's diff holds a secret, whichever adapter opened it", async () => {
    prDiff = `+const token = "ghp_${"a".repeat(36)}";\n`;
    const { attempt, state } = await runSeven();
    expect(seen.opened).toEqual([true]);
    expect(attempt).toMatchObject({
      outcome: "failed",
      pr: null,
      reason: "its PR #4242 holds what looks like a secret: a GitHub token",
    });
    expect(state).toBe("awaiting_approval");
  });

  it.each(["diff", "body"])(
    "ends a run whose PR's %s gh can't show, so an unscanned PR never reaches review",
    async (part) => {
      const failure = new Error("HTTP 502: Bad Gateway");
      if (part === "diff") prDiff = failure;
      else prBody = failure;
      const { attempt, state } = await runSeven();
      expect([attempt.outcome, attempt.pr, state]).toEqual(["outside", null, "approved"]);
      expect(attempt.reason).toBe("couldn't check its PR #4242 for secrets: HTTP 502: Bad Gateway");
    },
  );

  it("cleans up a run an engine left behind even when its agent has no adapter now", async () => {
    plan = "unbegun";
    await runSeven({ wait: false });
    const [left] = runner.openAttempts();
    expect(left?.agent).toBe("fake-agent");
    const attempt = left as Attempt;
    // A clone that git had only just begun, by an agent that hadn't: one that had, or a file in it, and it
    // would stay, as there may be work in it.
    expect(attempt).toMatchObject({ pid: null, usd: 0 });
    await mkdir(join(attempt.worktree, ".git"), { recursive: true });
    await writeFile(join(attempt.worktree, ".git", "HEAD"), "ref: refs/heads/main\n");
    const without = new Runner({ ...runner.deps, adapters: [claudeCode] });
    // Its owner is gone: a pid that runs nothing.
    asLeftByADeadEngine(runner.deps.storeFile, 1);
    expect(await without.recover()).toBe(1);
    expect(existsSync(attempt.worktree)).toBe(false);
    expect(without.openAttempts()).toEqual([]);
  });

  it("is recorded unstarted when its adapter can't start it", async () => {
    plan = "no-vm";
    const { attempt } = await runSeven();
    expect(attempt).toMatchObject({ outcome: "unstarted", reason: "couldn't start: no VM free" });
    expect(seen.started).toEqual([]);
  });
});
