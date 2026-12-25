// A run whose cost can't be learned counts under the daily money limit at what its agent says it cost, else at
// what was last seen of it as it went. In startsWorld the limit is $200.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cantDoWorld,
  ends,
  HANGS,
  KEY,
  OUT_OF_MONEY,
  WORK,
} from "../../test-support/cant-do-world.ts";
import { issue } from "../../test-support/github-fake.ts";
import { asLeftByADeadEngine } from "../../test-support/one-owner-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, runWorld } from "../../test-support/worker-fake.ts";
import { type Attempt, UNDO_MS } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import type { WorkerRun } from "../src/conductor/worker.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { loadPrices } from "../src/ledger/prices.ts";

const NO_PRICE = "no price for claude-haiku-5-5";

let w: StartsWorld;
beforeEach(async () => {
  w = await startsWorld(...[7, 8, 9].map((number) => issue(number, DOCS_TICKET)));
});
afterEach(() => w.close());

/** Each run from now on is the world's own, but for what `over` changes of it. */
function runsWith(over: Partial<WorkerRun>, { deps } = w.runner) {
  const [held] = deps.adapters ?? [];
  if (!held) throw new Error("no adapter");
  const run: typeof held.run = (context) => ({ ...held.run(context), ...over });
  Object.assign(deps, { adapters: [{ ...held, run }] });
}

const usage = () => Promise.reject(new Error(NO_PRICE));

const start = async (number: number) => {
  const { status } = await w.approve(number);
  w.pass(UNDO_MS);
  await w.poll();
  expect(status).toBe(200);
};

/** #7 has cost $175 today, so #9 waits once #8 has cost $25. */
async function spent175() {
  await start(7);
  await w.end(7);
  w.inStore((store) => store.setAttemptUsd({ repo: "owner/repo", number: 7, attempt: 1 }, 175));
}

const cost = (number: number) => w.attempts(number)[0]?.usd;
const log = (number: number) => readFile(w.attempts(number)[0]?.log ?? "", "utf8");

describe("a run whose cost can't be learned", () => {
  it("counts at what was last seen of it, so the next ticket still waits", async () => {
    await spent175();
    runsWith({ usage });
    await start(8);
    w.runs.at(-1)?.context.spent(25);
    await w.end(8);
    expect(cost(8)).toBe(25);
    expect(await log(8)).toContain(
      `no ledger row: ${NO_PRICE}; it counts at $25.00, what was last seen of it`,
    );
    expect(await readLedger(w.file("ledger.jsonl"))).toHaveLength(1); // #7's
    await start(9);
    expect(w.attempts(9)).toEqual([]);
    expect((await w.shown(9)).start).toMatchObject({ state: "daily_limit" });
  });

  it("counts at what its agent says it cost, when it says so", async () => {
    await spent175();
    runsWith({ usage, outcome: () => ({ denied: [], usd: 0.42 }) });
    await start(8);
    await w.end(8);
    expect(cost(8)).toBe(0.42);
    await start(9);
    expect(w.attempts(9)).toHaveLength(1);
  });

  it("cost nothing when its agent never started", async () => {
    const start8 = async () => {
      throw new Error("no claude on this Mac");
    };
    runsWith({ usage, start: start8 });
    await start(8);
    expect(w.attempts(8)[0]).toMatchObject({ outcome: "unstarted", usd: 0 });
  });

  it("counts at what was last seen until its cost is known, also while that is being read", async () => {
    let reading = () => {};
    const asked = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const read = Promise.withResolvers<never>();
    runsWith({
      usage: () => {
        reading();
        return read.promise;
      },
    });
    await start(8);
    w.runs[0]?.context.spent(15);
    w.runs[0]?.end();
    await asked;
    const held = w.inStore((store) => store.spentSince("2000-01-01"));
    read.reject(new Error(NO_PRICE));
    await w.end(8);
    expect(held).toBe(15);
  });

  it.each([
    ["had its agent going", 4242, 3],
    ["was still being set up", null, 0],
  ])("left by an engine that is gone: one that %s", async (_what, pid, usd) => {
    await start(8);
    const { runner } = w.newEngine();
    runsWith({ usage }, runner);
    w.inStore((s) => s.setAttemptUsd({ repo: "owner/repo", number: 8, attempt: 1 }, usd));
    asLeftByADeadEngine(runner.deps.storeFile, 1);
    expect(await runner.recover([{ ...(w.attempts(8)[0] as Attempt), pid }])).toBe(1);
    expect(w.attempts(8)[0]).toMatchObject({ outcome: "orphaned", usd });
  });
});

it("Claude Code's own total is what a run costs whose model has no price", async () => {
  const c = await runWorld();
  const { isolation } = w.runner.deps;
  Object.assign(w.runner.deps, {
    ...{ adapters: [claudeCode], env: c.env, claudeProjects: c.claudeProjects },
    isolation: { ...isolation, remote: () => c.origin },
    prices: async () => ({ source: "", checked: "", models: {} }),
  });
  await start(8);
  await w.runner.idle();
  expect(w.attempts(8)[0]).toMatchObject({ usd: 0.03 });
  expect(await log(8)).toContain("it counts at $0.03, what its agent says it cost");
});

// Real git, the real Claude Code adapter, and a pretend `claude` that leaves no transcript to price.
describe("a run that hands in no PR, its work saved", () => {
  const PRICES = join(import.meta.dirname, "..", "..", ".istack", "prices.yaml");
  /** What it is seen to use, for $0.60. */
  const usage = { input_tokens: 0, output_tokens: 30_000 };
  const message = { id: "m1", model: "claude-opus-5-5", content: [], usage };
  const SAID = `echo '${JSON.stringify({ type: "assistant", message })}'\n`;
  const PROBLEM = 'echo "It names no page." > "$box/ticket-problem.md"\n';
  const wellFor = (total_cost_usd: number) =>
    ends({ subtype: "success", is_error: false, result: "done", total_cost_usd });
  const cutOff = {
    ...{ subtype: "success", is_error: true, terminal_reason: "api_error" },
    ...{ api_error_status: 529, result: "Overloaded" },
  };

  it.each([
    ["says it couldn't do this", `${PROBLEM}${ends()}`, "ticket_problem", 0.6],
    [
      "says it couldn't do this, and what it cost",
      `${PROBLEM}${wellFor(0.42)}`,
      "ticket_problem",
      0.42,
    ],
    ["is out of money by its own count", OUT_OF_MONEY, "killed", 0.6],
    ["is cut short by Claude's API", `${ends(cutOff)}exit 1\n`, "outside", 0.6],
    [
      "is cut short, and says what it cost",
      ends({ ...cutOff, total_cost_usd: 0.42 }),
      "outside",
      0.42,
    ],
    ["crashes", "kill -KILL $$\n", "killed", 0.6],
    ["is stopped by the user", HANGS, "stopped", 0.6],
  ])("counts all the same when it %s", async (_how, script, outcome, usd) => {
    const x = await cantDoWorld();
    try {
      Object.assign(x.runner.deps, { prices: () => loadPrices(PRICES) });
      await x.start(`${SAID}${WORK}${script}`);
      if (script === HANGS) {
        await vi.waitFor(() => expect(existsSync(x.file("hanging"))).toBe(true), 20_000);
        await x.runner.stopRun(KEY);
      }
      await x.runner.idle();
      expect(x.attempts()).toMatchObject([{ outcome, usd }]);
      expect(x.saved()).toContain("committed.txt");
      expect(x.read((store) => store.spentSince("2000"))).toBe(usd);
    } finally {
      await x.close();
    }
  });
});
