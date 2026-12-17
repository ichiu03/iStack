// Builders for the ledger tests: Claude Code transcript lines and ledger rows. Transcripts are
// written into a temp "projects" folder laid out like ~/.claude/projects.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttemptRow } from "../engine/src/ledger/ledger.ts";

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "istack-test-"));
}

/** Usage as Claude Code writes it: cache writes split into 5-minute and 1-hour tokens. */
export function usage(
  input: number,
  output: number,
  read: number,
  write5m: number,
  write1h: number,
) {
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write5m + write1h,
    cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
  };
}

interface LineSpec {
  ts: string;
  branch?: string;
  session?: string;
}

export function userLine({ ts, branch = "HEAD", session = "s1" }: LineSpec): string {
  return JSON.stringify({
    type: "user",
    timestamp: ts,
    gitBranch: branch,
    sessionId: session,
    message: { role: "user", content: "secret prompt text" },
  });
}

export function assistantLine(
  spec: LineSpec & { id: string; model?: string; effort?: string; usage: object },
): string {
  const {
    ts,
    branch = "HEAD",
    session = "s1",
    id,
    model = "claude-opus-5-5",
    effort = "high",
  } = spec;
  return JSON.stringify({
    type: "assistant",
    timestamp: ts,
    gitBranch: branch,
    sessionId: session,
    effort,
    message: { id, model, role: "assistant", usage: spec.usage, content: [{ type: "text" }] },
  });
}

/** Writes a session transcript (or, with `subagent`, one of its subagent transcripts). */
export async function writeTranscript(
  projectsDir: string,
  session: string,
  lines: string[],
  subagent?: string,
): Promise<string> {
  const folder = join(projectsDir, "-work-folder");
  const dir = subagent ? join(folder, session, "subagents") : folder;
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${subagent ?? session}.jsonl`);
  await writeFile(file, `${lines.join("\n")}\n`);
  return file;
}

/** Writes ledger rows as JSON Lines, one per line. */
export async function writeLedger(file: string, rows: object[]): Promise<void> {
  await writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
}

export function attemptRow(over: Partial<AttemptRow> = {}): AttemptRow {
  return {
    v: 1,
    kind: "attempt",
    recorded_at: "2026-12-16T00:00:00.000Z",
    ticket: 9,
    pr: 10,
    type: "feature",
    risk: "low",
    size: "M",
    agent: "claude-code",
    models: ["claude-opus-5-5"],
    effort: ["high"],
    tokens: { input: 1, output: 2, cache_read: 3, cache_write_5m: 4, cache_write_1h: 5 },
    usd: 1,
    started_at: "2026-12-15T00:00:00.000Z",
    ended_at: "2026-12-15T01:00:00.000Z",
    wall_clock_s: 3600,
    outcome: "merged",
    review_minutes: null,
    sessions: ["s1"],
    ...over,
  };
}
