import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attemptRow, tempDir } from "../../test-support/ledger-fixtures.ts";
import {
  appendLine,
  foldAttempts,
  type LedgerLine,
  ledgerPath,
  readLedger,
} from "../src/ledger/ledger.ts";

/** A small seeded generator (mulberry32), so a failing case can be replayed. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * max);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  const maybe = <T>(value: T): T | null => (next() < 0.3 ? null : value);
  const text = () =>
    Array.from({ length: 1 + int(12) }, () => pick([...'abcxyz-_/:.019 é"\\'])).join("");
  const time = () => new Date(int(4e12)).toISOString();
  return { next, int, pick, maybe, text, time };
}

function randomLine(r: ReturnType<typeof random>): LedgerLine {
  const outcome = r.pick(["merged", "closed", "open", "reverted"] as const);
  if (r.next() < 0.3) {
    return { v: 1, kind: "outcome", recorded_at: r.time(), pr: r.int(1e6), outcome };
  }
  const count = () => r.int(Number.MAX_SAFE_INTEGER);
  return attemptRow({
    recorded_at: r.time(),
    ticket: r.maybe(r.int(1e6)),
    pr: r.int(1e6),
    type: r.maybe(r.text()),
    risk: r.maybe(r.text()),
    size: r.maybe(r.text()),
    agent: r.text(),
    models: Array.from({ length: r.int(3) }, r.text),
    effort: Array.from({ length: r.int(3) }, r.text),
    tokens: {
      input: count(),
      output: count(),
      cache_read: count(),
      cache_write_5m: count(),
      cache_write_1h: count(),
    },
    usd: r.next() * 1000,
    started_at: r.time(),
    ended_at: r.time(),
    wall_clock_s: r.int(1e7),
    outcome,
    review_minutes: r.maybe(r.next() * 600),
    sessions: Array.from({ length: r.int(3) }, r.text),
  });
}

describe("ledger file", () => {
  // Each case is a real append: four file-system calls, each a round trip through Node's thread
  // pool. About 0.2 s alone, but up to 4.2 s with other agents' tests running (load average 50-110
  // on 8 cores), close to Vitest's 5 s, so it gets 20 s.
  it("round-trips any valid row exactly through write and read (property, 500 cases)", {
    timeout: 20_000,
  }, async () => {
    const r = random(20261216);
    const file = join(await tempDir(), "ledger.jsonl");
    const written = Array.from({ length: 500 }, () => randomLine(r));
    for (const line of written) await appendLine(file, line);
    expect(await readLedger(file)).toEqual(written);
  });

  it("is append-only: each write adds one line and keeps the ones before", async () => {
    const file = join(await tempDir(), "nested", "ledger.jsonl");
    await appendLine(file, attemptRow({ pr: 1 }));
    const before = await readFile(file, "utf8");
    await appendLine(file, {
      v: 1,
      kind: "outcome",
      recorded_at: "2026-12-17T00:00:00.000Z",
      pr: 1,
      outcome: "reverted",
    });
    const after = await readFile(file, "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split("\n")).toHaveLength(2);
  });

  it("fails loudly on a malformed line, naming its number, and leaves the file alone", async () => {
    const file = join(await tempDir(), "ledger.jsonl");
    const content = `${JSON.stringify(attemptRow())}\n{"v":1,"kind":"attempt"\n`;
    await writeFile(file, content);
    await expect(readLedger(file)).rejects.toThrow(/line 2/);
    expect(await readFile(file, "utf8")).toBe(content);
  });

  it("fails loudly on a line with a field missing or of the wrong type", async () => {
    const file = join(await tempDir(), "ledger.jsonl");
    const { usd: _, ...noUsd } = attemptRow();
    await writeFile(file, `${JSON.stringify(noUsd)}\n`);
    await expect(readLedger(file)).rejects.toThrow(/line 1.*usd/);
    await writeFile(
      file,
      `${JSON.stringify(attemptRow())}\n${JSON.stringify(attemptRow({ pr: -1 }))}\n`,
    );
    await expect(readLedger(file)).rejects.toThrow(/line 2.*pr/);
  });

  it("fails loudly on a schema version it doesn't know", async () => {
    const file = join(await tempDir(), "ledger.jsonl");
    await writeFile(file, `${JSON.stringify({ ...attemptRow(), v: 2 })}\n`);
    await expect(readLedger(file)).rejects.toThrow(/line 1.*schema version 2/);
  });

  it("reads a ledger that doesn't exist yet as empty", async () => {
    expect(await readLedger(join(await tempDir(), "none.jsonl"))).toEqual([]);
  });

  it("folds outcome lines into their attempt, the latest outcome winning", () => {
    const at = "2026-12-17T00:00:00.000Z";
    const folded = foldAttempts([
      attemptRow({ pr: 1, outcome: "open" }),
      attemptRow({ pr: 2, outcome: "merged" }),
      { v: 1, kind: "outcome", recorded_at: at, pr: 1, outcome: "merged" },
      { v: 1, kind: "outcome", recorded_at: at, pr: 1, outcome: "reverted" },
    ]);
    expect(folded.map((a) => [a.pr, a.outcome])).toEqual([
      [1, "reverted"],
      [2, "merged"],
    ]);
  });

  it("lives at ~/.istack/ledger.jsonl unless ISTACK_LEDGER says otherwise", () => {
    expect(ledgerPath({})).toBe(join(homedir(), ".istack", "ledger.jsonl"));
    expect(ledgerPath({ ISTACK_LEDGER: "/x/l.jsonl" })).toBe("/x/l.jsonl");
  });
});
