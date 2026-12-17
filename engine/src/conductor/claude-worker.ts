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
 * What sandboxed Bash may write besides the worktree, the outbox and temp, and what it may not
 * even there (see sandboxWrites).
 */
export interface Sandbox {
  allowWrite: string[];
  denyWrite: string[];
}

/**
 * What in the checkout's git folder holds the user's checkout and refs, or changes what git
 * reads: HEAD and its kin, the index, packed refs, refs other than branches (replace refs swap
 * objects), grafts and shallow, info (attributes, excludes) and submodules' repositories.
 */
const GIT_STATE = [
  "HEAD",
  "ORIG_HEAD",
  "FETCH_HEAD",
  "MERGE_HEAD",
  "index",
  "packed-refs",
  "shallow",
  "info",
  "modules",
  "refs/tags",
  "refs/remotes",
  "refs/replace",
  "refs/notes",
  "refs/stash",
];

/**
 * The parts of the checkout's git folder (`gitDir`) that a commit on `branch` writes, from the
 * worktree whose own folder in it is `adminDir`: objects, that folder, and the branch's ref, its
 * lock and its log. Claude Code itself also opens most of the repository's git folder to
 * sandboxed commands (docs/proof/conductor-dispatch/sandbox/), so the rest is denied by name, and
 * a denial wins over any allowance: the files in `adminDir` that say where the repository is
 * (`commondir`, `gitdir`) or hold config (`config.worktree`), the user's HEAD and the other
 * state in GIT_STATE, and every other branch the checkout has (`branches`, full ref names). The
 * sandbox protects `config` and `hooks` on its own.
 */
export function sandboxWrites(
  gitDir: string,
  adminDir: string,
  branch: string,
  branches: string[],
): Sandbox {
  const others = branches.filter((ref) => ref !== `refs/heads/${branch}`);
  return {
    allowWrite: [
      `${gitDir}/objects`,
      adminDir,
      `${gitDir}/refs/heads/${branch}`,
      `${gitDir}/refs/heads/${branch}.lock`,
      `${gitDir}/logs/refs/heads/${branch}`,
    ],
    denyWrite: [
      ...["commondir", "gitdir", "config.worktree"].map((name) => `${adminDir}/${name}`),
      ...GIT_STATE.map((name) => `${gitDir}/${name}`),
      ...others.map((ref) => `${gitDir}/${ref}`),
    ],
  };
}

/** The one host sandboxed Bash may reach: the npm registry, for `pnpm install`. */
export const SANDBOX_HOSTS = ["registry.npmjs.org"];

/**
 * Settings for the run only. `--restricted` makes Claude Code load just these and managed
 * settings (none of the user's or the project's allow rules, hooks, plugins or MCP servers), and
 * these keep its file tools inside the worktree and its outbox, bypass and auto mode off, and no
 * AI attribution in commits (the user's rule; `--restricted` drops the user's own setting, so
 * Claude Code's default Co-Authored-By trailer would come back). Bash commands and everything
 * they start run in Claude Code's sandbox (https://code.claude.com/docs/en/sandboxing): writes
 * only in the worktree, the outbox, temp and `allowWrite`, never in `denyWrite`; network only to
 * SANDBOX_HOSTS; no command excluded, no unsandboxed retry, and a run refused rather than
 * unsandboxed if the sandbox can't start.
 */
export function workerSettings(sandbox: Sandbox): string {
  return JSON.stringify({
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      disableBypassPermissionsMode: "disable",
    },
    disableAutoMode: "disable",
    attribution: { commit: "", pr: "" },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      filesystem: sandbox,
      network: { allowedDomains: SANDBOX_HOSTS },
    },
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
 * and the built-in read-only commands in the worktree need no rule. Writes name their folders,
 * the worktree (`/**`, relative to it) and the outbox (`//` and its absolute path), because
 * Claude Code also adds `Edit` allow rules to the sandbox's `allowWrite`, so `Edit(*)` could widen
 * it. `Write` rules too: in Claude Code 2.1.347 `Edit` rules alone left Write denied. A command
 * is allowed only as written: `git -C`, `sh -c` and absolute paths match nothing here, so they
 * are denied. No gh at all: the brief carries the issue, and the engine opens the PR.
 */
export function allowedTools(scripts: string[], outboxDir: string): string[] {
  const writes = ["/**", `/${outboxDir}/**`];
  return [
    ...writes.flatMap((path) => [`Edit(${path})`, `Write(${path})`]),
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
  ];
}

/**
 * Denied even where an allow rule would match: sending data out, pushing and gh (the engine
 * pushes and opens the PR), git writing files anywhere (`--output`), editing Claude
 * Code's or git's own files in the worktree, and running code that isn't a project file. Bash
 * rules match command text, so these are defence in depth, not a boundary (docs: "What a Bash
 * rule doesn't match").
 */
export const DENIED = [
  "Bash(curl *)",
  "Bash(wget *)",
  "Bash(git push *)",
  "Bash(git * --output*)",
  "Bash(gh *)",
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
  sandbox: Sandbox,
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
    ...allowedTools(scripts, outbox(run.log)),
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
