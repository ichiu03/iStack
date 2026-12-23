// A slow `claude` for Alfred's tests: it streams what the test hands it, piece by piece, as claude's
// `--output-format stream-json --include-partial-messages` does, so nothing in them waits on a clock.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StreamEvent } from "../engine/src/review/claude.ts";

/** The events of plain text, and of the answer's JSON. */
export const begins = (kind: "text" | "answer"): StreamEvent => ({
  type: "content_block_start",
  content_block:
    kind === "text" ? { type: "text" } : { type: "tool_use", name: "StructuredOutput" },
});
export const adds = (kind: "text" | "answer", piece: string): StreamEvent => ({
  type: "content_block_delta",
  delta:
    kind === "text"
      ? { type: "text_delta", text: piece }
      : { type: "input_json_delta", partial_json: piece },
});
export const ends: StreamEvent = { type: "content_block_stop" };

/** Puts that `claude` in `bin`; `dir` holds what it is to write, and how it was run. */
export async function writer(dir: string, bin: string) {
  const run = [process.execPath, join(import.meta.dirname, "alfred-writer-cli.ts"), dir];
  const command = join(bin, "claude");
  const shim = `#!/bin/sh\nexec ${run.map((arg) => JSON.stringify(arg)).join(" ")} "$@"\n`;
  await writeFile(command, shim, { mode: 0o755 });
  const add = (run: number, ...lines: string[]) =>
    appendFile(join(dir, `writes-${run}.jsonl`), lines.map((line) => `${line}\n`).join(""));
  return {
    command,
    /** Has run `run` (0 is the first) write these. */
    write: (run: number, ...events: StreamEvent[]) =>
      add(run, ...events.map((event) => JSON.stringify({ type: "stream_event", event }))),
    /** Has it end with `answer`, or as `result` says. */
    end: (run: number, answer: unknown, result: object = {}) => {
      const whole = {
        ...{ type: "result", subtype: "success", is_error: false, modelUsage: { "fake-opus": {} } },
        ...{ total_cost_usd: 0.25, structured_output: answer, ...result },
      };
      return add(run, JSON.stringify(whole), "end");
    },
    /** How it was run so far. */
    runs: async () =>
      (await readFile(join(dir, "writer-runs.jsonl"), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { args: string[]; stdin: string }),
  };
}
