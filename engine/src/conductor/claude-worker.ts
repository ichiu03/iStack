// The Claude Code worker: the exact headless flags (the allowed list the user signed off on
// 2026-12-17, in docs/plans/conductor-v1.md), its environment, and how its stream-json output
// reads in the run log. Flags checked against Claude Code 2.1.347 and
// https://code.claude.com/docs/en/cli-reference, /headless and /permissions.
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Attempt } from "../api.ts";
import { ghPath } from "../gh.ts";
import { SAID_ALL } from "./last-words.ts";

/** The built-in tools the worker has at all; every other tool is absent, not just denied. */
const TOOLS = ["Read", "Edit", "Write", "Glob", "Grep", "Bash", "WebSearch", "WebFetch", "Agent"];
const WEB = ["WebSearch", "WebFetch"];
/** Those a run that only looks has: `Write` only for its outbox. */
const LOOK_TOOLS = ["Read", "Write", "Glob", "Grep", "Bash"];

/**
 * What a benchmark run changes (engine/src/bench/): no web tools at all (`web` false), and no
 * `--effort`, so Claude Code's default applies (`effort` false). The conductor uses neither.
 * `agents` false leaves it no subagents (review/check-place.ts).
 * `playbooks` is the run's copy of pstack (playbooksDir), which the conductor gives: its file tools
 * may read it, never write it. Its shell needs sandboxFor's `readOnly` for that too. `plugin` has Claude
 * Code load that copy as a plugin, which `--restricted` still does for one named here: its agents are
 * there for the run to start as helpers, on the run's model and effort whatever they are started with.
 * `resume` is the
 * file of the conversation to go on with, as a copy under the run's own session. `look` is for a run that
 * only looks, the last look or one that plans: nothing but its outbox to write with any tool, and its
 * clone needs sandboxFor's `readOnly`.
 */
export interface WorkerOptions {
  web?: boolean;
  effort?: boolean;
  agents?: boolean;
  playbooks?: string;
  plugin?: boolean;
  resume?: string;
  look?: boolean;
  /** Claude Code's own stop, in dollars; none for a run on the Mac. */
  usd?: number;
}

/**
 * What sandboxed Bash may write and read besides its clone and outbox (see sandboxFor). For writing a denial
 * wins over any allowance; for reading, an allowance of what is in a denied folder wins (letIn).
 */
export interface Sandbox {
  allowWrite: string[];
  denyWrite: string[];
  allowRead: string[];
  denyRead: string[];
}

/**
 * What in the clone's git folder says where the repository is, holds its config or hooks, or
 * changes what git reads (grafts, shallow, alternates): nothing a commit writes.
 */
export const CLONE_GIT_DENIED = [
  "config",
  "commondir",
  "config.worktree",
  "hooks",
  "info",
  "shallow",
  "objects/info/alternates",
  "objects/info/http-alternates",
];

/**
 * Credentials and history under the home folder. `blockReadsOutsideWorkingDirectories` already
 * hides the home folder from sandboxed commands; these stay hidden whatever re-opens it.
 */
export const HOME_SECRETS = [
  ".gitconfig",
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".config/gcloud",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pypirc",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".git-credentials",
  ".config/git/credentials",
  ".config/gh",
  ".claude",
  "Library/Keychains",
  ".zsh_history",
  ".bash_history",
];

/**
 * The run's sandbox: besides its clone (its working folder) and outbox, it may write and read
 * only its own temp folder `tmp`, but for what its programs are found and told by there
 * (RUN_TEMP_DENIED); never the clone's CLONE_GIT_DENIED; and it can neither read nor
 * write the engine's own state (`engineFiles`: the mirrors, the ticket store, the ledger, the
 * settings), wherever it is, nor read HOME_SECRETS. Nor Claude Code's shared temp folder
 * (SHARED_TEMP), which holds the user's own sessions' files: the run's Claude Code has its own
 * (claudeTemp). `readOnly` are folders opened with `--add-dir` for reading only: Claude Code lets
 * the shell write to any it opens, whatever the files' modes, so each needs its denial here.
 * `answers` is a folder only its commands read (answersDir, proof-desk.ts), which it may not write either.
 */
export function sandboxFor(
  clone: string,
  tmp: string,
  engineFiles: string[],
  readOnly: string[] = [],
  answers: string[] = [],
): Sandbox {
  return {
    allowWrite: [tmp],
    denyWrite: [
      ...CLONE_GIT_DENIED.map((name) => `${clone}/.git/${name}`),
      ...RUN_TEMP_DENIED.map((name) => `${tmp}/${name}`),
      ...engineFiles,
      ...SHARED_TEMP,
      ...readOnly,
      ...answers,
    ],
    allowRead: [tmp, ...answers],
    denyRead: [...engineFiles, ...HOME_SECRETS.map((name) => `~/${name}`), ...SHARED_TEMP],
  };
}

