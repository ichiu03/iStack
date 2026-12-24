// Where the fresh agent works (fresh-agent.ts), behind one small interface, `CheckPlace`, so a GitHub
// job (cloud-run.yml) can take its two steps later. This one is the engine's own machine: a folder of
// its own under the engine's home, and headless Claude Code in the same confinement as a worker
// (conductor/claude-worker.ts). The PR's code runs there with no login: the engine gives it an
// allowlisted environment, and the sandbox hides the home folder, the engine's files and claude's
// login, and lets it reach only the npm registry.
//
// The room, `<checksDir>/<pid>-<start of the session>/`. Short on purpose: Claude Code's sandbox makes
// sockets in the temp folder in it, and with too long a path every command is refused.
//   plan/     the first step's working folder: the ticket, and nothing of the change
//   work/     the second's: `before/` and `after/`, the two versions
//   run.given/ what it is handed, which its shell can't write: the change's data and its own checks
//   run.out/  its scratch folder; run.tmp/ its temp folder, caches and package store
import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  descendants,
  preinstall,
  preinstallEnv,
  signal as signalAll,
  sweep,
} from "../conductor/claude-adapter.ts";
import {
  claudeArgs,
  claudeTemp,
  HOME_SECRETS,
  outbox,
  parseEvent,
  runEnv,
  runTemp,
  type Sandbox,
  sandboxFor,
  workerScripts,
} from "../conductor/claude-worker.ts";
import { makeTemp, packageJson } from "../conductor/isolation.ts";
import { CHECK_SCHEMA, type CheckPlan, PLAN_SCHEMA } from "./check-answer.ts";
import type { Ran } from "./check-proof.ts";
import {
  askClaude,
  DENIED_TOOLS,
  type GroupRun,
  readClaudeResult,
  runGroup,
  ticketText,
  writeReviewFolder,
} from "./claude.ts";
import type { AdapterAnswer, ReviewInput } from "./port.ts";

/** One step's question. */
export interface Step {
  system: string;
  brief: string;
  usd: number;
}

/** What the second step answered, with what it really did, as Claude Code recorded it. */
export interface Checked {
  answer: AdapterAnswer;
  ran: Ran[];
  /** The two versions' own files that aren't as they were given any more. */
  changed: string[];
}

export interface CheckPlace {
  /** The folders its briefs name: the old version, what the second step is handed, its scratch. */
  readonly before: string;
  readonly given: string;
  readonly scratch: string;
  /** The first step: the ticket and the old version, and nothing of the change. */
  plan(step: Step): Promise<AdapterAnswer>;
  /** Brings in the change, and the plan's files; answers what of the packages is there, in words. */
  bring(files: CheckPlan["files"]): Promise<string>;
  /** The second step: runs both versions. */
  check(step: Step): Promise<Checked>;
  /** Every program the second step wrote, as text: the agent's own check code. */
  readonly wrote: string[];
  close(): Promise<void>;
}

export interface PlaceOptions {
  /** Where rooms are made: the engine's own home, which no worker can read. */
  checksDir: string;
  model: string;
  effort: string;
  command: string;
  env: NodeJS.ProcessEnv;
  /** The engine's state files, denied to the agent and all it runs. */
  engineFiles: string[];
  /** The sandbox as this machine can enforce it (bench/container.ts's linuxSandbox). */
  confine?: (sandbox: Sandbox, work: string) => Sandbox;
}

export type OpenPlace = (
  input: ReviewInput,
  started?: (pid: number) => void,
) => Promise<CheckPlace>;

const GONE = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
/** A room's name, with the start of its session's id, which is all claudeTemp goes by. */
const ROOM = /^(\d+)-([0-9a-f]{8})$/;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Removes the rooms of engines that are gone. */
async function dropLeft(checksDir: string): Promise<void> {
  for (const name of await readdir(checksDir)) {
    const [, pid, session = ""] = ROOM.exec(name) ?? [];
    if (!pid || Number(pid) === process.pid || alive(Number(pid))) continue;
    await rm(claudeTemp(session), GONE);
    await rm(join(checksDir, name), GONE);
  }
}

