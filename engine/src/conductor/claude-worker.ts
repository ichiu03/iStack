// The Claude Code worker: the exact headless flags (the allowed list the user signed off on
// 2026-12-17, in docs/plans/conductor-v1.md), its environment, and how its stream-json output
// reads in the run log. Flags checked against Claude Code 2.1.347 and
// https://code.claude.com/docs/en/cli-reference, /headless and /permissions.
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { Attempt } from "../api.ts";
import { ghPath } from "../gh.ts";

/** The built-in tools the worker has at all; every other tool is absent, not just denied. */
const TOOLS = "Read,Edit,Write,Glob,Grep,Bash,WebSearch,WebFetch,Agent";

/**
 * Settings for the run only. `--restricted` makes Claude Code load just these and managed
 * settings (none of the user's or the project's allow rules, hooks, plugins or MCP servers), and
 * these keep its file tools inside the worktree and bypass mode off.
 */
const SETTINGS = JSON.stringify({
  permissions: {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    disableBypassPermissionsMode: "disable",
  },
  // No AI attribution in commits or PRs (the user's rule): empty strings hide Claude Code's
  // default Co-Authored-By trailer and "Generated with" line.
  attribution: { commit: "", pr: "" },
});

/**
 * The run's own folder outside the worktree, beside its log, that the worker may also write to:
 * it holds the PR body (`prBodyFile`), so the PR command stays on one line. A Bash rule doesn't
 * approve a multi-line `gh pr create --body "…"` (newlines split commands).
 */
export const outbox = (log: string) => log.replace(/\.log$/, ".out");
export const prBodyFile = (log: string) => `${outbox(log)}/pr-body.md`;

/** Read-only git, and changes to the worker's own branch. Push is allowed for that branch only. */
const GIT = ["status", "diff", "log", "show", "add", "commit", "restore", "rm", "mv", "rev-parse"];

/**
 * What the worker may do without asking; in `dontAsk` mode everything else is denied. File reads
 * and the built-in read-only commands in the worktree need no rule. A command is allowed only as
 * written: `git -C`, `sh -c` and absolute paths match nothing here, so they are denied.
 */
export function allowedTools(branch: string, scripts: string[]): string[] {
  return [
    "Edit(*)",
    "Write(*)",
    "WebSearch",
    "WebFetch",
    "Agent",
    "Bash(pnpm install *)",
    ...scripts.flatMap((name) => [`Bash(pnpm ${name} *)`, `Bash(pnpm run ${name} *)`]),
    "Bash(node *)",
    ...GIT.map((command) => `Bash(git ${command} *)`),
    "Bash(git branch --show-current)",
    `Bash(git push -u origin ${branch})`,
    `Bash(git push origin ${branch})`,
    "Bash(gh pr create *)",
    "Bash(gh pr view *)",
    "Bash(gh issue view *)",
  ];
}

/**
 * Denied even where an allow rule would match: sending data out, labels and other GitHub writes,
 * and running code that isn't a project file. Bash rules match command text, so these are
 * defence in depth, not a boundary (docs: "What a Bash rule doesn't match").
 */
export const DENIED = [
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(gh api *)",
  "Bash(gh label *)",
  "Bash(gh issue edit *)",
  "Bash(gh issue comment *)",
  "Bash(gh pr edit *)",
  "Bash(gh pr merge *)",
  "Bash(gh pr comment *)",
  "Bash(gh pr create *--label*)",
  "Bash(gh pr create *-l *)",
  "Bash(node *-e *)",
  "Bash(node *--eval*)",
  "Bash(node *-p *)",
  "Bash(node *--print*)",
  "Bash(pnpm exec *)",
  "Bash(pnpm dlx *)",
  "Bash(pnpm publish *)",
];

type Run = Pick<Attempt, "model" | "effort" | "session" | "branch" | "log">;

/**
 * `claude`'s arguments for a run. The brief goes on stdin. Never a skip-permissions or bypass
 * mode: `dontAsk` denies whatever the allowed list doesn't cover, and with `--permission-prompts
 * none` nothing waits for an answer. `--max-budget-usd` is Claude Code's own stop at the hard
 * dollar budget, behind the conductor's.
 */
export function claudeArgs(run: Run, hardUsd: number, scripts: string[]): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--restricted",
    "--tools",
    TOOLS,
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--strict-mcp-config",
    "--settings",
    SETTINGS,
    "--add-dir",
    outbox(run.log),
    "--model",
    run.model,
    "--effort",
    run.effort,
    "--session-id",
    run.session,
    "--max-budget-usd",
    hardUsd.toFixed(2),
    "--allowedTools",
    ...allowedTools(run.branch, scripts),
    "--disallowedTools",
    ...DENIED,
  ];
}

