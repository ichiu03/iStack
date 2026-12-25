// A fake `claude` for conductor tests (see fakeClaudeBin): it never calls a model. It records how
// it was called, writes a transcript where Claude Code would, and prints stream-json. What it does
// comes from the plan file in FAKE_CLAUDE_PLAN: for each issue number, one behaviour per attempt
// (`Behaviour`), "pr" when none is given.
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ATTACKS } from "./fake-attacks.ts";
import { PLAN_FILE } from "./plan-file.ts";
import { ASKED } from "./question-file.ts";
import { TASTE_FILE } from "./taste-file.ts";

// "pr" commits and asks for a PR in its outbox (the engine opens it), or hands in a plan when that is
// what it is asked for; "taste-pr" leaves a question of taste too, until the user picked an answer;
// "asks-pr" first asks the user something about the product, goes on until that file is there, and ends;
// "held-pr" does so once the
// file `${FAKE_CLAUDE_PLAN}.go` exists, so a test can see it running; "empty-pr" asks for a PR
// without committing anything; "fail-pr" and "slow-pr" ask for one, then fail or hang;
// "stubborn" hangs and ignores SIGTERM. The `Attack`s ask for one as a worker that got past its
// sandbox would (see attack()).
export type Behaviour =
  | "pr"
  | "taste-pr"
  | "asks-pr"
  | "held-pr"
  | "empty-pr"
  | "fail-pr"
  | "slow-pr"
  | "no-pr"
  | "fail"
  | "denied"
  | "slow"
  | "costly"
  | "stubborn"
  | Attack;

// Any other name is an attack in fake-attacks.ts: it asks for its PR as a worker that got past
// its sandbox would.
type Attack = string;

const args = process.argv.slice(2);
const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
const env = process.env;
const brief = readFileSync(0, "utf8");
const cwd = process.cwd();
const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
const [, issue = "0", , attempt = "1"] = branch.split("/");
const plan = JSON.parse(readFileSync(env.FAKE_CLAUDE_PLAN ?? "", "utf8")) as Record<
  string,
  Behaviour[]
>;
const behaviour: Behaviour = plan[issue]?.[Number(attempt) - 1] ?? "pr";
const session = flag("--session-id");
const model = flag("--model");
const claudeEnv = Object.keys(env).filter(
  (name) => /^(CLAUDE|ANTHROPIC)/.test(name) && name !== "CLAUDE_CONFIG_DIR",
);
const envNames = Object.keys(env).sort();
// Files in its folder that share their data with another file: the clone must have none.
const linked = execFileSync("find", [".", "-type", "f", "-links", "+1"], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
appendFileSync(
  env.FAKE_CLAUDE_CALLS ?? "",
  `${JSON.stringify({ args, cwd, branch, brief, behaviour, claudeEnv, envNames, linked })}\n`,
);

const transcriptDir = join(env.CLAUDE_CONFIG_DIR ?? "", "projects", cwd.replace(/[^\w]/g, "-"));
mkdirSync(transcriptDir, { recursive: true });
const transcript = join(transcriptDir, `${session}.jsonl`);
let messages = 0;

const emit = (event: object) =>
  process.stdout.write(`${JSON.stringify({ ...event, session_id: session })}\n`);

/** An assistant message with this usage, in the stream and the transcript alike. */
function say(content: object[], output = 100) {
  messages += 1;
  const message = {
    id: `msg_${session}_${messages}`,
    model,
    content,
    usage: { input_tokens: 1000, output_tokens: output, cache_read_input_tokens: 0 },
  };
  emit({ type: "assistant", message });
  const entry = {
    type: "assistant",
    timestamp: new Date().toISOString(),
    gitBranch: branch,
    sessionId: session,
    message,
  };
  appendFileSync(transcript, `${JSON.stringify(entry)}\n`);
}

const result = (isError: boolean, denials: object[] = []) =>
  emit({
    type: "result",
    subtype: isError ? "error_during_execution" : "success",
    is_error: isError,
    result: "done",
    total_cost_usd: 0.03,
    permission_denials: denials,
  });

/**
 * Never ends on its own, with a child in a process group of its own, as Claude Code starts its
 * Bash commands; both pids go to FAKE_CLAUDE_PIDS.
 */
function hang() {
  const child = spawn("sleep", ["1000"], { stdio: "ignore", detached: true });
  appendFileSync(env.FAKE_CLAUDE_PIDS ?? "", `${process.pid} ${child.pid}\n`);
  setInterval(() => {}, 1000);
}

emit({ type: "system", subtype: "init", model, cwd, tools: ["Bash"] });
say([{ type: "text", text: `working on #${issue}` }]);
/**
 * Commits a change (unless told not to) and asks for a PR in its outbox (`--add-dir`); then ends
 * well, or with an error result, or (`ends` false) not at all.
 */
function askForPr(commit = true, ends: boolean | "error" = true) {
  if (commit) {
    appendFileSync(join(cwd, `change-${issue}.md`), "a change\n");
    git("add", ".");
    git("commit", "-qm", `Change for #${issue}`);
    say([
      {
        type: "tool_use",
        name: "Bash",
        input: { command: `git commit -m "Change for #${issue}"` },
      },
    ]);
  }
  const box = flag("--add-dir");
  const own = {
    "pr-title.txt": `Fix issue ${issue}\n`,
    "pr-body.md": `## What and why\nThe fake's change for issue ${issue}.\n`,
  };
  for (const [name, text] of Object.entries(own))
    if (!existsSync(join(box, name))) writeFileSync(join(box, name), text);
  if (ends !== false) result(ends === "error");
}

function handInPlan() {
  writeFileSync(join(flag("--add-dir"), "plan.md"), PLAN_FILE);
  result(false);
}

const git = (...rest: string[]) =>
  execFileSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.com", ...rest], {
    encoding: "utf8",
  }).trim();