/**
 * The first step's settings: it reads its working folders and nothing else of the machine, so not
 * the change either, wherever that is.
 */
const planSettings = (engineFiles: string[]) =>
  JSON.stringify({
    permissions: {
      deny: [
        ...DENIED_TOOLS,
        "Skill",
        ...HOME_SECRETS.flatMap((name) => [`Read(~/${name})`, `Read(~/${name}/**)`]),
        ...engineFiles.map((file) => `Read(/${file})`),
      ],
      blockReadsOutsideWorkingDirectories: true,
      disableBypassPermissionsMode: "disable",
    },
    disableAutoMode: "disable",
    sandbox: {
      ...{ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false },
      network: { allowedDomains: [] },
    },
  });

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: { command?: unknown; content?: unknown; new_string?: unknown };
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
    : String(content ?? "");

/** Reads the second step's stream: each shell command with its answer, and each program it wrote. */
class Heard {
  readonly #asked = new Map<string, Ran>();
  readonly #wrote: string[];
  readonly #refused = new Set<string>();

  constructor(wrote: string[]) {
    this.#wrote = wrote;
  }

  /** The commands that ran; one refused never did. */
  get ran(): Ran[] {
    return [...this.#asked].flatMap(([id, one]) => (this.#refused.has(id) ? [] : [one]));
  }

  /** Takes in a line; whether it is the result. */
  readonly line = (line: string): boolean => {
    const event = parseEvent(line);
    if (event?.type === "result") {
      const denied = (event.permission_denials ?? []) as { tool_use_id?: string }[];
      for (const { tool_use_id } of denied) if (tool_use_id) this.#refused.add(tool_use_id);
      return true;
    }
    const blocks = event?.message?.content;
    if (Array.isArray(blocks)) for (const block of blocks as Block[]) this.#block(block);
    return false;
  };

  #block({ type, id = "", input = {}, tool_use_id = "", is_error, content }: Block): void {
    if (type === "tool_use") {
      const { command, content: file, new_string: edit } = input;
      for (const text of [file, edit]) if (typeof text === "string") this.#wrote.push(text);
      if (typeof command !== "string") return;
      this.#asked.set(id, { command, output: "", failed: true });
      // A script typed into the shell: all but the line that is the command itself.
      this.#wrote.push(command.split("\n").slice(1).join("\n"));
    }
    const asked = type === "tool_result" ? this.#asked.get(tool_use_id) : undefined;
    if (asked) Object.assign(asked, { output: textOf(content), failed: is_error === true });
  }
}

/** The files under `given` that `now` lacks or holds changed. Files only `now` has are builds. */
async function changedFiles(given: string, now: string): Promise<string[]> {
  const files = (await readdir(given, { recursive: true, withFileTypes: true })).filter((one) =>
    one.isFile(),
  );
  const changed: string[] = [];
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name).slice(given.length + 1);
    const [was, is] = await Promise.all([
      readFile(join(given, path)),
      readFile(join(now, path)).catch(() => null),
    ]);
    if (!is?.equals(was)) changed.push(path);
  }
  return changed;
}

/** The engine's own machine as the place; see the top of this file. */
export const onThisMachine =
  (options: PlaceOptions): OpenPlace =>
  async (input, started) => {
    const { checksDir } = options;
    await mkdir(checksDir, { recursive: true, mode: 0o700 });
    await dropLeft(checksDir);
    const session = randomUUID();
    const room = new Room(options, input, session, started);
    try {
      await room.open();
      return room;
    } catch (error) {
      await room.close();
      throw error;
    }
  };

class Room implements CheckPlace {
  readonly wrote: string[] = [];
  readonly #options: PlaceOptions;
  readonly #input: ReviewInput;
  readonly #session: string;
  readonly #started: ((pid: number) => void) | undefined;
  readonly #dir: string;
  /** Names the worker's folders beside it (outbox, runTemp); nothing is ever written to it. */
  readonly #log: string;
  readonly given: string;
  readonly before: string;
  readonly scratch: string;
  readonly #after: string;

