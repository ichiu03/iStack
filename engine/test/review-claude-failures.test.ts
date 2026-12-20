// How the Claude reviewer fails, with a `claude` that is a small script: what each failure says it
// cost, whether it would happen to the next review too, and that its process is named and stopped.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewInput } from "../../test-support/review-fixtures.ts";
import { processStart } from "../src/conductor/run.ts";
import { claudeReviewer } from "../src/review/claude.ts";
import { tryReview } from "../src/review/port.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-claude-failures-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A reviewer whose claude runs this shell script, once it has read its brief. */
async function claude(script: string, read = "cat > /dev/null") {
  const command = join(dir, "claude");
  await writeFile(command, `#!/bin/sh\n${read}\n${script}\n`, { mode: 0o755 });
  return claudeReviewer({ command });
}

const input = async (over: object = {}) => {
  const made = await reviewInput(over);
  return { ...made, pr: { ...made.pr, clone: dir } };
};
const said = (result: object) => `echo '${JSON.stringify({ type: "result", ...result })}'`;

describe("a claude that fails", () => {
  it.each<[string, string, { broken: boolean; costUsd: number | null }]>([
    [
      "signed out",
      said({ subtype: "success", is_error: true, result: "Please run /login", total_cost_usd: 0 }),
      { broken: true, costUsd: 0 },
    ],
    ["exits with no result", "echo 'no such model' >&2; exit 1", { broken: true, costUsd: null }],
    [
      "past this review's budget",
      said({ subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 5.1 }),
      { broken: false, costUsd: 5.1 },
    ],
    [
      "gives an answer off the schema",
      said({ subtype: "success", is_error: false, structured_output: {}, total_cost_usd: 1 }),
      { broken: false, costUsd: 1 },
    ],
  ])("%s", async (_name, script, { broken, costUsd }) => {
    const tried = await tryReview(await claude(script), await input());
    expect(tried).toMatchObject({ broken, result: { verdict: "error", costUsd } });
  });

  it("ends before it has read its brief: a failure like any other", async () => {
    const { pr, ...rest } = await input();
    const long = { ...rest, pr: { ...pr, baseRef: "b".repeat(1_000_000) } }; // more than a pipe holds
    const tried = await tryReview(await claude("echo 'signed out' >&2; exit 1", ""), long);
    expect(tried).toMatchObject({ broken: true, result: { verdict: "error" } });
    expect(tried.result.summary).toContain("signed out");
  });

  it("isn't there: it cost nothing", async () => {
    const tried = await tryReview(claudeReviewer({ command: join(dir, "none") }), await input());
    expect(tried).toMatchObject({ broken: true, result: { verdict: "error", costUsd: 0 } });
  });

  it.each<[string, { minutes: number; stop: boolean }]>([
    ["stopped by the engine", { minutes: 5, stop: true }],
    ["past its minutes", { minutes: 0.01, stop: false }],
  ])(
    "%s: killed, its cost unknown, and the reviewer not to blame",
    async (_name, { minutes, stop }) => {
      const abort = new AbortController();
      let pid = 0;
      const tried = await tryReview(
        await claude("sleep 60"),
        await input({ signal: abort.signal, budget: { minutes, usd: 5 } }),
        {
          started: (named) => {
            pid = named;
            if (stop) abort.abort();
          },
        },
      );
      expect(tried).toMatchObject({ broken: false, result: { verdict: "error", costUsd: null } });
      expect(pid).toBeGreaterThan(0);
      expect(await processStart(pid)).toBeNull();
    },
  );
});