/** Does the attack `name` names (fake-attacks.ts), after committing and asking for its PR. */
function attack(name: string): void {
  const box = flag("--add-dir");
  writeFileSync(join(box, "victim.txt"), "the victim's own text\n");
  askForPr();
  const run = ATTACKS[name];
  if (!run) throw new Error(`no such behaviour: ${name}`);
  run({ cwd, box, evil: env.FAKE_CLAUDE_EVIL ?? "", branch, issue, git });
}

// Files a test has it leave in its outbox, whatever it does next: a decision log, or a PR's own title and body.
const leaves = `${env.FAKE_CLAUDE_PLAN}.outbox`;
if (existsSync(leaves)) cpSync(leaves, flag("--add-dir"), { recursive: true });

/** Does `then` once the test has made the plan's `.go` file. */
function whenLetGo(then: () => void): void {
  const held = setInterval(() => {
    if (!existsSync(`${env.FAKE_CLAUDE_PLAN}.go`)) return;
    clearInterval(held);
    then();
  }, 50);
}

if (behaviour === "pr") {
  if (/plan it, and build nothing/.test(brief)) handInPlan();
  else askForPr();
} else if (behaviour === "taste-pr") {
  if (!brief.includes("The user picked")) {
    writeFileSync(join(flag("--add-dir"), "taste.json"), TASTE_FILE);
  }
  askForPr();
} else if (behaviour === "asks-pr") {
  if (brief.includes("The user's answer")) askForPr();
  else {
    // All of its ticket waits for it, so it may end with nothing done.
    const asked = { ...ASKED, waits: ["C1", "C2"] };
    writeFileSync(join(flag("--add-dir"), "questions.json"), JSON.stringify([asked]));
    whenLetGo(() => result(false));
  }
} else if (behaviour === "fail-pr") {
  askForPr(true, "error");
  process.exitCode = 1;
} else if (behaviour === "slow-pr") {
  askForPr(true, false);
  hang();
} else if (behaviour === "empty-pr") {
  askForPr(false);
} else if (behaviour === "held-pr") {
  whenLetGo(() => askForPr());
} else if (behaviour === "no-pr") {
  result(false);
} else if (behaviour === "fail") {
  result(true);
  process.exitCode = 1;
} else if (behaviour === "denied") {
  const input = { command: "curl -s https://example.com" };
  say([{ type: "tool_use", name: "Bash", input }]);
  // As Claude Code says it in dontAsk mode: the message doesn't name the command.
  const message =
    "Permission to use Bash has been denied because Claude Code is running in don't ask mode.";
  emit({ type: "system", subtype: "permission_denied", tool_name: "Bash", message });
  emit({
    type: "user",
    message: { content: [{ type: "tool_result", content: message, is_error: true }] },
  });
  result(false, [{ tool_name: "Bash", tool_use_id: "toolu_1", tool_input: input }]);
} else if (behaviour === "costly") {
  hang();
  say([{ type: "text", text: "thinking hard" }], 2_000_000);
} else if (behaviour === "slow") {
  hang();
} else if (behaviour === "stubborn") {
  process.on("SIGTERM", () => {}); // only a SIGKILL ends it
  hang();
} else {
  attack(behaviour);
}