/**
 * The worker's environment: the engine's, minus Claude Code's own session variables (an engine
 * started from a Claude Code session would pass them on) and Electron's run-as-Node switch, with
 * the folders gh and claude install to added to PATH, since an app launched from Finder has
 * only the system PATH.
 */
export function workerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(
    ([name]) =>
      name !== "ELECTRON_RUN_AS_NODE" &&
      (!name.startsWith("CLAUDE") || name === "CLAUDE_CONFIG_DIR"),
  );
  const path = [ghPath(env.PATH), join(homedir(), ".local", "bin")].join(delimiter);
  return { ...Object.fromEntries(kept), PATH: path };
}

interface Block {
  type?: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
  is_error?: boolean;
  content?: unknown;
}

/** An event of claude's stream-json output, as much of it as the log uses. */
export interface StreamEvent {
  type?: string;
  subtype?: string;
  model?: string;
  session_id?: string;
  tool_name?: string;
  /** An assistant or user message (see parseEvent for `permission_denied`'s). */
  message?: { content?: Block[] | string } & Record<string, unknown>;
  message_text?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  permission_denials?: unknown[];
}

const short = (text: string, most = 300) => (text.length > most ? `${text.slice(0, most)}…` : text);

/** A tool call in one line: its command, path, URL or query, else its input. */
function toolCall(name: unknown, input: Record<string, unknown> = {}): string {
  const what = input.command ?? input.file_path ?? input.url ?? input.query ?? input.pattern;
  return `${name} ${short(typeof what === "string" ? what : JSON.stringify(input))}`;
}

const toolLine = ({ name, input }: Block) => `> ${toolCall(name, input)}`;

function blockLines(block: Block): string[] {
  if (block.type === "text" && block.text) return block.text.split("\n");
  if (block.type === "tool_use") return [toolLine(block)];
  if (block.type === "tool_result" && block.is_error) {
    const text = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
    return [`! ${short(text.split("\n")[0] ?? "")}`];
  }
  return [];
}

/**
 * A stream-json line as an event, or undefined for any other line. A `permission_denied` event's
 * string `message` moves to `message_text`, so `message` is always the object form.
 */
export function parseEvent(line: string): StreamEvent | undefined {
  try {
    const event = JSON.parse(line) as StreamEvent;
    if (typeof event.message !== "string") return event;
    const { message, ...rest } = event;
    return { ...rest, message_text: message };
  } catch {
    return undefined;
  }
}

/** What a denied action was, in Claude Code's words. */
export const denial = (event: StreamEvent) => String(event.message_text ?? event.tool_name);

type Denied = { tool_name?: unknown; tool_input?: Record<string, unknown> };

/**
 * The actions a run was denied, each once: from its result's `permission_denials`, which name the
 * tool and its input, else Claude Code's messages. In `dontAsk` mode those messages are generic
 * ("Permission to use Bash has been denied because…"), so they never say which command.
 */
export function deniedActions(result: StreamEvent | undefined, messages: string[]): string[] {
  const denials = (result?.permission_denials ?? []) as Denied[];
  const named = denials.map((one) => toolCall(one.tool_name, one.tool_input));
  return [...new Set(named.length ? named : messages.map((text) => short(text, 120)))];
}

const content = (event: StreamEvent) => {
  const blocks = event.message?.content;
  return Array.isArray(blocks) ? blocks.flatMap(blockLines) : [];
};

function resultLines(event: StreamEvent): string[] {
  const cost = event.total_cost_usd?.toFixed(2) ?? "?";
  const end = `result: ${event.subtype}${event.is_error ? " (error)" : ""}, $${cost} estimated`;
  const denied = deniedActions(event, []).map((action) => `DENIED: ${action}`);
  return [...denied, end, ...(event.result ? event.result.split("\n") : [])];
}

/** The log lines of each kind of event, by `type` or `type/subtype`; other events add none. */
const LINES: Record<string, (event: StreamEvent) => string[]> = {
  "system/init": (event) => [`started: ${event.model}, session ${event.session_id}`],
  "system/permission_denied": (event) => [`DENIED: ${short(denial(event))}`],
  assistant: content,
  user: content,
  result: resultLines,
};

/** What a stream event adds to the plain-text run log: nothing for most bookkeeping events. */
export function logLines(event: StreamEvent): string[] {
  const lines = LINES[`${event.type}/${event.subtype}`] ?? LINES[String(event.type)];
  return lines?.(event) ?? [];
}
