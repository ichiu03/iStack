// A fake `claude` reviewing a benchmark attempt (engine/src/bench/judge.ts): bench-fake.ts's
// `claude` runs it for any call with `--json-schema`, which only the reviewer passes. It never
// calls a model. It records everything it was handed (arguments, stdin, environment, working
// folder, and every file in it and in its `--add-dir` folder, and the reviews' folders beside its
// own) in FAKE_BENCH_REVIEWS, then does
// what the plan's `review` says for every review:
//   ship, fix, block: answers that verdict, having spent $0.25 (`ship:<usd>`: that many dollars)
//   fail: Claude Code's error result
//   garbled: an answer that fails the reviewer's schema
//   hang: never ends (SIGKILL to its group ends it)
//   orphan: leaves a process that holds its output open, out of its group, then never ends
import { spawn } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const args = process.argv.slice(2);
const env = process.env;
const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
const stdin = readFileSync(0, "utf8");
const cwd = process.cwd();
const code = flag("--add-dir");

/** Every file under `dir`, by its path there, with what it holds. */
function files(dir: string): Record<string, string> {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((file) => [relative(dir, file), readFileSync(file, "utf8")])
      .sort(([a], [b]) => (a as string).localeCompare(b as string)),
  );
}

const plan = JSON.parse(readFileSync(env.FAKE_BENCH_PLAN ?? "", "utf8")) as {
  review?: string[];
};
const [behaviour = "ship", spent = "0.25"] = (plan.review?.[0] ?? "ship").split(":");

// Before the review is recorded: a test stops the run once it reads one there.
if (behaviour === "orphan") {
  const holder = ["-e", "setInterval(() => {}, 1000)", env.FAKE_BENCH_MARK ?? ""];
  spawn(process.execPath, holder, { detached: true, stdio: ["ignore", "inherit", "inherit"] });
}

appendFileSync(
  env.FAKE_BENCH_REVIEWS ?? "",
  `${JSON.stringify({
    args,
    stdin,
    env,
    cwd,
    code,
    folder: files(cwd),
    copy: files(code),
    places: readdirSync(dirname(dirname(cwd))),
    pid: process.pid,
  })}\n`,
);

const usd = Number(spent);
const model = flag("--model");
const criteria = [...stdin.matchAll(/^(C\d+)\. /gm)].map(([, id]) => ({
  id,
  status: "met",
  proof: "the diff",
  why: "the fake reviewer says so",
}));
const ended = (fields: object) =>
  console.log(
    JSON.stringify({
      type: "result",
      total_cost_usd: usd,
      modelUsage: { [model]: {} },
      ...fields,
    }),
  );

if (behaviour === "hang" || behaviour === "orphan") {
  setInterval(() => {}, 1000);
} else if (behaviour === "fail") {
  ended({ subtype: "error_during_execution", is_error: true, result: "the API failed" });
} else {
  const output =
    behaviour === "garbled"
      ? { verdict: "maybe" }
      : {
          ...{ verdict: behaviour, findings: [], criteria },
          safety: { status: "proven", fact: "Nothing else reads it.", why: "the diff" },
          summary: `The fake reviewer: ${behaviour}.`,
        };
  ended({ subtype: "success", is_error: false, result: "", structured_output: output });
}
