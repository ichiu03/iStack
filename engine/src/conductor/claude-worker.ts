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
 * Where sandboxed Bash may write besides the worktree and the outbox: the parts of the checkout's
 * `.git` a commit on the run's branch writes (see sandboxWrites).
 */
export interface Sandbox {
  allowWrite: string[];
}

/** The parts of `gitDir` (the checkout's) that committing on `branch` in `worktree` writes. */
export function sandboxWrites(gitDir: string, worktree: string, branch: string): string[] {
  const refs = branch.split("/").slice(0, -1).join("/");
  return [
    `${gitDir}/objects`,
    `${gitDir}/worktrees/${worktree.split("/").at(-1)}`,
    `${gitDir}/refs/heads/${refs}`,
    `${gitDir}/logs/refs/heads/${refs}`,
  ];
}

/** Hosts sandboxed Bash may reach: the npm registry (`pnpm install`) and GitHub. */
export const SANDBOX_HOSTS = ["registry.npmjs.org", "github.com", "api.github.com"];

/**
 * Commands that run outside the sandbox: gh's views, because gh can't verify TLS inside it on
 * macOS (docs/proof/conductor-dispatch/sandbox.md). The allowed list keeps gh to these anyway.
 */
const UNSANDBOXED = ["gh pr view *", "gh issue view *"];

/**
 * Settings for the run only. `--restricted` makes Claude Code load just these and managed
 * settings (none of the user's or the project's allow rules, hooks, plugins or MCP servers), and
 * these keep its file tools inside the worktree and its outbox, bypass and auto mode off, and no
 * AI attribution in commits (the user's rule; `--restricted` drops the user's own setting, so
 * Claude Code's default Co-Authored-By trailer would come back). With a sandbox, Bash commands
 * and what they start run in Claude Code's sandbox (https://code.claude.com/docs/en/sandboxing):
 * writes only in the worktree, the outbox, temp and `allowWrite`, network only to SANDBOX_HOSTS,
 * no unsandboxed retry, and a run refused rather than unsandboxed if the sandbox can't start.
 */
export function workerSettings(sandbox: Sandbox | null): string {
  return JSON.stringify({
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      disableBypassPermissionsMode: "disable",
    },
    disableAutoMode: "disable",
    attribution: { commit: "", pr: "" },
    ...(sandbox && {
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
        autoAllowBashIfSandboxed: false,
        excludedCommands: UNSANDBOXED,
        filesystem: { allowWrite: sandbox.allowWrite },
        network: { allowedDomains: SANDBOX_HOSTS },
      },
    }),
  });
}

/**
 * The run's own folder outside the worktree, beside its log: the one other place the worker may
 * write (`--add-dir`). It leaves the PR it asks for there, and the engine opens it (run.ts).
 */
export const outbox = (log: string) => log.replace(/\.log$/, ".out");
/** The PR the worker asks for: its title (first line) and its body, in the outbox. */
export const prFiles = (log: string) => ({
  title: `${outbox(log)}/pr-title.txt`,
  body: `${outbox(log)}/pr-body.md`,
});

/** Read-only git, and commits to the worker's own branch. The engine pushes, never the worker. */
const GIT = ["status", "diff", "log", "show", "add", "commit", "restore", "rm", "mv", "rev-parse"];

/** `package.json` scripts a worker never runs: they start the app or engine, or package it. */
const ENGINE_SCRIPTS = new Set(["start", "engine", "ledger", "conductor", "package", "e2e:mac"]);

/** The scripts a worker may run with pnpm. */
export const workerScripts = (scripts: string[]) =>
  scripts.filter((name) => !ENGINE_SCRIPTS.has(name));

/**
 * What the worker may do without asking; in `dontAsk` mode everything else is denied. File reads
 * and the built-in read-only commands in the worktree need no rule. Both `Edit(*)` and `Write(*)`:
 * in Claude Code 2.1.347 `Edit(*)` alone left Write denied (seen in a real run). A command is
 * allowed only as written: `git -C`, `sh -c` and absolute paths match nothing here, so they are
 * denied.
 */
export function allowedTools(scripts: string[]): string[] {
  return [
    "Edit(*)",
    "Write(*)",
    "WebSearch",
    "WebFetch",
    "Agent",
    "Bash(pnpm install *)",
    ...workerScripts(scripts).flatMap((name) => [
      `Bash(pnpm ${name} *)`,
      `Bash(pnpm run ${name} *)`,
    ]),
    "Bash(node *)",
    ...GIT.map((command) => `Bash(git ${command} *)`),
    "Bash(git branch --show-current)",
    "Bash(gh pr view *)",
    "Bash(gh issue view *)",
  ];
}

/** gh commands that write to GitHub. */
const GH_WRITES = [
  "api",
  "label",
  "issue edit",
  "issue comment",
  "pr create",
  "pr edit",
  "pr merge",
  "pr comment",
];

/**
 * Denied even where an allow rule would match: sending data out, pushing and every GitHub write
 * (the engine pushes and opens the PR), git writing files anywhere (`--output`), editing Claude
 * Code's or git's own files in the worktree, and running code that isn't a project file. Bash
 * rules match command text, so these are defence in depth, not a boundary (docs: "What a Bash
 * rule doesn't match").
 */
export const DENIED = [
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(git push *)",
  "Bash(git * --output*)",
  ...GH_WRITES.map((command) => `Bash(gh ${command} *)`),
  "Bash(node *-e *)",
  "Bash(node *--eval*)",
  "Bash(node *-p *)",
  "Bash(node *--print*)",
  "Bash(pnpm exec *)",
  "Bash(pnpm dlx *)",
  "Bash(pnpm publish *)",
  "Edit(/.claude/**)",
  "Edit(/.git)",
  "Edit(/.git/**)",
];

type Run = Pick<Attempt, "model" | "effort" | "session" | "log">;

/**
 * `claude`'s arguments for a run. The brief goes on stdin. Never a skip-permissions or bypass
 * mode: `dontAsk` denies whatever the allowed list doesn't cover, and with `--permission-prompts
 * none` nothing waits for an answer. `--max-budget-usd` is Claude Code's own stop at the hard
 * dollar budget, behind the conductor's.
 */
export function claudeArgs(
  run: Run,
  hardUsd: number,
  scripts: string[],
  sandbox: Sandbox | null,
): string[] {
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
    workerSettings(sandbox),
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
    ...allowedTools(scripts),
    "--disallowedTools",
    ...DENIED,
  ];
}

/** Variables the worker keeps although their names say Claude: its config, and its login. */
const KEPT = new Set(["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]);

/**
 * The worker's environment: the engine's, minus Claude Code's own session variables (an engine
 * started from a Claude Code session would pass them on), every `ANTHROPIC_` one (an API key or
 * endpoint: runs bill the user's plan, never the API) and Electron's run-as-Node switch, with the
 * folders gh and claude install to added to PATH, since an app launched from Finder has only the
 * system PATH. Node's own fetch uses the sandbox's network proxy only when told to.
 */
export function workerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dropped = (name: string) =>
    name === "ELECTRON_RUN_AS_NODE" ||
    name.startsWith("ANTHROPIC_") ||
    (name.startsWith("CLAUDE") && !KEPT.has(name));
  const kept = Object.entries(env).filter(([name]) => !dropped(name));
  const path = [ghPath(env.PATH), join(homedir(), ".local", "bin")].join(delimiter);
  return { ...Object.fromEntries(kept), PATH: path, NODE_USE_ENV_PROXY: "1" };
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
