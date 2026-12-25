// A fake `claude` that goes on with conversations as the real one does (seen with Claude Code 2.1.347): with
// `--resume <file> --fork-session` its transcript is a copy of that conversation with the new messages
// after it, and `total_cost_usd` is the cost of the whole conversation, earlier runs included. It calls
// no model. What each call does is the next word in FAKE_PLAN's file; each call is noted in FAKE_CALLS.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PLAN_FILE } from "./plan-file.ts";
import { TASTE_FILE } from "./taste-file.ts";

/** What the one-owner world's claude does in a call. */
export type Act =
  /** Commits a page and asks for its PR. */
  | "pr"
  /** The same, and leaves a question of taste with its answer and two others. */
  | "asks"
  /** Ends without a PR, having said `spent` tokens' worth. */
  | "nothing"
  /** Ends as cut short by the plan's usage limit, before a word. */
  | "limit"
  /** Refuses the conversation, quoting some of it, as an error or as a prompt too long. */
  | "refuses"
  | "too-long"
  /** Says what the last look found, and tries all the same to commit and ask for a PR. */
  | "looks"
  /** Says that the ticket is wrong. */
  | "problem"
  /** Hands in a plan; commits and asks for a PR all the same; or never ends after it. */
  | "plans"
  | "plans-and-commits"
  | "plans-and-hangs"
  /** Hands in a plan that holds what looks like a key. */
  | "plans-a-secret"
  /** Dies of a signal before a word. */
  | "crashes"
  /** Never ends. */
  | "hangs";

/** A call that changes files of its own, commits them and asks for its PR. */
export interface Change {
  /** By path, each with its text; null deletes it, and "-> x" is a link to x. */
  files: Record<string, string | null>;
  /** What it writes in its file on a trivial change; no such file when left out. */
  trivial?: string;
  /** The PR's text. */
  body?: string;
  /** What only its commit has, never its folder, each with its text; null for a submodule. */
  inCommit?: Record<string, string | null>;
}

/** What only the conversation holds: it must never be anywhere else. */
export const MARKER = "marker-only-the-conversation-holds";
/** The tokens a call's own message costs: 1,000 in and 100,000 out. */
export const OUTPUT = 100_000;

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) && args[args.indexOf(name) + 1]) || "";
const variable = (name: string) => process.env[name] ?? "";

function put([path, text]: [string, string | null]) {
  rmSync(path, { force: true });
  if (text === null) return;
  mkdirSync(dirname(path), { recursive: true });
  const [, to] = /^-> (.+)/.exec(text) ?? [];
  if (to) symlinkSync(to, path);
  else writeFileSync(path, text);
}

function stage([path, text]: [string, string | null]) {
  const git = (args: string[], input?: string) => execFileSync("git", args, { input }).toString();
  const blob = () => git(["hash-object", "-w", "--stdin"], text ?? "").trim();
  const what = text === null ? `160000,${git(["rev-parse", "HEAD"]).trim()}` : `100644,${blob()}`;
  git(["update-index", "--add", "--cacheinfo", `${what},${path}`]);
}

/** Commits all there is, and asks for its PR. */
function asksForPr(box: string, { body, inCommit = {} }: Omit<Change, "files"> = {}) {
  const who = ["-c", "user.name=f", "-c", "user.email=f@example.com"];
  execFileSync("git", ["add", "."]);
  Object.entries(inCommit).forEach(stage);
  execFileSync("git", [...who, "commit", "-qm", "Write the page"]);
  writeFileSync(join(box, "pr-title.txt"), "Its page\n");
  writeFileSync(join(box, "pr-body.md"), body ?? "## What and why\nThe page.\n");
}

function makes({ files, trivial, ...said }: Change) {
  const box = flag("--add-dir");
  Object.entries(files).forEach(put);
  if (trivial !== undefined) writeFileSync(join(box, "trivial.md"), trivial);
  asksForPr(box, said);
}

