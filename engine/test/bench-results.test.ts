import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attemptResult } from "../../test-support/bench-fixtures.ts";
import {
  assistantLine,
  tempDir,
  usage,
  userLine,
  writeTranscript,
} from "../../test-support/ledger-fixtures.ts";
import {
  foldResults,
  measureAttempt,
  type ReviewResult,
  readResults,
} from "../src/bench/results.ts";
import { claudeCodeReader } from "../src/ledger/claude-code.ts";
import { appendLine } from "../src/ledger/ledger.ts";
import { parsePrices } from "../src/ledger/prices.ts";

async function resultsFile(lines: object[]): Promise<string> {
  const file = join(await tempDir(), "results.jsonl");
  await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return file;
}

const review = (over: Partial<ReviewResult> = {}): ReviewResult => ({
  v: 1,
  kind: "review",
  recorded_at: "2026-12-17T01:00:00.000Z",
  case: "g01",
  arm: "istack",
  repeat: 1,
  attempt: 1,
  minutes: 4.5,
  verdict: "ship",
  ...over,
});

describe("benchmark results file", () => {
  it("reads attempt lines back as written, and a missing file as none", async () => {
    const lines = [attemptResult(), attemptResult({ arm: "control", hidden_tests: "fail" })];
    expect(await readResults(await resultsFile(lines))).toEqual(lines);
    expect(await readResults(join(await tempDir(), "none.jsonl"))).toEqual([]);
  });

  it("refuses a line whose resolved flag disagrees with its checks, naming the line", async () => {
    const wrong = { ...attemptResult({ suite: "fail" }), resolved: true };
    const file = await resultsFile([attemptResult(), wrong]);
    await expect(readResults(file)).rejects.toThrow(/Results line 2: "resolved"/);
  });

  it("refuses an unknown arm, a missing field and an unknown schema version", async () => {
    const arm = await resultsFile([{ ...attemptResult(), arm: "codex" }]);
    await expect(readResults(arm)).rejects.toThrow(/line 1.*arm/);
    const { usd: _, ...noUsd } = attemptResult();
    await expect(readResults(await resultsFile([noUsd]))).rejects.toThrow(/line 1.*usd/);
    const v2 = await resultsFile([{ ...attemptResult(), v: 2 }]);
    await expect(readResults(v2)).rejects.toThrow(/line 1.*schema version 2/);
  });

  it("folds the latest review of each attempt into it, and ignores a review of no attempt", async () => {
    const file = await resultsFile([attemptResult(), attemptResult({ arm: "control" })]);
    await appendLine(file, review({ minutes: 9 }));
    await appendLine(file, review({ minutes: 3, verdict: "fix" }));
    await appendLine(file, review({ case: "g99" }));
    const [istack, control] = foldResults(await readResults(file));
    expect(istack).toMatchObject({ review_minutes: 3, user_verdict: "fix" });
    expect(control).toMatchObject({ review_minutes: null, user_verdict: null });
  });

  it("measures an attempt's dollars and tokens with the ledger's transcript reader, subagents included", async () => {
    const projects = await tempDir();
    const main = await writeTranscript(projects, "s1", [
      userLine({ ts: "2026-12-17T10:00:00Z" }),
      assistantLine({ id: "m1", ts: "2026-12-17T10:00:10Z", usage: usage(1000, 0, 0, 0, 0) }),
    ]);
    await writeTranscript(
      projects,
      "s1",
      [assistantLine({ id: "m2", ts: "2026-12-17T10:20:00Z", usage: usage(0, 1000, 0, 0, 0) })],
      "agent-1",
    );
    const prices = parsePrices(
      [
        "source: https://example.test/prices",
        "checked: 2026-12-17",
        "models:",
        "  claude-opus-5-5:",
        "    input: 4",
        "    output: 20",
        "    cache_read: 0.2",
        "    cache_write_5m: 5",
        "    cache_write_1h: 8",
      ].join("\n"),
    );
    const measured = await measureAttempt(claudeCodeReader(projects), prices, { transcript: main });
    expect(measured).toMatchObject({ usd: 0.024, wall_clock_s: 1200, sessions: ["s1"] });
    expect(measured.tokens).toMatchObject({ input: 1000, output: 1000 });
  });
});