  constructor(
    options: PlaceOptions,
    input: ReviewInput,
    session: string,
    started?: (pid: number) => void,
  ) {
    this.#options = options;
    this.#input = input;
    this.#session = session;
    this.#started = started;
    this.#dir = join(options.checksDir, `${process.pid}-${session.slice(0, 8)}`);
    this.#log = join(this.#dir, "run.log");
    this.scratch = outbox(this.#log);
    this.given = join(this.#dir, "run.given");
    this.before = join(this.#dir, "work", "before");
    this.#after = join(this.#dir, "work", "after");
  }

  get #work(): string {
    return join(this.#dir, "work");
  }

  get #tmp(): string {
    return runTemp(this.#log);
  }

  /** claude's environment, as a worker's. Each version is its own pnpm workspace, so none is named. */
  get #env(): NodeJS.ProcessEnv {
    const { pnpm_config_workspace_dir: _, ...env } = runEnv(
      this.#options.env,
      this.#tmp,
      this.#work,
      this.#session,
    );
    return { ...env, ISTACK_NO_FOCUS: "1" };
  }

  async open(): Promise<void> {
    const { before } = this.#input.pr;
    if (!before) throw new Error("the fresh agent needs a copy of the version before the PR");
    for (const dir of [this.#dir, join(this.#dir, "plan"), this.#work, this.scratch])
      await mkdir(dir, { mode: 0o700 });
    await cp(before, this.before, { recursive: true });
    await writeFile(join(this.#dir, "plan", "ticket.md"), ticketText(this.#input));
    await makeTemp({ log: this.#log, session: this.#session }, this.before, "");
  }

  async plan({ system, brief, usd }: Step): Promise<AdapterAnswer> {
    const { model, effort, command, engineFiles } = this.#options;
    return this.#stoppable((run) =>
      askClaude({
        ...{ clone: this.before, model, effort, usd, system, engineFiles, command, ...run },
        ...{ schema: PLAN_SCHEMA, settings: planSettings(engineFiles) },
        ...{ cwd: join(this.#dir, "plan"), env: this.#env, stdin: brief },
      }),
    );
  }

  async bring(files: CheckPlan["files"]): Promise<string> {
    const { clone } = this.#input.pr;
    if (!clone) throw new Error("the fresh agent needs a copy of the PR");
    const packages = await this.#install();
    await cp(clone, this.#after, { recursive: true });
    const checks = join(this.given, "checks");
    await mkdir(checks, { recursive: true, mode: 0o700 });
    // Not the builder's own account of the work: this agent judges only what it can run.
    await writeReviewFolder(this.given, { ...this.#input, transcript: null });
    for (const { name, text } of files) await writeFile(join(checks, name), text, { mode: 0o400 });
    return packages ?? (await this.#share());
  }

  /** Installs the old version's packages, as a worker's run gets them; null, or why there are none. */
  async #install(): Promise<string | null> {
    const { unsafePackages } = this.#input.pr;
    if (unsafePackages !== null) {
      return `Neither version has its packages: the PR's base isn't trusted to install from (${unsafePackages ?? "unknown"}).`;
    }
    const { signal } = this.#input;
    const place = { dir: this.before, tmp: this.#tmp };
    const said = await preinstall(place, this.#env, signal);
    if (!existsSync(join(this.before, "node_modules")))
      return `Neither version has packages installed: ${said}`;
    const electron = join(this.before, "node_modules/electron/install.js");
    if (existsSync(electron)) await this.#electron(electron, signal);
    return null;
  }

  /** Electron's own download, the one install script allowed; it checks what it downloads. */
  async #electron(script: string, signal: AbortSignal): Promise<void> {
    const cache = join(homedir(), "Library/Caches/electron");
    const env = {
      ...preinstallEnv(this.#env, this.#tmp),
      ...(process.platform === "darwin" && { electron_config_cache: cache }),
      ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
    };
    const run = { command: process.execPath, args: [script], cwd: this.before, env, stdin: "" };
    await runGroup({ ...run, signal });
  }

  /** Gives the new version the same packages, when its lockfile asks for the same. */
  async #share(): Promise<string> {
    const lock = (dir: string) => readFile(join(dir, "pnpm-lock.yaml"), "utf8").catch(() => null);
    const [before, after] = await Promise.all([lock(this.before), lock(this.#after)]);
    const modules = join(this.#after, "node_modules");
    if (before === null || before !== after || existsSync(modules)) {
      return "Only the old version has its packages: the change brings others, which can't be installed here.";
    }
    const how = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };
    await cp(join(this.before, "node_modules"), modules, how);
    return "Both versions have their packages installed.";
  }

  async check({ system, brief, usd }: Step): Promise<Checked> {
    const { model, effort, command, engineFiles, confine } = this.#options;
    const heard = new Heard(this.wrote);
    const run = { model, effort: effort as never, session: this.#session, log: this.#log };
    const sandbox = sandboxFor(this.#work, this.#tmp, engineFiles, [this.given]);
    const args = [
      ...claudeArgs(run, usd, await this.#scripts(), confine?.(sandbox, this.#work) ?? sandbox, {
        web: false,
        agents: false,
        playbooks: this.given,
      }),
      ...["--json-schema", JSON.stringify(CHECK_SCHEMA), "--append-system-prompt", system],
      ...["--disable-slash-commands", "--no-session-persistence"],
    ];
    const out = await this.#stoppable((how) =>
      runGroup({
        ...{ command, args, cwd: this.#work, env: this.#env, stdin: brief, ...how },
        line: heard.line,
      }),
    );
    const result = out.trim().split("\n").at(-1);
    if (!result) throw new Error("the fresh agent ended without an answer");
    const answer = readClaudeResult(result, model);
    return { answer, ran: heard.ran, changed: await this.#changed() };
  }

  /** What `pnpm` may run in either version, as claudeArgs' rules want it: with the version named. */
  async #scripts(): Promise<string[]> {
    const all: string[] = [];
    for (const version of ["before", "after"]) {
      const { scripts = {} } = await packageJson(join(this.#work, version));
      const names = Object.keys(scripts).filter((name) => /^[\w:.-]+$/.test(name));
      all.push(...workerScripts(names).map((name) => `--dir ${version} ${name}`));
    }
    return all;
  }

  async #changed(): Promise<string[]> {
    const { before = "", clone } = this.#input.pr;
    const [old, now] = await Promise.all([
      changedFiles(before, this.before),
      changedFiles(clone ?? "", this.#after),
    ]);
    return [...old.map((path) => `before/${path}`), ...now.map((path) => `after/${path}`)];
  }

  /**
   * Runs claude so that a stop reaches all it started: its commands are in process groups of their
   * own, which nothing can find once it is dead, so they are listed first.
   */
  async #stoppable<T>(work: (run: Pick<GroupRun, "signal" | "started">) => Promise<T>) {
    const { signal } = this.#input;
    signal.throwIfAborted();
    const abort = new AbortController();
    let pid = 0;
    let ending: Promise<void> | undefined;
    const end = async () => {
      const tree = pid ? await descendants(pid) : [];
      abort.abort();
      signalAll(tree, "SIGKILL", tree);
    };
    const stop = () => {
      ending = end();
    };
    signal.addEventListener("abort", stop, { once: true });
    const started = (its: number) => {
      pid = its;
      this.#started?.(its);
    };
    try {
      return await work({ signal: abort.signal, started });
    } finally {
      signal.removeEventListener("abort", stop);
      await ending;
      await sweep([this.#dir, claudeTemp(this.#session)]);
    }
  }

  async close(): Promise<void> {
    await rm(claudeTemp(this.#session), GONE);
    await rm(this.#dir, GONE);
  }
}
