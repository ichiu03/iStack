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
//   work/     the second's: `before/` and `after/`, the two versions, with their packages, which
//             nothing that runs there can write (check-packages.ts). The first reads `before/` alone: `after/`
//             is there by then when it brings packages of its own, and is denied to it
//   run.given/ what it is handed, which its shell can't write: the change's data, its own checks and
//             what runs each of them alone (check-alone.ts); in it `prove/`, what opens a web app
//   run.out/  its scratch folder; in it `own/`, for the programs it writes as it goes, which only its
//             file tools can write, so nothing the change's code does can alter them
//   run.desk/ on a Mac, where the engine opens either version's app for it (conductor/proof-desk.ts)
//   run.tmp/  its temp folder, caches and package store
//   owner     when the engine that made it started (dropLeft)
import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { browserHere, getBrowser } from "../conductor/browser.ts";
import { sweep, toItsEnd } from "../conductor/claude-adapter.ts";
import {
  claudeArgs,
  claudeTemp,
  HOME_SECRETS,
  letIn,
  outbox,
  parseEvent,
  runEnv,
  runTemp,
  type Sandbox,
  sandboxFor,
  workerScripts,
} from "../conductor/claude-worker.ts";
import { nameOf, type Place, removeAll, withHalves } from "../conductor/delete.ts";
import { evidenceDir } from "../conductor/evidence.ts";
import {
  CLAUDE_TEMP,
  makeTemp,
  PACKAGE_FILE,
  packageJson,
  readUntrusted,
} from "../conductor/isolation.ts";
import { INSTALL_MS, lockfileRefusal, preinstall, preinstallEnv } from "../conductor/preinstall.ts";
import { answersDir, asksDir, Desk, dropDesk } from "../conductor/proof-desk.ts";
import { opensApp, placeTool, readGuide, toolProgram } from "../conductor/prove-tool.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { installApart } from "../try/packages.ts";
import { ALONE, ALONE_CODE } from "./check-alone.ts";
import { CHECK_SCHEMA, type CheckPlan, PLAN_SCHEMA } from "./check-answer.ts";
import { type LockedPackages, lockPackages } from "./check-packages.ts";
import { type LinePicture, linePictures } from "./check-pictures.ts";
import { ALL_PACKAGES, type Ran, type Version } from "./check-proof.ts";
import { quotable } from "./ci-log.ts";
import {
  askClaude,
  DENIED_TOOLS,
  readClaudeResult,
  runGroup,
  ticketText,
  writeReviewFolder,
} from "./claude.ts";
import { meter } from "./meter.ts";
import { codeIn, isProgram } from "./own-checks.ts";
import type { AdapterAnswer, ReviewInput } from "./port.ts";

/** One step's question. */
export interface Step {
  system: string;
  brief: string;
  /** Hears what the step has cost so far. */
  spent?: ((usd: number) => void) | undefined;
}

/** What the second step answered, with what it really did, as Claude Code recorded it. */
export interface Checked {
  answer: AdapterAnswer;
  ran: Ran[];
  /** What its checks pictured. */
  pictures: LinePicture[];
  /** The two versions' own files that aren't as they were given any more. */
  changed: string[];
}

export interface CheckPlace {
  /** The folders its briefs name: the old version, what the second step is handed, its scratch. */
  readonly before: string;
  readonly given: string;
  readonly scratch: string;
  /** Why nothing can be run here, or null: the packages a version lists couldn't be installed. */
  readonly stuck: string | null;
  /** The first step: the ticket and the old version, and nothing of the change. */
  plan(step: Step): Promise<AdapterAnswer>;
  /** Brings in the change, and the plan's files; answers what of the packages is there, in words. */
  bring(plan: CheckPlan): Promise<string>;
  /** The second step: runs both versions. */
  check(step: Step): Promise<Checked>;
  /** Every program the second step wrote, or typed into the shell: the agent's own check code. */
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
  /** Folders all it runs may not read but for its own places in them, while there is another repo (kept-places.ts). */
  shut?: (() => Promise<string[]>) | undefined;
  /** The sandbox as this machine can enforce it (bench/container.ts's linuxSandbox). */
  confine?: (sandbox: Sandbox, work: string) => Sandbox;
}

export type OpenPlace = (
  input: ReviewInput,
  started?: (pid: number) => void,
) => Promise<CheckPlace>;

