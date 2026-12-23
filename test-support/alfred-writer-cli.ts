// A `claude` that writes only what the test has it write, when it says so (see alfred-writer.ts):
// alfred-writer-cli.ts <dir>. It prints the lines of its run's file as they are added, until one
// says to end.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir = ""] = process.argv.slice(2);
const runs = join(dir, "writer-runs.jsonl");
const run = existsSync(runs) ? readFileSync(runs, "utf8").split("\n").length - 1 : 0;
appendFileSync(join(dir, "pids.txt"), `${process.pid}\n`);
appendFileSync(
  runs,
  `${JSON.stringify({ args: process.argv.slice(3), stdin: readFileSync(0, "utf8") })}\n`,
);

const file = join(dir, `writes-${run}.jsonl`);
let printed = 0;
const timer = setInterval(() => {
  // The last piece is "" or a line still being added.
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : [];
  for (const line of lines.slice(printed)) {
    printed += 1;
    if (line !== "end") process.stdout.write(`${line}\n`);
    else {
      clearInterval(timer);
      return;
    }
  }
}, 10);