/**
 * Where a Mac keeps which program its `git`, `make` and `cc` stand for: paths of tools, nothing of anyone's work.
 * Unread, each of their calls takes over a second and prints errors.
 */
const toolPaths = () => (process.platform === "darwin" ? [join(tmpdir(), "xcrun_db")] : []);

/**
 * The sandbox with whole folders shut for reading, `own` in them let back in: what is a repo's own is named to
 * its agent, and what is another's never is (kept-places.ts).
 */
export const letIn = (sandbox: Sandbox, shut: string[], own: string[]): Sandbox =>
  shut.length === 0
    ? sandbox
    : {
        ...sandbox,
        denyRead: [...sandbox.denyRead, ...shut],
        allowRead: [...new Set([...sandbox.allowRead, ...own, ...toolPaths()])],
      };

/** Claude Code's default temp folder, shared by every session of this user. */
export const SHARED_TEMP = ["/tmp", "/private/tmp"].map(
  (dir) => `${dir}/claude-${process.getuid?.()}`,
);

/** Where the runs' and tries' temp folders for Claude Code are. ISTACK_CLAUDE_TEMP, for tests, names another. */
export const claudeTemps = () => process.env.ISTACK_CLAUDE_TEMP || "/tmp";

/**
 * The run's own temp folder for Claude Code (`CLAUDE_CODE_TMPDIR`; it adds `claude-<uid>`), so
 * its sandboxed commands' TMPDIR is there, not in SHARED_TEMP. Short on purpose: with a long
 * override Claude Code falls back to the shared folder (probe 10). From the session id, so a
 * restarted engine can remove it.
 */
export const claudeTemp = (session: string) => `${claudeTemps()}/ist-${session.slice(0, 8)}`;

/** The one host sandboxed Bash may reach: the npm registry, for `pnpm install`. */
export const SANDBOX_HOSTS = ["registry.npmjs.org"];

/**
 * Settings for the run only. `--restricted` makes Claude Code load just these and managed
 * settings (none of the user's or the project's allow rules, hooks, plugins or MCP servers), and
 * these keep its file tools inside the clone and its outbox, bypass and auto mode off, and no
 * AI attribution in commits (the user's rule; `--restricted` drops the user's own setting, so
 * Claude Code's default Co-Authored-By trailer would come back). Bash commands and everything
 * they start run in Claude Code's sandbox (https://code.claude.com/docs/en/sandboxing): writes
 * only in the clone, the outbox and `allowWrite`, never in `denyWrite`; reads never of `denyRead`
 * or the rest of the home folder; network only to SANDBOX_HOSTS; no command excluded, no unsandboxed retry, and a run refused rather than
 * unsandboxed if the sandbox can't start. No hook runs, a plugin's included, as one would run outside
 * the sandbox. `helpers` is the model and effort every helper runs on, over what it is started with and
 * what its own file names, which in pstack's is a model only Cursor has.
 */
export function workerSettings(
  sandbox: Sandbox,
  helpers?: Pick<Attempt, "model" | "effort">,
): string {
  return JSON.stringify({
    ...(helpers && {
      env: {
        CLAUDE_CODE_SUBAGENT_MODEL: helpers.model,
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
        CLAUDE_CODE_EFFORT_LEVEL: helpers.effort,
      },
    }),
    disableAllHooks: true,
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
      credentials: { envVars: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", mode: "deny" }] },
    },
  });
}

/**
 * The run's own folder outside the clone, beside its log: the one other place the worker may
 * write (`--add-dir`). It leaves the PR it asks for there, and the engine opens it (run.ts).
 */
export const outbox = (log: string) => log.replace(/\.log$/, ".out");
/**
 * The run's own temp folder, beside its log: its TMPDIR, caches, package store and an empty npm
 * config, the only place outside its clone and outbox sandboxed commands may write (runEnv).
 */
