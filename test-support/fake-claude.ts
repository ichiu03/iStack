// A fake `claude` for conductor tests (see fakeClaudeBin): it never calls a model. It records how
// it was called, writes a transcript where Claude Code would, and prints stream-json. What it does
// comes from the plan file in FAKE_CLAUDE_PLAN: for each issue number, one behaviour per attempt
// (`Behaviour`), "pr" when none is given.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// "pr" commits and asks for a PR in its outbox (the engine opens it); "held-pr" does so once the
// file `${FAKE_CLAUDE_PLAN}.go` exists, so a test can see it running; "empty-pr" asks for a PR
// without committing anything.
export type Behaviour =
  "pr" | "held-pr" | "empty-pr" | "no-pr" | "fail" | "denied" | "slow" | "costly";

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
appendFileSync(
  env.FAKE_CLAUDE_CALLS ?? "",
  `${JSON.stringify({ args, cwd, branch, brief, behaviour, claudeEnv })}\n`,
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
/** Commits a change (unless told not to), asks for a PR in its outbox (`--add-dir`), ends well. */
function askForPr(commit = true) {
  if (commit) {
    writeFileSync(join(cwd, `change-${issue}.md`), "a change\n");
    const git = (...rest: string[]) =>
      execFileSync("git", ["-c", "user.name=fake", "-c", "user.email=fake@example.com", ...rest]);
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
  writeFileSync(join(box, "pr-title.txt"), `Fix issue ${issue}\n`);
  writeFileSync(
    join(box, "pr-body.md"),
    `## What and why\nThe fake's change for issue ${issue}.\n`,
  );
  result(false);
}

if (behaviour === "pr") {
  askForPr();
} else if (behaviour === "empty-pr") {
  askForPr(false);
} else if (behaviour === "held-pr") {
  const held = setInterval(() => {
    if (!existsSync(`${env.FAKE_CLAUDE_PLAN}.go`)) return;
    clearInterval(held);
    askForPr();
  }, 50);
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
} else {
  hang();
}