/** A copy of a folder whose links lead to its own files, not to those it was copied from. */
const WITH_LINKS = { recursive: true, verbatimSymlinks: true };
/** A room's name, with the start of its session's id, which is all claudeTemp goes by. */
const ROOM = /^(\d+)-([0-9a-f]{8})$/;
/** The file in a room that says when its engine started: a pid alone may be another program's by now. */
const OWNER = "owner";

/**
 * Removes a folder the change's code may have written (removeAll); whether it went. Never throws: one
 * that can't go is said and left, for the next engine to try again, so it costs neither the review's
 * answer nor any other's.
 */
const drop = (dir: string, place: Place) =>
  removeAll(dir, place).then(
    () => true,
    ({ message }: Error) => {
      console.error(`checks: couldn't remove ${dir}, and went on without: ${message}`);
      return false;
    },
  );

/** Removes a room and its temp folder. That first: only the room's name leads to it at the next start. */
async function dropRoom(room: string, session: string): Promise<void> {
  // An app opened for it that can't be ended keeps its files, so nothing it could put there is followed.
  const open = await dropDesk(join(room, "run.log")).catch(({ message }: Error) => message);
  if (open) return console.error(`checks: left ${room} as it is: ${open}`);
  if (await drop(claudeTemp(session), CLAUDE_TEMP)) await drop(room, { in: dirname(room) });
}

/** Whether the engine that made a room still runs. With no word yet of when it started, its pid says. */
async function isKept(room: string, pid: string): Promise<boolean> {
  const owner_started = await readFile(join(room, OWNER), "utf8").catch(() => "");
  return ownerRuns({ owner_pid: Number(pid), owner_started });
}

/**
 * Stops what still runs in the rooms of engines that are gone, and removes them: as an engine starts,
 * whether it reviews or not (main.ts), and as a room is opened.
 */
export async function dropLeft(checksDir: string): Promise<void> {
  for (const name of await readdir(checksDir).catch(() => [])) {
    const room = nameOf(name);
    const [, pid, session = ""] = ROOM.exec(room) ?? [];
    if (!pid || (await isKept(join(checksDir, name), pid))) continue;
    const dir = join(checksDir, room);
    await sweep([...(await withHalves(dir)), ...(await withHalves(claudeTemp(session)))]);
    await dropRoom(dir, session);
  }
}

/**
 * The first step's settings: it reads its working folders and nothing else of the machine, so not
 * the change either, wherever that is.
 */
const planSettings = (engineFiles: string[], unseen: string[]) =>
  JSON.stringify({
    permissions: {
      deny: [
        ...DENIED_TOOLS,
        "Skill",
        ...HOME_SECRETS.flatMap((name) => [`Read(~/${name})`, `Read(~/${name}/**)`]),
        ...engineFiles.map((file) => `Read(/${file})`),
        ...unseen.map((dir) => `Read(/${dir}/**)`),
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
  input?: { command?: unknown; file_path?: unknown; content?: unknown; new_string?: unknown };
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

/** What Claude Code tells of a command's answer beside it. */
type Answered = { backgroundTaskId?: string };

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
    : String(content ?? "");

/**
 * The exit code a command's answer says, or null where it never ended by itself: stopped at its time or
 * by a signal, cancelled, never started (126, 127) or an error of the tool's own.
 */
function exitCode(output: string, isError = false): number | null {
  if (!isError) return 0;
  const [, said, past] = /^Exit code (\d+)(\s+Command timed out)?/.exec(output) ?? [];
  const code = Number(said ?? 0);
  const ended = code > 0 && code !== 126 && code !== 127 && !(code > 128 && code <= 192);
  return ended && !past ? code : null;
}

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
      for (const { tool_use_id = "" } of denied) this.#refused.add(tool_use_id);
      return true;
    }
    const { tool_use_result: how } = (event ?? {}) as { tool_use_result?: Answered };
    const blocks = event?.message?.content;
    if (Array.isArray(blocks)) for (const block of blocks as Block[]) this.#block(block, how);
    return false;
  };

  #block(block: Block, how: Answered | undefined): void {
    if (block.type === "tool_use") this.#use(block);
    const asked =
      block.type === "tool_result" ? this.#asked.get(block.tool_use_id ?? "") : undefined;
    if (!asked) return;
    const output = textOf(block.content);
    // One left to run in the background, were it let (#env), is answered at once as if it had ended well.
    const code = how?.backgroundTaskId === undefined ? exitCode(output, block.is_error) : null;
    Object.assign(asked, { output, code });
  }

  #use({ id = "", input = {} }: Block): void {
    const { command, file_path, content, new_string } = input;
    const written = isProgram(String(file_path)) ? [content, new_string] : [];
    for (const text of written) if (typeof text === "string") this.#wrote.push(text);
    if (typeof command !== "string") return;
    this.#asked.set(id, { command, output: "", code: null });
    this.#wrote.push(...codeIn(command));
  }
}