export const runTemp = (log: string) => log.replace(/\.log$/, ".tmp");
/** The run's own copy of pstack's playbooks and skills, beside its log (placePlaybooks): read-only. */
export const playbooksDir = (log: string) => log.replace(/\.log$/, ".playbooks");
/** The PR the worker asks for: its title (first line) and its body, in the outbox. */
export const prFiles = (log: string) => ({
  title: `${outbox(log)}/pr-title.txt`,
  body: `${outbox(log)}/pr-body.md`,
});
/** Where it says which of its small parts' noes that PR puts right (piece-take.ts). */
export const rightsFile = (log: string) => `${outbox(log)}/pr-rights.json`;
/** What else it may hand in there: why its ticket can't be done, other problems, questions of taste, disputes, and why its change is trivial. */
export const saidFiles = (log: string) => ({
  problem: `${outbox(log)}/ticket-problem.md`,
  drafts: `${outbox(log)}/drafts.md`,
  taste: `${outbox(log)}/taste.json`,
  disputed: `${outbox(log)}/disputed.md`,
  trivial: `${outbox(log)}/trivial.md`,
});
/** Where it leaves its edit of the skill that proves a change (skill-edit.ts). */
export const skillEditFile = (log: string) => `${outbox(log)}/skill-edit.json`;
/** Where a last look says what it found. */
export const lookFile = (log: string) => `${outbox(log)}/last-look.md`;
/** Where a run that only plans writes its plan. */
export const planFile = (log: string) => `${outbox(log)}/plan.md`;
/**
 * What the engine notes beside a run's log as it starts: the default branch's commit and the ticket's
 * text then (a hash), to tell a later run what changed since.
 */
export const startFile = (log: string) => log.replace(/\.log$/, ".start.json");

/** Read-only git, and commits to the worker's own branch. The engine pushes, never the worker. */
const GIT = ["status", "diff", "log", "show", "add", "commit", "restore", "rm", "mv", "rev-parse"];

const GIT_READS = ["status", "diff", "log", "show", "rev-parse"];

/**
 * `package.json` scripts a worker never runs: they start the app or engine, or package it, or
 * (`e2e`) launch the app; e2e tests of a worker's code run only in CI.
 */
const ENGINE_SCRIPTS = new Set([
  "start",
  "engine",
  "ledger",
  "conductor",
  "package",
  "e2e",
  "e2e:mac",
]);

/** The scripts a worker may run with pnpm. */
export const workerScripts = (scripts: string[]) =>
  scripts.filter((name) => !ENGINE_SCRIPTS.has(name));

/** Those of a project's `package.json`, by its `scripts`. */
export const scriptsOf = ({ scripts = {} }: { scripts?: Record<string, string> }) =>
  workerScripts(Object.keys(scripts).filter((name) => /^[\w:.-]+$/.test(name)));

/** Running the project's scripts and files. */
const runsScripts = (scripts: string[]) => [
  ...workerScripts(scripts).flatMap((name) => [`Bash(pnpm ${name} *)`, `Bash(pnpm run ${name} *)`]),
  "Bash(node *)",
];

/** What a run that only looks may do: read, run the project's scripts and files, and write in its outbox,
 * which takes both rules (allowedTools), though it has no Edit tool. */
const lookTools = (scripts: string[], outboxDir: string) => [
  `Edit(/${outboxDir}/**)`,
  `Write(/${outboxDir}/**)`,
  ...runsScripts(scripts),
  ...GIT_READS.map((command) => `Bash(git ${command} *)`),
];

/**
 * What the worker may do without asking; in `dontAsk` mode everything else is denied. File reads
 * and the built-in read-only commands in the clone need no rule. Writes name their folders,
 * the clone (`/**`, relative to it) and the outbox (`//` and its absolute path), because
 * Claude Code also adds `Edit` allow rules to the sandbox's `allowWrite`, so `Edit(*)` could widen
 * it. `Write` rules too: in Claude Code 2.1.347 `Edit` rules alone left Write denied. A command
 * is allowed only as written: `git -C`, `sh -c` and absolute paths match nothing here, so they
 * are denied. No gh at all: the brief carries the issue, and the engine opens the PR.
 */
export function allowedTools(scripts: string[], outboxDir: string, web = true): string[] {
  const writes = ["/**", `/${outboxDir}/**`];
  return [
    ...writes.flatMap((path) => [`Edit(${path})`, `Write(${path})`]),
    ...(web ? WEB : []),
    "Agent",
    "Bash(pnpm install *)",
    ...runsScripts(scripts),
    ...GIT.map((command) => `Bash(git ${command} *)`),
    "Bash(git branch --show-current)",
  ];
}

/**
 * Services that deploy or message people when an address is only read, which is all WebFetch does. It
 * runs outside the sandbox, whose network rules stop the rest. A net for the known ones: any site may.
 */
const GET_HOOKS = [
  "api.vercel.com",
  "api.render.com",
  "hooks.zapier.com",
  ...["eu1", "eu2", "us1", "us2"].map((zone) => `hook.${zone}.make.com`),
  "maker.ifttt.com",
  "api.telegram.org",
  "ntfy.sh",
];