/** Leaves in the clone and the outbox what the act hands in. */
function handIn(act: Act, call: number, change?: Change) {
  if (change) return makes(change);
  const box = flag("--add-dir");
  if (act === "problem") {
    writeFileSync(join(box, "ticket-problem.md"), "The page it names isn't there.\n");
  }
  if (act === "looks") {
    writeFileSync(join(box, "last-look.md"), "Both took the page for generated. It is not.\n");
  }
  if (act.startsWith("plans")) {
    const key = act === "plans-a-secret" ? `AKIA${"Q7".repeat(8)}` : "";
    writeFileSync(join(box, "plan.md"), PLAN_FILE + key);
  }
  if (act === "asks") writeFileSync(join(box, "taste.json"), TASTE_FILE);
  if (!["pr", "asks", "looks", "plans-and-commits"].includes(act)) return;
  writeFileSync(`page-${call}.md`, "The page.\n");
  asksForPr(box);
}

/** How a call ends that says nothing of its own; two of them quote the conversation. */
const failures = (before: string): Partial<Record<Act, object>> => ({
  refuses: { said: `can't go on with: ${before}\n` },
  "too-long": { result: `Prompt is too long: ${before}`, terminal_reason: "error" },
  limit: {
    ...{ terminal_reason: "api_error", api_error_status: 429, result: "limit reached" },
    total_cost_usd: 0, // as Claude Code says it: a run whose cost isn't known counts as all of it
  },
});

const asked = (next: Act | Change): { act: Act; change?: Change } =>
  typeof next === "string" ? { act: next } : { act: "pr", change: next };

function run() {
  const brief = readFileSync(0, "utf8");
  const callsFile = variable("FAKE_CALLS");
  const calls = readFileSync(callsFile, "utf8").split("\n").filter(Boolean).length;
  const plan = JSON.parse(readFileSync(variable("FAKE_PLAN"), "utf8")) as (Act | Change)[];
  const { act, change } = asked(plan[calls] ?? "nothing");
  const cwd = process.cwd();
  const resume = flag("--resume");
  const before = resume ? readFileSync(resume, "utf8") : "";
  appendFileSync(callsFile, `${JSON.stringify({ args, act, brief, cwd, before })}\n`);
  const session = flag("--session-id");
  const model = flag("--model");
  const folder = join(variable("CLAUDE_CONFIG_DIR"), "projects", cwd.replace(/[^\w]/g, "-"));
  mkdirSync(folder, { recursive: true });
  const transcript = join(folder, `${session}.jsonl`);
  writeFileSync(transcript, before, { flag: "wx" }); // a session id is taken once
  const keep = (entry: object) => appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
  const emit = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);
  const said = before.split("\n").filter((line) => line.includes('"type":"assistant"')).length;
  const result = (over: object = {}) =>
    emit({
      ...{ type: "result", subtype: "success", is_error: false, result: "done" },
      ...{ total_cost_usd: 1000 * (said + 1), permission_denials: [], ...over },
    });
  const earlier = { total_cost_usd: 1000 * said }; // nothing of its own yet
  emit({ type: "system", subtype: "init", model, session_id: session });
  keep({ type: "user", timestamp: new Date().toISOString(), message: { content: brief } });
  if (act === "crashes") process.kill(process.pid, "SIGKILL");
  const failure = failures(before)[act];
  if (failure) {
    process.exitCode = 1;
    if ("said" in failure) process.stderr.write(failure.said as string);
    else result({ is_error: true, ...earlier, ...failure });
    return;
  }
  const usage = { input_tokens: 1000, output_tokens: OUTPUT, cache_read_input_tokens: 0 };
  const message = { id: `msg_${session}`, model, usage };
  const text = (words: string) => ({ ...message, content: [{ type: "text", text: words }] });
  const now = new Date().toISOString();
  keep({ type: "assistant", timestamp: now, sessionId: session, message: text(MARKER) });
  emit({ type: "assistant", message: text(`working, call ${calls + 1}`) });
  if (act !== "hangs") handIn(act, calls + 1, change);
  if (act.endsWith("hangs")) {
    setInterval(() => {}, 1000);
    return;
  }
  result();
}

if (import.meta.main) run();