/**
 * The files under `given` that `now` lacks or holds changed. Files only `now` has are builds. The
 * change's code has run in `now` and may have put anything there: a pipe, a link, a file with no end.
 */
async function changedFiles(given: string, now: string): Promise<string[]> {
  const files = (await readdir(given, { recursive: true, withFileTypes: true })).filter((one) =>
    one.isFile(),
  );
  const changed: string[] = [];
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name).slice(given.length + 1);
    const was = await readFile(join(given, path));
    const is = await readUntrusted(join(now, path), was.length).catch(() => null);
    if (!is?.equals(was)) changed.push(path);
  }
  return changed;
}

/** A package, or a program, that a run says it can't find. */
const NOT_FOUND =
  /Cannot find (?:package|module) '((?:@[\w.-]+\/)?\w[\w.-]*)|(?:^|[\s:])([\w.-]+): (?:command )?not found/g;

/** What Electron says without its own download, which the engine can't always bring (installApart). */
const NO_ELECTRON = "Electron failed to install correctly";

/** The package a run's output says it can't find, of those asked for, and that isn't in `modules`. */
function lackedIn(output: string, modules: string, asked: Set<string>): string | undefined {
  const noElectron = output.includes(NO_ELECTRON);
  if (noElectron && !existsSync(join(modules, "electron", "dist"))) return "electron";
  const named = [...output.matchAll(NOT_FOUND)].map(([, name, program]) => name ?? program ?? "");
  return named.find((name) => asked.has(name) && !existsSync(join(modules, name)));
}

/** The packages a version asks for itself, by name: its package.json as it was given. */
async function listed(dir: string): Promise<Set<string>> {
  const json = await readFile(join(dir, "package.json"), "utf8").catch(() => "{}");
  const own = await Promise.resolve(json)
    .then(JSON.parse)
    .catch(() => ({}));
  const groups = ["dependencies", "devDependencies", "optionalDependencies"];
  return new Set(groups.flatMap((group) => Object.keys(own?.[group] ?? {})));
}

const LOCKFILE = "pnpm-lock.yaml";

/** What decides which packages a version gets, by path: every file pnpm reads, but for what package.json says. */
async function packageFiles(dir: string): Promise<Map<string, string>> {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(
    ({ name }) => PACKAGE_FILE.test(name) && name !== "package.json",
  );
  const texts = files.map(async (one) => {
    const path = join(one.parentPath, one.name).slice(dir.length + 1);
    return [path, one.isFile() ? await readFile(join(dir, path), "latin1") : "no file"] as const;
  });
  return new Map((await Promise.all(texts)).sort(([one], [other]) => (one < other ? -1 : 1)));
}

/** Whether the new version's packages are others than the old one's, and it says which. */
async function bringsOthers(before: string, after: string): Promise<boolean> {
  const [was, is] = await Promise.all([before, after].map(packageFiles));
  return is?.has(LOCKFILE) === true && JSON.stringify([...(was ?? [])]) !== JSON.stringify([...is]);
}

/** Whether the engine installs from this version's lockfile at all (lockfileRefusal). */
const isRefused = async (dir: string) =>
  lockfileRefusal(await readFile(join(dir, LOCKFILE), "utf8").catch(() => "")) !== null;

/** The scripts a version has for `pnpm`; none when its package.json isn't one that says. */
async function scriptsOf(dir: string): Promise<string[]> {
  const scripts = await packageJson(dir).then(
    (json) => json?.scripts,
    () => null,
  );
  const names = scripts && typeof scripts === "object" ? Object.keys(scripts) : [];
  return names.filter((name) => /^[\w:.-]+$/.test(name));
}