/**
 * Denied even where an allow rule would match: sending data out, pushing and gh (the engine
 * pushes and opens the PR), git writing files anywhere (`--output`), editing Claude
 * Code's or git's own files in the clone, and running code that isn't a project file. Bash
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
  ...GET_HOOKS.map((host) => `WebFetch(domain:${host})`),
  "Edit(/.claude/**)",
  "Edit(/.git)",
  "Edit(/.git/**)",
];

type Run = Pick<Attempt, "model" | "effort" | "session" | "log">;

/**
 * `claude`'s arguments for a run. The brief goes on stdin. Never a skip-permissions or bypass
 * mode: `dontAsk` denies whatever the allowed list doesn't cover, and with `--permission-prompts
 * none` nothing waits for an answer. `usd` is Claude Code's own stop, for a run in the cloud or of the
 * benchmark alone: one on the Mac has the daily limit (pause.ts).
 */
export function claudeArgs(
  run: Run,
  scripts: string[],
  sandbox: Sandbox,
  options: WorkerOptions = {},
): string[] {
  const { web = true, effort = true, agents = true, look = false } = options;
  const { playbooks, plugin = false, resume, usd } = options;
  const tools = look
    ? LOOK_TOOLS
    : TOOLS.filter((tool) => (web || !WEB.includes(tool)) && (agents || tool !== "Agent"));
  const allowed = look
    ? lookTools(scripts, outbox(run.log))
    : allowedTools(scripts, outbox(run.log), web);
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--restricted",
    "--tools",
    tools.join(","),
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--strict-mcp-config",
    "--settings",
    workerSettings(sandbox, plugin ? run : undefined),
    "--add-dir",
    outbox(run.log),
    ...(playbooks ? [playbooks] : []),
    ...(playbooks && plugin ? ["--plugin-dir", playbooks] : []),
    "--model",
    run.model,
    ...(effort ? ["--effort", run.effort] : []),
    // A copy, so the one kept stays as it was; Claude Code takes a session id of ours only for one.
    ...(resume ? ["--resume", resume, "--fork-session"] : []),
    "--session-id",
    run.session,
    ...(usd === undefined ? [] : ["--max-budget-usd", usd.toFixed(2)]),
    "--allowedTools",
    ...allowed,
    "--disallowedTools",
    ...DENIED,
    ...(playbooks ? [`Edit(/${playbooks}/**)`, `Write(/${playbooks}/**)`] : []),
  ];
}

/**
 * The environment for the engine's own tools (git, gh): the engine's, without Electron's
 * run-as-Node switch, with the folders gh and claude install to added to PATH, since an app
 * launched from Finder has only the system PATH.
 */
export function toolEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _, ...rest } = env;
  return { ...rest, PATH: [ghPath(env.PATH), join(homedir(), ".local", "bin")].join(delimiter) };
}

/**
 * The only variables a worker gets from the engine (plus `LC_*`), so no token in the engine's
 * environment (`GH_TOKEN`, `AWS_*`, an API key) reaches it. `CLAUDE_CODE_OAUTH_TOKEN` is claude's
 * own login where it signs in that way; Claude Code never passes it to Bash or hooks (docs:
 * https://code.claude.com/docs/en/env-vars, "What the subprocess environment scrub removes"),
 * and the sandbox denies it to sandboxed commands as well (workerSettings).
 */
export const WORKER_VARIABLES = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TERM",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/**
 * The worker's environment: WORKER_VARIABLES and `LC_*` from toolEnv, nothing else (none of
 * Claude Code's session variables, no `ANTHROPIC_` key: runs bill the user's plan, never the
 * API). Node's own fetch uses the sandbox's network proxy only when told to.
 */
export function workerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const passed = (name: string) => WORKER_VARIABLES.includes(name) || name.startsWith("LC_");
  const kept = Object.entries(toolEnv(env)).filter(([name]) => passed(name));
  return { ...Object.fromEntries(kept), NODE_USE_ENV_PROXY: "1" };
}

/** The folders of a PATH that mean the same wherever a program is run: an empty one is that place. */
const wholePaths = (path = "") => path.split(delimiter).filter(isAbsolute);

