// A pretend `claude` for the fresh agent's two steps (engine/src/review/fresh-agent.ts): no model. It
// says what its script says, but the commands in it are really run, in the folder and with the
// environment the engine gave it, and told in stream-json as Claude Code tells them. Its script and
// where it notes how it was called come from the shim `checkerBin` writes, since the engine passes on
// no variable it doesn't know.
import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckAnswer, CheckPlan } from "../engine/src/review/check-answer.ts";

/** Something the second step does; `$GIVEN`, `$SCRATCH` and `$WORK` stand for those folders. */
export type Act =
  | { run: string }
  /** One Claude Code refuses. */
  | { refused: string }
  /** One left to run in the background: answered at once, as Claude Code 2.1.358 does. */
  | { background: string }
  /** One that never ends by itself, and what Claude Code says of it: an error, or no answer at all. */
  | { unended: string; says: string | null }
  | { write: string; text: string };

export interface CheckerScript {
  /** What the first step answers; anything not a plan is sent as it is. */
  plan: CheckPlan | unknown;
  acts: Act[];
  /** What the second answers, if it gets that far. */
  answer: Partial<CheckAnswer> | unknown;
  /** How the second step ends, when not well. */
  ends?: "cut short" | "no result" | "hangs";
}

/** How one step was started. */
export interface CheckerCall {
  step: "plan" | "check";
  args: string[];
  cwd: string;
  brief: string;
  env: Record<string, string>;
  /** Every file it could reach from the folders it was given, by path. */
  files: string[];
}

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1] ?? "";
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name));

/** Writes a `claude` that follows `script` into `dir`; answers its path and a reader of its calls. */
export async function checkerBin(dir: string, script: CheckerScript) {
  await mkdir(dir, { recursive: true });
  const [file, calls] = [join(dir, "script.json"), join(dir, "calls.jsonl")];
  await writeFile(file, JSON.stringify(script));
  await writeFile(calls, "");
  const command = join(dir, "claude");
  const run = [process.execPath, import.meta.filename, file, calls].map((one) => `'${one}'`);
  await writeFile(command, `#!/bin/sh\nexec ${run.join(" ")} "$@"\n`);
  await chmod(command, 0o755);
  return {
    command,
    calls: (): CheckerCall[] =>
      readFileSync(calls, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

const say = (event: object) => void process.stdout.write(`${JSON.stringify(event)}\n`);
const result = (structured_output: unknown, over: object = {}): void => {
  say({
    ...{ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.5 },
    ...{ modelUsage: { "fake-1": {} }, structured_output, permission_denials: denied, ...over },
  });
};
const denied: object[] = [];

/** One tool call and its answer, in the stream. */
function told(
  id: number,
  name: string,
  input: object,
  content: string | null,
  is_error: boolean,
  tool_use_result: object = {},
) {
  const at = `toolu_${id}`;
  const message = (role: string, block: object) => ({ role, content: [block] });
  const use = { type: "tool_use", id: at, name, input };
  say({ type: "assistant", message: message("assistant", use) });
  if (content === null) return;
  const answered = { type: "tool_result", tool_use_id: at, content, is_error };
  say({ type: "user", message: message("user", answered), tool_use_result });
}

function act(one: Act, id: number, folders: (text: string) => string): void {
  if ("write" in one) {
    const file_path = folders(one.write);
    writeFileSync(file_path, one.text);
    told(id, "Write", { file_path, content: one.text }, "File created", false);
  } else if ("refused" in one) {
    const command = folders(one.refused);
    denied.push({ tool_name: "Bash", tool_use_id: `toolu_${id}`, tool_input: { command } });
    told(id, "Bash", { command }, "Permission to use Bash has been denied", true);
  } else if ("unended" in one) {
    told(id, "Bash", { command: folders(one.unended) }, one.says, true);
  } else if ("background" in one) {
    const command = folders(one.background);
    const how = "Command running in background with ID: b1.";
    told(id, "Bash", { command }, how, false, { backgroundTaskId: "b1" });
  } else {
    const command = folders(one.run);
    const { status, stdout, stderr } = spawnSync("sh", ["-c", command], { encoding: "utf8" });
    const printed = `${stdout}${stderr}`.trim();
    const failed = status !== 0;
    told(id, "Bash", { command }, failed ? `Exit code ${status}\n${printed}` : printed, failed);
  }
}

function play([file = "", calls = "", ...args]: string[]): void {
  const script = JSON.parse(readFileSync(file, "utf8")) as CheckerScript;
  const brief = readFileSync(0, "utf8");
  const step = flag(args, "--tools").includes("Bash") ? "check" : "plan";
  const from = args.indexOf("--add-dir") + 1;
  const added = args.slice(from).slice(
    0,
    args.slice(from).findIndex((one) => one.startsWith("--")),
  );
  const cwd = process.cwd();
  const files = [cwd, ...added].flatMap(filesIn);
  const call = { step, args, cwd, brief, env: { ...process.env }, files };
  appendFileSync(calls, `${JSON.stringify(call)}\n`);
  if (step === "plan") result(script.plan);
  else check(script, added);
}

/** The second step: does what the script says, then ends as it says. */
function check(script: CheckerScript, added: string[]): void {
  const [scratch = "", given = ""] = added;
  const folders = (text: string) =>
    text
      .replaceAll("$GIVEN", given)
      .replaceAll("$SCRATCH", scratch)
      .replaceAll("$WORK", process.cwd());
  for (const [id, one] of script.acts.entries()) act(one, id, folders);
  if (script.ends === "hangs") spawnSync("sleep", ["300"]);
  if (script.ends === "hangs" || script.ends === "no result") return;
  const answer = JSON.parse(folders(JSON.stringify(script.answer ?? null)));
  if (script.ends === "cut short") {
    const how = { subtype: "error_max_budget_usd", is_error: true, structured_output: undefined };
    result(undefined, { ...how, result: JSON.stringify(answer) });
  } else result(answer);
}

if (import.meta.main) play(process.argv.slice(2));
