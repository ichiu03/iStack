// A fake `claude` working on the big ticket of bench-big.ts: commits the files its arm's plan names
// (ATTEMPTS there), then asks for a PR in the arm's way, saying little. For a plan it doesn't know it
// becomes the usual fake (its first argument). It never calls a model.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [usual = "", ...args] = process.argv.slice(2);
const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
const read = (path = "") => JSON.parse(readFileSync(path, "utf8"));
const arm = args.includes("--effort") ? "istack" : "control";
const behaviour: string = read(process.env.FAKE_BENCH_PLAN)[arm]?.[0] ?? "";
const files: Record<string, string> | undefined = read(process.env.FAKE_BIG_ATTEMPTS)[behaviour];
if (!files) {
  const { status } = spawnSync(usual, args, { stdio: "inherit" });
  process.exit(status ?? 1);
}
readFileSync(0); // the brief

const session = flag("--session-id");
const out = (event: object) => console.log(JSON.stringify({ session_id: session, ...event }));
out({ type: "system", subtype: "init", model: flag("--model"), cwd: process.cwd() });
const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0 };
const content = [{ type: "text", text: "working on it" }];
const message = { id: `msg_${session}`, model: flag("--model"), content, usage };
out({ type: "assistant", message });

for (const [path, text] of Object.entries(files)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
execFileSync("git", ["add", "."]);
execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "Work on the ticket"]);
for (const name of ["pr.md", "pr-title.txt", "pr-body.md"])
  writeFileSync(join(flag("--add-dir"), name), "Work\n");
out({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "done",
  permission_denials: [],
});