/**
 * The claude process's environment (workerEnv) for a run whose temp folder is `tmp` and clone
 * `clone`: temp, npm's and pnpm's caches and store and corepack all there, never the user's;
 * npm's user config an empty file there; the `pnpm` there first on PATH, with the clone as its
 * workspace (it would otherwise look in folders the sandbox hides); and git told, whatever any
 * config says, to run no hooks and no fsmonitor. Claude Code sets its sandboxed commands' TMPDIR
 * to its own session temp folder whatever this says (probe 9). Claude Code waits for helpers still at
 * work in the background, however long the lead has been quiet: by default it stops them after 10
 * minutes. A run nothing is heard of, helpers included, is stopped as gone quiet all the same.
 */
export function runEnv(
  env: NodeJS.ProcessEnv,
  tmp: string,
  clone: string,
  session: string,
): NodeJS.ProcessEnv {
  const base = workerEnv(env);
  return {
    ...base,
    CLAUDE_CODE_TMPDIR: claudeTemp(session),
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
    PATH: [join(tmp, "bin"), ...wholePaths(base.PATH)].join(delimiter),
    pnpm_config_workspace_dir: clone,
    TMPDIR: join(tmp, "tmp"),
    XDG_CACHE_HOME: join(tmp, "cache"),
    XDG_CONFIG_HOME: join(tmp, "config"),
    XDG_DATA_HOME: join(tmp, "data"),
    XDG_STATE_HOME: join(tmp, "state"),
    COREPACK_HOME: join(tmp, "corepack"),
    NPM_CONFIG_USERCONFIG: join(tmp, "npmrc"),
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    npm_config_cache: join(tmp, "npm-cache"),
    pnpm_config_store_dir: join(tmp, "pnpm-store"),
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.fsmonitor",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_1: "/dev/null",
  };
}

/** The folders runEnv names, made before the run (0700), and its empty npm config. */
export const RUN_TEMP_DIRS = [
  "tmp",
  "cache",
  "config",
  "data",
  "state",
  "corepack",
  "npm-cache",
  "pnpm-store",
  "config/pnpm",
];

/**
 * What the engine puts in a run's temp folder for it to run on, and nothing in the sandbox may write:
 * the programs first on its PATH, the folder npm runs in, and what npm, git and pnpm are told by. The
 * code of the change could otherwise plant a `node` there, for the next command to run.
 */
const RUN_TEMP_DENIED = ["bin", "npm", "npmrc", "gitconfig", "config/pnpm"];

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

/** What ended a run, as its result event has it (Claude Code 2.1.347, seen against a fake API). */
export type ResultEvent = StreamEvent & {
  terminal_reason?: string;
  api_error_status?: number | null;
  api_error?: string;
};

const API_FAILURES: [(status: number, error?: string) => boolean, string][] = [
  [(status) => status === 429, "a usage limit"],
  [(status) => status === 401 || status === 403, "a refused login"],
  [(status, error) => status >= 500 || error === "connection_failed", "an API outage"],
];

/**
 * Why the API, not the work, ended the run: the plan's usage limit, a refused login, or an outage
 * after Claude Code's own retries. Only what the result event says outright: a request the API
 * called invalid (a prompt grown too long, say) stays the attempt's failure.
 */
export function apiFailure(result: ResultEvent | undefined): string | null {
  if (!result?.is_error || result.terminal_reason !== "api_error") return null;
  const why = API_FAILURES.find(([is]) => is(result.api_error_status ?? 0, result.api_error))?.[1];
  return why ? `${why}: ${String(result.result ?? "no message").split("\n")[0]}` : null;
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

function resultLines(event: StreamEvent, resumed: boolean): string[] {
  const cost = event.total_cost_usd?.toFixed(2) ?? "?";
  const whole = resumed ? " for the whole conversation, its earlier runs included" : "";
  const end = `result: ${event.subtype}${event.is_error ? " (error)" : ""}, $${cost} estimated${whole}`;
  const denied = deniedActions(event, []).map((action) => `DENIED: ${action}`);
  return [...denied, end, ...(event.result ? event.result.split("\n") : []), SAID_ALL];
}

/** The log lines of each kind of event, by `type` or `type/subtype`; other events add none. */
const LINES: Record<string, (event: StreamEvent, resumed: boolean) => string[]> = {
  "system/init": (event) => [`started: ${event.model}, session ${event.session_id}`],
  "system/permission_denied": (event) => [`DENIED: ${short(denial(event))}`],
  assistant: content,
  user: content,
  result: resultLines,
};

/**
 * What a stream event adds to the plain-text run log: nothing for most bookkeeping events. A `resumed`
 * run's Claude Code reports the cost of the whole conversation, so the log says that.
 */
export function logLines(event: StreamEvent, resumed = false): string[] {
  const lines = LINES[`${event.type}/${event.subtype}`] ?? LINES[String(event.type)];
  return lines?.(event, resumed) ?? [];
}
