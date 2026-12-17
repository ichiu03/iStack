import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assistantLine,
  tempDir,
  usage,
  userLine,
  writeTranscript,
} from "../../test-support/ledger-fixtures.ts";
import { claudeCodeReader } from "../src/ledger/claude-code.ts";
import { foldAttempts, readLedger } from "../src/ledger/ledger.ts";
import { parsePrices } from "../src/ledger/prices.ts";
import { type Gh, markOutcome, recordAttempt } from "../src/ledger/record.ts";

const BRANCH = "istack/9/claude-code/1";
const NOW = new Date("2026-12-17T12:00:00.000Z");
const PRICES = parsePrices(`source: https://example.com/pricing
checked: 2026-12-16
models:
  claude-opus-5-5:
    input: 4
    output: 20
    cache_write_5m: 5
    cache_write_1h: 8
    cache_read: 0.2
`);

const REPO = "owner/repo";

/**
 * A fake `gh` that answers the two queries record makes, for PR 12 closing issue 9. Like the
 * conductor's, it refuses any call that doesn't end `-R owner/repo`.
 */
const fakeGh: Gh = async (args) => {
  if (args.slice(-2).join(" ") !== `-R ${REPO}`) {
    throw new Error(`gh call without -R ${REPO} last: gh ${args.join(" ")}`);
  }
  const query = args.slice(0, 3).join(" ");
  if (query === "pr view 12") {
    return JSON.stringify({
      headRefName: BRANCH,
      state: "MERGED",
      closingIssuesReferences: [{ number: 9 }],
    });
  }
  if (query === "issue view 9") {
    return JSON.stringify({
      labels: [
        { name: "type:feature" },
        { name: "risk:low" },
        { name: "status:triage" },
        { name: "size:M" },
      ],
    });
  }
  throw new Error(`unexpected gh call: ${args.join(" ")}`);
};

async function setup(lines?: string[]) {
  const dir = await tempDir();
  const projects = join(dir, "projects");
  await writeTranscript(
    projects,
    "s1",
    lines ?? [
      userLine({ ts: "2026-12-16T10:00:00Z", branch: BRANCH }),
      assistantLine({
        id: "m1",
        ts: "2026-12-16T10:00:05Z",
        branch: BRANCH,
        usage: usage(1000, 2000, 0, 0, 0),
      }),
      assistantLine({
        id: "m1",
        ts: "2026-12-16T10:00:06Z",
        branch: BRANCH,
        usage: usage(1000, 2000, 0, 0, 0),
      }),
      assistantLine({
        id: "m2",
        ts: "2026-12-16T10:20:00Z",
        branch: BRANCH,
        usage: usage(0, 0, 1_000_000, 0, 1_000_000),
      }),
    ],
  );
  const ledger = join(dir, "ledger.jsonl");
  const deps = {
    gh: fakeGh,
    repo: REPO,
    reader: claudeCodeReader(projects),
    prices: PRICES,
    ledger,
    now: () => NOW,
  };
  return { ledger, deps };
}

describe("ledger record", () => {
  it("appends one row for the PR's attempt, from its transcripts and gh", async () => {
    const { ledger, deps } = await setup();
    await recordAttempt({ pr: 12 }, deps);
    expect(await readLedger(ledger)).toEqual([
      {
        v: 1,
        kind: "attempt",
        recorded_at: NOW.toISOString(),
        ticket: 9,
        pr: 12,
        type: "feature",
        risk: "low",
        size: "M",
        agent: "claude-code",
        models: ["claude-opus-5-5"],
        effort: ["high"],
        tokens: {
          input: 1000,
          output: 2000,
          cache_read: 1_000_000,
          cache_write_5m: 0,
          cache_write_1h: 1_000_000,
        },
        usd: 8.244, // 1000 in at $4, 2000 out at $20, 1M read at $0.20, 1M 1h writes at $8
        started_at: "2026-12-16T10:00:00.000Z",
        ended_at: "2026-12-16T10:20:00.000Z",
        wall_clock_s: 1200,
        outcome: "merged",
        review_minutes: null,
        sessions: ["s1"],
      },
    ]);
  });

  it("stores the user's review minutes when given", async () => {
    const { ledger, deps } = await setup();
    await recordAttempt({ pr: 12, reviewMinutes: 7.5 }, deps);
    expect((await readLedger(ledger))[0]).toMatchObject({ review_minutes: 7.5 });
  });

  it("never writes a zero-token row: no matching transcript entries makes it fail", async () => {
    const { ledger, deps } = await setup([
      assistantLine({ id: "m1", ts: "2026-12-16T10:00:05Z", usage: usage(1, 1, 0, 0, 0) }),
    ]);
    await expect(recordAttempt({ pr: 12 }, deps)).rejects.toThrow(/--transcript/);
    await expect(readFile(ledger)).rejects.toThrow(/ENOENT/);
  });

  it("fails and names a model the price table doesn't have, writing nothing", async () => {
    const { ledger, deps } = await setup([
      assistantLine({
        id: "m1",
        ts: "2026-12-16T10:00:05Z",
        branch: BRANCH,
        model: "claude-new-9",
        usage: usage(1, 1, 0, 0, 0),
      }),
    ]);
    await expect(recordAttempt({ pr: 12 }, deps)).rejects.toThrow(/claude-new-9/);
    await expect(readFile(ledger)).rejects.toThrow(/ENOENT/);
  });
});

describe("ledger mark", () => {
  it("appends an outcome line, and the latest outcome is the attempt's outcome", async () => {
    const { ledger, deps } = await setup();
    await recordAttempt({ pr: 12 }, deps);
    await markOutcome(12, "reverted", deps);
    const lines = await readLedger(ledger);
    expect(lines[1]).toEqual({
      v: 1,
      kind: "outcome",
      recorded_at: NOW.toISOString(),
      pr: 12,
      outcome: "reverted",
    });
    expect(foldAttempts(lines)[0]?.outcome).toBe("reverted");
    await markOutcome(12, "merged", deps);
    expect(foldAttempts(await readLedger(ledger))[0]?.outcome).toBe("merged");
  });

  it("refuses to mark a PR the ledger has no attempt for", async () => {
    const { ledger, deps } = await setup();
    await expect(markOutcome(99, "reverted", deps)).rejects.toThrow(/PR 99/);
    await expect(readFile(ledger)).rejects.toThrow(/ENOENT/);
  });
});
