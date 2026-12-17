import { describe, expect, it } from "vitest";
import {
  assistantLine,
  tempDir,
  usage,
  userLine,
  writeTranscript,
} from "../../test-support/ledger-fixtures.ts";
import { claudeCodeReader } from "../src/ledger/claude-code.ts";

const BRANCH = "istack/9/claude-code/1";

describe("Claude Code transcript reader", () => {
  it("counts a streamed message once, though it appears on several lines with the same id", async () => {
    const projects = await tempDir();
    const streamed = { id: "msg_a", branch: BRANCH, usage: usage(10, 100, 1000, 0, 500) };
    await writeTranscript(projects, "s1", [
      userLine({ ts: "2026-12-16T10:00:00Z", branch: BRANCH }),
      assistantLine({ ...streamed, ts: "2026-12-16T10:00:05Z" }),
      assistantLine({ ...streamed, ts: "2026-12-16T10:00:06Z" }),
      assistantLine({ ...streamed, ts: "2026-12-16T10:00:07Z" }),
      assistantLine({
        id: "msg_b",
        branch: BRANCH,
        ts: "2026-12-16T10:00:30Z",
        usage: usage(1, 20, 2000, 300, 0),
      }),
    ]);
    const read = await claudeCodeReader(projects).read({ branch: BRANCH });
    expect(read.tokens).toEqual({
      input: 11,
      output: 120,
      cache_read: 3000,
      cache_write_5m: 300,
      cache_write_1h: 500,
    });
    expect(read.byModel["claude-opus-5-5"]).toEqual(read.tokens);
  });

  it("matches only the PR branch's entries, subagent transcripts included", async () => {
    const projects = await tempDir();
    await writeTranscript(projects, "s1", [
      userLine({ ts: "2026-12-16T09:00:00Z", branch: "main" }),
      assistantLine({
        id: "m0",
        ts: "2026-12-16T09:00:01Z",
        branch: "main",
        usage: usage(9, 9, 9, 9, 9),
      }),
      userLine({ ts: "2026-12-16T10:00:00Z", branch: BRANCH }),
      assistantLine({
        id: "m1",
        ts: "2026-12-16T10:01:00Z",
        branch: BRANCH,
        usage: usage(1, 1, 0, 0, 0),
      }),
    ]);
    await writeTranscript(
      projects,
      "s1",
      [
        assistantLine({
          id: "m2",
          ts: "2026-12-16T10:30:00Z",
          branch: BRANCH,
          model: "claude-sonnet-5-5",
          effort: "medium",
          usage: usage(2, 2, 0, 0, 0),
        }),
      ],
      "agent-x",
    );
    const read = await claudeCodeReader(projects).read({ branch: BRANCH });
    expect(read.tokens.input).toBe(3);
    expect(read.models).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
    expect(read.effort).toEqual(["high", "medium"]);
    expect(read.startedAt).toBe("2026-12-16T10:00:00.000Z");
    expect(read.endedAt).toBe("2026-12-16T10:30:00.000Z");
    expect(read.sessions).toEqual(["s1"]);
  });

  it("reads a named transcript within a time window, whatever its gitBranch says", async () => {
    const projects = await tempDir();
    const file = await writeTranscript(projects, "s2", [
      userLine({ ts: "2026-12-16T10:00:00Z", session: "s2" }),
      assistantLine({
        id: "a",
        ts: "2026-12-16T10:05:00Z",
        session: "s2",
        usage: usage(1, 0, 0, 0, 0),
      }),
      assistantLine({
        id: "b",
        ts: "2026-12-16T11:05:00Z",
        session: "s2",
        usage: usage(10, 0, 0, 0, 0),
      }),
      assistantLine({
        id: "c",
        ts: "2026-12-16T12:05:00Z",
        session: "s2",
        usage: usage(100, 0, 0, 0, 0),
      }),
    ]);
    await writeTranscript(
      projects,
      "s2",
      [
        assistantLine({
          id: "d",
          ts: "2026-12-16T11:30:00Z",
          session: "s2",
          usage: usage(1000, 0, 0, 0, 0),
        }),
      ],
      "agent-y",
    );
    const read = await claudeCodeReader(projects).read({
      transcript: file,
      from: new Date("2026-12-16T11:00:00Z"),
      to: new Date("2026-12-16T12:00:00Z"),
    });
    expect(read.tokens.input).toBe(1010);
    expect(read.startedAt).toBe("2026-12-16T11:05:00.000Z");
    expect(read.endedAt).toBe("2026-12-16T11:30:00.000Z");
  });

  it("ignores Claude Code's synthetic error messages", async () => {
    const projects = await tempDir();
    await writeTranscript(projects, "s1", [
      assistantLine({
        id: "m1",
        ts: "2026-12-16T10:00:00Z",
        branch: BRANCH,
        usage: usage(1, 1, 0, 0, 0),
      }),
      assistantLine({
        id: "m2",
        ts: "2026-12-16T10:01:00Z",
        branch: BRANCH,
        model: "<synthetic>",
        usage: usage(0, 0, 0, 0, 0),
      }),
    ]);
    const read = await claudeCodeReader(projects).read({ branch: BRANCH });
    expect(read.models).toEqual(["claude-opus-5-5"]);
  });

  it("fails loudly when no entry matches, pointing to --transcript and --from/--to", async () => {
    const projects = await tempDir();
    await writeTranscript(projects, "s1", [
      assistantLine({ id: "m1", ts: "2026-12-16T10:00:00Z", usage: usage(1, 1, 0, 0, 0) }),
    ]);
    await expect(claudeCodeReader(projects).read({ branch: BRANCH })).rejects.toThrow(
      /no Claude Code usage.*istack\/9\/claude-code\/1[\s\S]*--transcript[\s\S]*--from/,
    );
  });
});