/** The engine's own machine as the place; see the top of this file. */
export const onThisMachine =
  (options: PlaceOptions): OpenPlace =>
  async (input, started) => {
    const { checksDir } = options;
    await mkdir(checksDir, { recursive: true, mode: 0o700 });
    await dropLeft(checksDir);
    const session = randomUUID();
    // Its real path, as programs there print it.
    const real = { ...options, checksDir: await realpath(checksDir) };
    const room = new Room(real, input, session, started);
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
  #packages?: LockedPackages;
  #desk?: Desk;
  #checks: CheckPlan["checks"] = [];
  /** The versions with no packages at all. */
  #bare: Version[] = [];
  stuck: string | null = null;
  /** Why the old version has none of its packages, or null when it does. */
  #noPackages: string | null = null;
  /** What to say of Electron where the packages came in by a sandbox. */
  #electronNote = "";
  /** Whether the new version is there already, with packages of its own. */
  #hasOwn = false;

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

  /** For the programs the second step writes. */
  get #own(): string {
    return join(this.scratch, "own");
  }

  /** For what its checks picture, which outlives them (check-alone.ts). */
  get #pictures(): string {
    return join(this.scratch, "pictures");
  }

  get #tmp(): string {
    return runTemp(this.#log);
  }

  /**
   * claude's environment, as a worker's. Each version is its own pnpm workspace, so none is named. No
   * command runs in the background: its end is never in the record, and once it ends Claude Code takes
   * another turn, whose result has no answer in it (seen with 2.1.358).
   */
  get #env(): NodeJS.ProcessEnv {
    const { pnpm_config_workspace_dir: _, ...env } = runEnv(
      this.#options.env,
      this.#tmp,
      this.#work,
      this.#session,
    );
    return {
      ...{ ...env, ISTACK_NO_FOCUS: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
      PICTURES: this.#pictures,
      // What opens a web app of either version (engine/src/prove), and where it keeps what it saw.
      ...{ PROVE_TOOL: toolProgram(this.given), EVIDENCE: evidenceDir(this.#log) },
      ...(this.#desk
        ? { PROVE_DESK: answersDir(this.#log), PROVE_ASKS: asksDir(this.#log) }
        : browserHere(this.#options.env)),
    };
  }

  async open(): Promise<void> {
    const { before, ownTool = false } = this.#input.pr;
    if (!before) throw new Error("the fresh agent needs a copy of the version before the PR");
    const plan = join(this.#dir, "plan");
    await mkdir(this.#dir, { mode: 0o700 });
    const owner = join(this.#dir, OWNER);
    // Whole at once: another engine may be looking (dropLeft).
    await writeFile(`${owner}.new`, (await processStart(process.pid)) ?? "");
    await rename(`${owner}.new`, owner);
    for (const dir of [plan, this.#work, this.scratch, this.#own, this.#pictures])
      await mkdir(dir, { mode: 0o700 });
    await cp(before, this.before, WITH_LINKS);
    await writeFile(join(plan, "ticket.md"), ticketText(this.#input));
    // What its checks may open a web app with, which they are written for before it is there.
    if (opensApp(before, ownTool)) await writeFile(join(plan, "web-app.md"), await readGuide());
    await makeTemp({ log: this.#log, session: this.#session }, this.before, "");
    // Before a step is paid for.
    this.#noPackages = await this.#install();
    if (this.stuck === null) await this.#installNew();
  }

  async plan({ system, brief, spent }: Step): Promise<AdapterAnswer> {
    const { model, effort, command, engineFiles } = this.#options;
    return this.#stoppable((run) =>
      askClaude({
        ...{ clone: this.before, model, effort, spent, system, engineFiles, command, ...run },
        ...{
          schema: PLAN_SCHEMA,
          settings: planSettings(engineFiles, this.#hasOwn ? [this.#after] : []),
        },
        ...{ cwd: join(this.#dir, "plan"), env: this.#env, stdin: brief },
      }),
    );
  }

  async bring({ files, checks: planned }: CheckPlan): Promise<string> {
    this.#checks = planned;
    const { clone, ownTool = false } = this.#input.pr;
    if (!clone) throw new Error("the fresh agent needs a copy of the PR");
    if (!this.#hasOwn) await cp(clone, this.#after, WITH_LINKS);
    const checks = join(this.given, "checks");
    await mkdir(checks, { recursive: true, mode: 0o700 });
    // Not the builder's own account of the work: this agent judges only what it can run.
    await writeReviewFolder(this.given, { ...this.#input, transcript: null });
    for (const { name, text } of files) await writeFile(join(checks, name), text, { mode: 0o400 });
    await writeFile(join(this.given, ALONE), ALONE_CODE, { mode: 0o400 });
    await placeTool(this.given);
    const opens = [this.before, this.#after].some((dir) => opensApp(dir, ownTool));
    if (process.platform === "darwin" && opens) await this.#openDesk();
    const said = this.#hasOwn ? this.#eachItsOwn() : (this.#noPackages ?? (await this.#share()));
    // Before that puts an empty folder where a version has none.
    const versions: Version[] = ["before", "after"];
    this.#bare = versions.filter((one) => !existsSync(join(this.#work, one, "node_modules")));
    const { before = "" } = this.#input.pr;
    this.#packages = await lockPackages(this.#work, { before, after: clone });
    return `${said}${this.#electronNote}`;
  }

  /**
   * Installs the old version's packages, as a worker's run gets them; null, or why there are none. A
   * failure is this ticket's alone: what needs them is unproven, and the user hears why. Where the pull
   * request's base isn't the default branch and has others, as after a small one that brought a package, they are as
   * little trusted as the change's.
   */
  async #install(): Promise<string | null> {
    const { signal, pr } = this.#input;
    if (pr.unsafePackages !== null && existsSync(join(this.before, LOCKFILE))) {
      this.stuck = await this.#apart(this.before, "the version before this change");
      return this.stuck;
    }
    const modules = join(this.before, "node_modules");
    try {
      const said = await preinstall({ dir: this.before, tmp: this.#tmp }, this.#env, signal);
      if (!existsSync(modules)) return `Neither version has packages installed: ${said}`;
      const electron = join(modules, "electron/install.js");
      if (existsSync(electron)) await this.#electron(electron, signal);
      return null;
    } catch (error) {
      signal.throwIfAborted();
      // What came before it failed isn't what the version asks for.
      await drop(modules, { in: this.before });
      const [last = ""] = (error as Error).message.trim().split("\n").slice(-1);
      const why = `Neither version has packages installed: ${quotable(last)}`;
      if ((await listed(this.before)).size) this.stuck = why;
      return why;
    }
  }

  /**
   * Installs the new version's own packages, when it brings others: in a sandbox (try/packages.ts), as nobody has
   * looked at them. Without them its tests can't run, so nothing here could say yes to it. In a repo whose own
   * lockfile isn't installed from, neither version has any; and one that holds its packages keeps those.
   */
  async #installNew(): Promise<void> {
    const { clone, before = "" } = this.#input.pr;
    if (!clone || existsSync(join(clone, "node_modules"))) return;
    if (!(await bringsOthers(before, clone))) return;
    if (this.#noPackages !== null && (await isRefused(before)) && (await isRefused(clone))) return;
    await cp(clone, this.#after, WITH_LINKS);
    this.stuck = await this.#apart(this.#after, "this change");
    this.#hasOwn = this.stuck === null;
  }

  /** Installs a version's packages in a sandbox; null, or why there are none, for the user. */
  async #apart(dir: string, whose: string): Promise<string | null> {
    const { signal, budget } = this.#input;
    // So that what is said is why, and not that the review took too long, where it has a limit.
    const ms = Math.min(INSTALL_MS, (budget?.minutes ?? Infinity) * 20_000);
    try {
      this.#electronNote = await installApart({ dir, tmp: this.#tmp }, this.#env, signal, { ms });
      return null;
    } catch (error) {
      signal.throwIfAborted();
      const [why = ""] = (error as Error).message.trim().split("\n");
      return `The packages of ${whose} couldn't be installed, so none of its tests could be run: ${quotable(why)}`;
    }
  }

  #eachItsOwn(): string {
    return this.#noPackages === null
      ? "Both versions have their packages installed, each its own: the change brings others."
      : `Only the new version has packages installed, its own. The old one has none: ${this.#noPackages}`;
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
      return "Only the old version has its packages: the new one's lockfile is another or missing.";
    }
    const how = { ...WITH_LINKS, mode: constants.COPYFILE_FICLONE };
    await cp(join(this.before, "node_modules"), modules, how);
    return "Both versions have their packages installed.";
  }

  /** Has either version's app opened for it, where its own sandbox can't: on a Mac (conductor/proof-desk.ts). */
  async #openDesk(): Promise<void> {
    const { env } = this.#options;
    const browser = () => getBrowser(env);
    const web = { playbooks: this.given, tmp: this.#tmp, browser };
    const places = { log: this.#log, clone: this.before, more: [this.#after], web };
    const say = (line: string) => console.log(`checks: ${line}`);
    this.#desk = new Desk({ ...places, session: this.#session, env, say });
    await this.#desk.open();
    // Meanwhile, so that it is there once the agent asks; why it isn't is said then.
    browser().catch((error: Error) => say(`no browser yet: ${error.message}`));
  }

  async check({ system, brief, spent }: Step): Promise<Checked> {
    const { model, effort, command, engineFiles, shut, confine } = this.#options;
    const heard = new Heard(this.wrote);
    const count = spent && meter(spent);
    const run = { model, effort: effort as never, session: this.#session, log: this.#log };
    const { allowWrite = [], denyWrite = [] } = this.#packages ?? {};
    const own = [this.given, this.#own, ...denyWrite];
    const answers = this.#desk ? [answersDir(this.#log)] : [];
    const worker = sandboxFor(this.#work, this.#tmp, engineFiles, own, answers);
    const mine = [this.#work, this.#tmp, this.given, outbox(this.#log), claudeTemp(this.#session)];
    const open = { ...worker, allowWrite: [...worker.allowWrite, ...allowWrite] };
    const sandbox = letIn(open, (await shut?.()) ?? [], mine);
    const args = [
      ...claudeArgs(run, await this.#scripts(), confine?.(sandbox, this.#work) ?? sandbox, {
        web: false,
        agents: false,
        playbooks: this.given,
      }),
      ...["--json-schema", JSON.stringify(CHECK_SCHEMA), "--append-system-prompt", system],
      ...["--disable-slash-commands", "--no-session-persistence"],
      "--include-partial-messages",
    ];
    const out = await this.#stoppable((how) =>
      runGroup({
        ...{ command, args, cwd: this.#work, env: this.#env, stdin: brief, ...how },
        line: (line) => {
          count?.(line);
          return heard.line(line);
        },
      }),
    );
    const result = out.trim().split("\n").at(-1);
    if (!result) throw new Error("the fresh agent ended without an answer");
    const answer = readClaudeResult(result, model);
    const ran: Ran[] = [];
    for (const one of heard.ran) ran.push({ ...one, ...(await this.#lacks(one)) });
    const pictures = await linePictures(this.#pictures, this.#checks);
    return { answer, ran, pictures, changed: await this.#changed() };
  }

  /** What `pnpm` may run in either version, as claudeArgs' rules want it: with the version named. */
  async #scripts(): Promise<string[]> {
    const all: string[] = [];
    for (const version of ["before", "after"]) {
      const names = await scriptsOf(join(this.#work, version));
      all.push(...workerScripts(names).map((name) => `--dir ${version} ${name}`));
    }
    return all;
  }

  /** A version's own copy of the pull request's, which nothing has run in. */
  #asGiven(version: Version): string {
    const { before = "", clone } = this.#input.pr;
    return version === "after" ? (clone ?? "") : before;
  }

  /**
   * What a failed run lacked that the engine didn't bring: a package its version lists and it says it
   * can't find; on a version with none of those it lists, all of them, as it needn't say so.
   */
  async #lacks({ command, output, code }: Ran): Promise<Pick<Ran, "lacks">> {
    if (code === 0) return {};
    const version: Version = /\bafter\b/.test(command) ? "after" : "before";
    const asked = await listed(this.#asGiven(version));
    const modules = join(this.#work, version, "node_modules");
    const lacks = lackedIn(output, modules, asked);
    if (lacks) return { lacks };
    return asked.size && this.#bare.includes(version) ? { lacks: ALL_PACKAGES } : {};
  }

  async #changed(): Promise<string[]> {
    const [old, now] = await Promise.all([
      changedFiles(this.#asGiven("before"), this.before),
      changedFiles(this.#asGiven("after"), this.#after),
    ]);
    const added = (await this.#packages?.added()) ?? [];
    return [
      ...added,
      ...old.map((path) => `before/${path}`),
      ...now.map((path) => `after/${path}`),
    ];
  }

  /** Runs claude so that nothing it started outlives it. */
  #stoppable<T>(work: Parameters<typeof toItsEnd<T>>[1]): Promise<T> {
    const dirs = [this.#dir, claudeTemp(this.#session)];
    return toItsEnd({ signal: this.#input.signal, started: this.#started, dirs }, work);
  }

  async close(): Promise<void> {
    await this.#desk?.close();
    await dropRoom(this.#dir, this.#session);
  }
}
