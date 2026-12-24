// Alfred's `claude` in tests (see alfred-world.ts): alfred-claude-cli.ts <dir> <claude's arguments>. It
// calls no model: it notes how it was run in `claude-calls.jsonl`, then does what `answers.json` has
// for this call, the last one again when there are no more. The fresh reader of his drafts is noted
// and planned apart, in `reader-calls.jsonl` and `reader-answers.json`: by default it finds nothing.
import { spawn } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What one call does: answers, as claude's result says it, or hangs with a child of its own. */
export interface ClaudeTurn {
  answer?: unknown;
  usd?: number;
  /** Fields that replace the result's own, for one that failed. */
  result?: object;
  /** Never ends. */
  hang?: boolean;
  /** Ends, but leaves a child behind. */
  leave?: boolean;
}

const [dir = "", ...args] = process.argv.slice(2);
const file = (name: string) => join(dir, name);
const clone = args[args.indexOf("--add-dir") + 1] ?? "";
const reads = (args[args.indexOf("--json-schema") + 1] ?? "").includes('"gaps"');
const calls = file(reads ? "reader-calls.jsonl" : "claude-calls.jsonl");
const plan = file(reads ? "reader-answers.json" : "answers.json");
const turns = JSON.parse(readFileSync(plan, "utf8")) as ClaudeTurn[];
const before = readFileSync(calls, "utf8").split("\n").length - 1;
const call = {
  ...{ args, cwd: process.cwd(), files: readdirSync("."), env: Object.keys(process.env).sort() },
  ...{ stdin: readFileSync(0, "utf8"), clone: readdirSync(clone).sort() },
};
appendFileSync(calls, `${JSON.stringify(call)}\n`);

const turn = turns[Math.min(before, turns.length - 1)] ?? {};
if (turn.hang || turn.leave) {
  const child = spawn("sleep", ["1000"], { stdio: "ignore" });
  child.unref();
  appendFileSync(file("pids.txt"), `${process.pid} ${child.pid}\n`);
}
if (turn.hang) setInterval(() => {}, 1000);
else {
  const result = {
    ...{ type: "result", subtype: "success", is_error: false, modelUsage: { "fake-opus": {} } },
    ...{ total_cost_usd: turn.usd ?? 0.25, structured_output: turn.answer, ...turn.result },
  };
  process.stdout.write(JSON.stringify(result));
}
