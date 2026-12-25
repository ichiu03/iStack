// The Claude Code adapter, the first implementation of the worker port (worker.ts): a private
// clone (isolatedClone) as its isolation, headless claude in it with the flags, environment and
// sandbox of claude-worker.ts, its stream-json output read into the run log and its live cost,
// and, once it ends, its branch snapshotted into the engine's mirror, checked, pushed and the PR
// it asked for opened by the engine. A stop reaches its whole process tree: Claude Code starts
// its Bash commands in process groups of their own. See docs/architecture.md, "Runs".
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { forRepo, ticketLabels } from "../gh.ts";
import {
  claudeCodeReader,
  type Entry,
  findTranscript,
  messageIds,
  Totals,
} from "../ledger/claude-code.ts";
import { costSoFar, costUsd } from "../ledger/prices.ts";
import { OF_PR, refuseNames } from "../private-names.ts";
import { CLASH } from "../review/result.ts";
import { type LockPlaces, locked } from "../try/lock.ts";
import { atWork, claudesAtWork } from "./at-work.ts";
import { branchChange, NotTrivial } from "./branch-files.ts";
import { type BriefInput, buildBrief, clashOf } from "./brief.ts";
import { lookBrief, type News, newPlace, resumedBrief } from "./brief-again.ts";
import { planBrief } from "./brief-plan.ts";
import { browserHere, getBrowser } from "./browser.ts";
import { bringBase, type PrClash, prClash, startMerge } from "./clash-run.ts";
import {
  apiFailure,
  claudeArgs,
  claudeTemp,
  denial,
  deniedActions,
  letIn,
  logLines,
  lookFile,
  outbox,
  parseEvent,
  planFile,
  playbooksDir,
  prFiles,
  runEnv,
  runTemp,
  type StreamEvent,
  saidFiles,
  sandboxFor,
  scriptsOf,
  startFile,
  toolEnv,
} from "./claude-worker.ts";
import { withoutMentions } from "./commit-words.ts";
import { isFolder, orNull, remove } from "./delete.ts";
import { ELECTRON, electronVars } from "./electron.ts";
import { evidenceDir } from "./evidence.ts";
import { type Holders, holders } from "./holders.ts";
import {
  bringSaved,
  type Clone,
  changedBy,
  changedSince,
  checkIncoming,
  defaultRules,
  defaultTip,
  discard,
  GithubFiles,
  git,
  handedAt,
  hardened,
  harvest,
  isIn,
  isolatedClone,
  mirrorOf,
  NoCommits,
  namesFor,
  PR_LIMITS,
  packageJson,
  pushIncoming,
  readHanded,
  readOutboxFile,
  runsDirOf,
  SAFE,
  saveCommits,
  saveWork,
  serial,
  unsafePackages,
  unsafeToInstall,
  writtenAt,
} from "./isolation.ts";
import { Refused } from "./left-out.ts";
import { LiveSpend } from "./live-spend.ts";
import { isOutside } from "./outside.ts";
import { mistakesSection, readMistakes } from "./past-mistakes.ts";
import { newsFile, piecesRule } from "./piece-brief.ts";
import { GoingParts } from "./piece-going.ts";
import type { TakenFiles, Whole } from "./piece-rows.ts";
import { checkPieces, type HandedPiece, keepHanded, readPieces } from "./piece-take.ts";
import {
  PSTACK,
  placePlaybooks,
  potetoMode,
  pstackReading,
  pstackSection,
  readVendored,
} from "./playbooks.ts";
import { writePrivate } from "./private-file.ts";
import { type ProofInput, proofAgain, proofSection, toolFor } from "./proof-brief.ts";
import { answersDir, Desk, dropDesk } from "./proof-desk.ts";
import { defaultTool, opensApp, placeTool } from "./prove-tool.ts";
import { pstackSteps, stepsAgain } from "./pstack-steps.ts";
import { closingOnly, publicText } from "./public-text.ts";
import { cantGoOn, putBack } from "./put-back.ts";
import { answersFile, askProduct, questionsFile } from "./question-brief.ts";
import { findSecret } from "./secrets.ts";
import { checkSettled } from "./settled.ts";
import { type SkillEdit, skillOf, skillRule, withSkillEdit, withSkillNote } from "./skill-edit.ts";
import { asksOnlyProof } from "./wanted-proof.ts";
import {
  type Fix,
  type GoingHanded,
  type Handed,
  Outside,
  type Planned,
  type Said,
  type Saved,
  type SavedWork,
  type SavePoint,
  Superseded,
  type WorkerAdapter,
  type WorkerContext,
  type WorkerOutcome,
  type WorkerRun,
  type WorkerUsage,
} from "./worker.ts";

const message = (error: unknown) => (error as Error).message;

/** What became of the work of a run whose clone is no longer there: only what was saved before is left. */
export const CLONE_GONE = "its clone is gone";

/** The engine's own call to GitHub, its failure an Outside one when it says so (isOutside). */
const github = <T>(call: Promise<T>): Promise<T> =>
  call.catch((error) => {
    throw isOutside(error) ? new Outside(message(error), { cause: error }) : error;
  });

/** Runs a command to its end and answers its output. */
export const command = async (file: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) =>
  (await promisify(execFile)(file, args, { env, cwd, timeout: 120_000 })).stdout;

/** Signals each pid, and each as a process group; one that is gone, or not ours, is skipped. */
export function signal(pids: number[], name: NodeJS.Signals, groups: number[] = []): void {
  for (const target of [...pids, ...groups.map((pid) => -pid)]) {
    try {
      process.kill(target, name);
    } catch {
      // ESRCH (gone) or EPERM (no longer ours): nothing to stop.
    }
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Those of `paths` that are real folders (isRealFolder), in order. */
async function realFolders(paths: string[]): Promise<string[]> {
  const real = [];
  for (const path of paths) if (await isRealFolder(path)) real.push(path);
  return real;
}

/** Whether `path` is a folder itself, not a link to one, and resolves to where it says. */
async function isRealFolder(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory()) return false;
  const parent = await realpath(dirname(path)).catch(() => "");
  return (await realpath(path).catch(() => null)) === join(parent, basename(path));
}

/**
 * Kills what a run left running: its process tree (`tree`, SIGKILL), and any process of this user
 * with a file or folder open in `dirs` (holders.ts), which finds a daemon that left the tree. Only
 * folders that are still the real folders at those paths: a worker could swap one for a link to
 * `/`, and every process would be found. And any whose environment says that its Claude Code's own
 * temp folder is one of `dirs` (marked), which finds one that left and holds nothing. Answers how
 * many it killed. Never a claude of another run that is still at work, nor what runs below it (at-work.ts):
 * it only looks into the folder. Best effort: a process that holds nothing there and dropped its environment
 * survives until runs get a container.
 */
export async function sweep(dirs: string[], tree: number[] = [], look = holders): Promise<number> {
  if (tree.length) signal(tree, "SIGKILL", tree);
  const ours = await marked(dirs);
  signal(ours, "SIGKILL");
  return ours.length + (await sweepHolders(dirs, ours, look));
}

/** The part of sweep that goes by what a process has open. `gone` are those already killed. */
async function sweepHolders(dirs: string[], gone: number[], look: Holders): Promise<number> {
  const real = await realFolders(dirs);
  if (!real.length) return 0;
  // Their real paths, as open files are named (macOS's `/private/var`). Only the parent is looked up:
  // the folder itself could be a link to `/` by now, and every process has something open there.
  const parents = await Promise.all(real.map((dir) => realpath(dirname(dir)).catch(() => null)));
  if (parents.includes(null)) return 0;
  const roots = real.map((dir, i) => join(parents[i] as string, basename(dir)));
  const holding = await look(real, roots);
  // A folder swapped for a link meanwhile: the answer may name anything, so drop it.
  if ((await realFolders(real)).length !== real.length) return 0;
  const left = holding.filter((one) => one !== process.pid && !gone.includes(one));
  // The run's own claude is among those gone, so it shelters nothing here.
  const others = claudesAtWork().filter((one) => !gone.includes(one));
  const found = await notBelow(others, left);
  signal(found, "SIGKILL");
  return found.length;
}

/** Those of `pids` that are none of `claudes`, nor below one. */
async function notBelow(claudes: number[], pids: number[]): Promise<number[]> {
  if (!pids.length || !claudes.length) return pids;
  const spared = [...claudes, ...(await Promise.all(claudes.map(descendants))).flat()];
  return pids.filter((pid) => !spared.includes(pid));
}

/** The variable every program of a run inherits, naming a folder that is that run's alone (runEnv). */
const MARK = "CLAUDE_CODE_TMPDIR";

/** Every process of this user as its pid and its environment, as far as this machine shows it. */
async function environments(): Promise<[pid: number, environment: string][]> {
  if (process.platform === "linux") {
    const pids = (await readdir("/proc")).map(Number).filter(Boolean);
    const read = (pid: number) => readFile(`/proc/${pid}/environ`, "latin1").catch(() => "");
    return Promise.all(pids.map(async (pid) => [pid, (await read(pid)).replaceAll("\0", " ")]));
  }
  // macOS: `-E` prints it after the command, but not for Apple's own programs.
  const user = String(process.getuid?.() ?? "");
  const table = await promisify(execFile)(
    "ps",
    ["-E", "-ww", "-U", user, "-o", "pid=", "-o", "command="],
    { timeout: 15_000, maxBuffer: 256 * 1024 * 1024 },
  ).catch(() => ({ stdout: "" }));
  return table.stdout.split("\n").map((line) => [Number.parseInt(line, 10), line]);
}

/** The processes started in a run whose own Claude Code temp folder is one of `dirs`. */
async function marked(dirs: string[]): Promise<number[]> {
  const ours = dirs.flatMap((dir) => [` ${MARK}=${dir} `, ` ${MARK}=${dir}/`]);
  return (await environments()).flatMap(([pid, environment]) =>
    pid && pid !== process.pid && ours.some((one) => ` ${environment} `.includes(one)) ? [pid] : [],
  );
}

/** Every process below `pid`, by parent pid: Claude Code's Bash commands sit in other groups. */
export async function descendants(pid: number): Promise<number[]> {
  const table = await command("ps", ["-A", "-o", "pid=", "-o", "ppid="], process.env).catch(
    () => "",
  );
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child && parent) children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found: number[] = [];
  for (let next = [pid]; next.length; ) {
    next = next.flatMap((one) => children.get(one) ?? []);
    found.push(...next);
  }
  return found;
}

/** One run of claude that is to leave nothing behind: what stops it, and the folders that are its alone. */
export interface WholeRun {
  signal: AbortSignal;
  started?: ((pid: number) => void) | undefined;
  dirs: string[];
}

/**
 * Has `work` run claude so that nothing it started outlives it, however it ends. Its commands are in
 * process groups of their own, which nothing can find once it is dead, so at a stop they are listed before
 * it is killed; then, and at any other end, what is still at work in `dirs` goes (sweep).
 */
export async function toItsEnd<T>(
  { signal: stopped, started, dirs }: WholeRun,
  work: (run: { signal: AbortSignal; started(pid: number): void }) => Promise<T>,
): Promise<T> {
  stopped.throwIfAborted();
  const abort = new AbortController();
  let pid = 0;
  let ending: Promise<void> | undefined;
  const end = async () => {
    const tree = pid ? await descendants(pid) : [];
    abort.abort();
    signal(tree, "SIGKILL", tree);
  };
  const stop = () => {
    ending = end();
  };
  stopped.addEventListener("abort", stop, { once: true });
  const noted = (its: number) => {
    pid = its;
    started?.(its);
  };
  try {
    return await work({ signal: abort.signal, started: noted });
  } finally {
    stopped.removeEventListener("abort", stop);
    await ending;
    await sweep(dirs);
  }
}

/**
 * The pre-install's own environment, from the worker's (runEnv: the allowlisted variables, the
 * empty npm config, the repo's pinned pnpm first on PATH, caches and the store in the run's temp
 * folder `tmp`): no `CLAUDE_*` variable (claude's login and settings), HOME the run's temp
 * folder (so no `~/.ssh`, `~/.npmrc` or `~/.gitconfig`), git over https only and never asking
 * or reaching for ssh, every package file copied, never hardlinked, and pnpm staying the version it
 * is: it would otherwise fetch and run the one the folder's package.json names.
 */
export function preinstallEnv(env: NodeJS.ProcessEnv, tmp: string): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !name.startsWith("CLAUDE_"));
  return {
    ...Object.fromEntries(kept),
    HOME: tmp,
    GIT_ALLOW_PROTOCOL: "https",
    GIT_SSH_COMMAND: "false",
    GIT_TERMINAL_PROMPT: "0",
    pnpm_config_package_import_method: "copy",
    pnpm_config_manage_package_manager_versions: "false",
    pnpm_config_pm_on_fail: "ignore",
  };
}

/** A lockfile resolution the pre-install accepts: an integrity-pinned package, from the registry. */
const REGISTRY_RESOLUTION =
  /^ {4}resolution: \{integrity: sha512-[A-Za-z0-9+/]+={0,2}(?:, tarball: https:\/\/registry\.npmjs\.org\/[^\s,{}]+)?\}$/;

/**
 * Why the pre-install won't use this lockfile, or null: any package resolved other than as an
 * integrity-pinned tarball from the npm registry (a tarball from another host, a git repo, a
 * local folder), or any resolution not in pnpm's one-line form, which isn't read further.
 */
export function lockfileRefusal(text: string): string | null {
  const lines = text.split("\n");
  const odd = lines.find((line) => /\bresolution:/.test(line) && !REGISTRY_RESOLUTION.test(line));
  return odd
    ? `its lockfile has a package from outside the npm registry: ${odd.trim().slice(0, 200)}`
    : null;
}

/** How what is told of packages that were installed begins. */
const INSTALLED = "the engine installed the packages";

/** From the lockfile alone, running nothing of the project's or a package's. */
export const INSTALL = ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"];

/** Runs `command` in `dir` with `env` until it ends; `signal` kills it and everything it started. */
function runIn(dir: string, command: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const [file = "", ...args] = command;
    const child = spawn(file, args, {
      cwd: dir,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-16_384);
    });
    // The whole group: the pinned pnpm runs under npm exec, which runs under sh.
    const kill = () => signal_(child.pid);
    const timer = setTimeout(kill, 600_000);
    signal?.addEventListener("abort", kill, { once: true });
    if (signal?.aborted) kill();
    child.once("error", reject);
    child.once("close", (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      if (code === 0) resolve();
      else {
        const why =
          stderr.split("\n").find((line) => /ERR_|rror/.test(line)) ?? `exit ${code ?? sig}`;
        reject(new Error(why.trim()));
      }
    });
  });
}

/** SIGKILL to a process group, if it is still there. */
const signal_ = (pid: number | undefined) => {
  if (pid) signal([], "SIGKILL", [pid]);
};

/**
 * The run's packages, installed by the engine before the worker starts, since `pnpm install`
 * can't run in Claude Code's sandbox (pnpm's file locks are denied there). On the base tree, from
 * its lockfile only (`--frozen-lockfile`) and only one whose every package comes from the npm
 * registry pinned by integrity (lockfileRefusal), running no package's or the project's scripts
 * (`--ignore-scripts`) and no pnpmfile (`--ignore-pnpmfile`), in its own environment
 * (preinstallEnv) from the worker's `env`, with the store in the run's temp folder `tmp`. npm and
 * pnpm are the engine's choice, not a file's in `dir` (makeTemp, preinstallEnv), and on a Mac they
 * run behind the lock of a tried pull request (try/lock.ts), since pnpm still reads the settings in
 * `dir`: they can change `dir` and `tmp` alone, or what `lock` says for a tried pull request. Unless
 * `keep` is false, that pnpm stays in `tmp`, for an agent whose sandbox can't change it there. `signal`
 * stops it. Answers what it did, in words; throws why it couldn't.
 */
export async function preinstall(
  { dir, tmp, lock, keep = true }: { dir: string; tmp: string; lock?: LockPlaces; keep?: boolean },
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string> {
  const lockfile = join(dir, "pnpm-lock.yaml");
  if (!(await lstat(lockfile).catch(() => null))?.isFile()) {
    return "the repo has no pnpm-lock.yaml, so the engine installed no packages.";
  }
  const refused = lockfileRefusal(await readFile(lockfile, "utf8"));
  if (refused) return `the engine installed no packages: ${refused}.`;
  const install = [join(tmp, "bin", "pnpm"), ...INSTALL];
  // npm is found on the PATH it runs with, so the lock is told that one.
  const own = { env: { ...process.env, PATH: env.PATH }, own: [dir, tmp] };
  const kept = keep ? { ISTACK_KEEP_PNPM: "1" } : {};
  const all = { ...preinstallEnv(env, tmp), ...kept };
  await runIn(dir, locked(install, lock ?? own), all, signal);
  return `${INSTALLED} from pnpm-lock.yaml before you started (no scripts, no pnpmfile).`;
}

/** What to tell a run whose work put back changes what is installed: "" when it doesn't. */
async function otherPackages(clone: Clone, point: SavePoint, env: NodeJS.ProcessEnv) {
  const other = unsafePackages(await changedBy(clone.mirror, point, env), "The work put back");
  return other
    ? ` ${other}, and the packages are those of the commit your branch began from: none of what that changes is installed.`
    : "";
}

/**
 * Gets Electron for a clone whose packages use it (electron.ts), behind the same lock: a worker's sandbox
 * reaches only the npm registry. Answers what to tell the worker: "" when it is there or isn't used.
 */
export async function getElectron(
  { dir, tmp }: { dir: string; tmp: string },
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string> {
  if (!(await lstat(join(dir, ELECTRON)).catch(() => null))?.isFile()) return "";
  const own = { env: { ...process.env, PATH: env.PATH }, own: [dir, tmp] };
  try {
    const vars = { ...preinstallEnv(env, tmp), ...(await electronVars(tmp)) };
    await runIn(dir, locked(["node", join(dir, ELECTRON)], own), vars, signal);
    return "";
  } catch (error) {
    return ` It couldn't get Electron, so the app can't be opened in this run: ${message(error)}.`;
  }
}

/** Whether `pid` is still the worker of this session: its command line names the session id. */
async function isWorker(pid: number, session: string): Promise<boolean> {
  const line = await command("ps", ["-o", "command=", "-p", String(pid)], process.env).catch(
    () => "",
  );
  return line.includes(session);
}

/** What a run's start is noted with beside its log (startFile), for the ticket's next run and a takeover. */
interface StartNote {
  /** The default branch's commit then, and a hash of the ticket's text. */
  main?: string;
  ticket?: string;
  /** The commit its clone started at, and the last one it was to push. */
  base?: string;
  pushed?: string;
  /** The messages of the conversation it goes on with, which it doesn't pay for. */
  earlier?: string[];
  /** Its ticket is a bug's, and the repo has what it takes to show one. */
  bug?: boolean;
  /** The commit of the pstack it works by. */
  pstack?: string;
  /** Its clone as claude was started in it, for an engine that takes the run over to save its work from. */
  clone?: Clone;
  /** That all of the work a kept clone holds is committed, but for what this says (saveWork). */
  whole?: { left: string | null };
}

async function readNote(log: string): Promise<StartNote> {
  const text = await readFile(startFile(log), "utf8").catch(orNull);
  try {
    return JSON.parse(text ?? "{}") as StartNote;
  } catch {
    return {}; // half written, as an engine that was killed leaves it
  }
}

/** The commit a run's clone started at; undefined when it never got one. */
export const startedAt = async (log: string) => (await readNote(log)).base;

/** What a last save came to; one that threw keeps the clone, for another go (Saved). */
export const saving = (work: Promise<Saved | null> | undefined): Promise<Saved | null> =>
  Promise.resolve(work).then(
    (one) => one ?? null,
    (error): Saved => ({ saved: null, lost: message(error), further: false, kept: true }),
  );

/** Why a change its agent calls trivial can't come as small pull requests alone. */
const NO_PARTS =
  "it called its change trivial, which has no small parts: such a change is one pull request, asked for by its title and body";

/** One run of headless Claude Code in its private clone. */
export class ClaudeRun implements WorkerRun {
  protected readonly context: WorkerContext;
  #child?: ChildProcess;
  /** What opens the app for it, on a Mac. */
  #desk?: Desk;
  /** Stops its pre-install and the question of its ticket's type; aborted by stop(), after which claude never starts. */
  protected readonly install = new AbortController();
  protected clone?: Clone;
  /** Whether its repo has a tool of its own that opens its app: asked once, of its default branch. */
  #ownTool = false;
  /** Claude was started in it, by this engine or the one before, so its files are the run's. */
  #worked = false;
  /** Its last commit that is saved. */
  #savedTip?: string;
  /** What it hands in while it works. */
  #going?: GoingParts;
  /** The process tree a stop signalled, for the SIGKILL that follows. */
  #tree?: number[];
  protected totals = new Totals();
  /** What its transcripts say it used so far, once claude has started. */
  #saved?: LiveSpend;
  /** The dollars of `totals`; undefined once they can't be priced. */
  #usd: number | undefined = 0;
  /** The messages of the conversation it goes on with, while it does: none of them is this run's. */
  protected old?: ReadonlySet<string>;
  /** What it logged before it said anything of its own, while it goes on with one (see log). */
  #unsaid?: string[];
  #denials: string[] = [];
  protected result?: StreamEvent;
  protected exit?: { code: number | null; signal: string | null };
  #priceError = false;
  #pstack?: Promise<{ from: string; isOther: boolean }>;

  constructor(context: WorkerContext) {
    this.context = context;
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  /**
   * Its private clone (isolatedClone), copy of the playbooks, brief and outbox, then claude in the
   * clone, sandboxed (sandboxFor), with its own temp folder (runEnv). With a conversation to go on with
   * (Resume), claude goes on with a copy of it and is told only what is new; when it can't be read, or
   * Claude Code refuses it, claude starts afresh with the whole brief.
   */
  async start(): Promise<{ ended: Promise<void> }> {
    const { attempt, deps } = this.context;
    const tools = toolEnv(deps.env);
    const point = await this.#pointToGoOnFrom(tools);
    const clone = await this.ownClone(tools, point);
    const goesOn = point && (await this.#startsThere(clone, point)) ? point : undefined;
    const fix = await this.fixToMake(clone, goesOn);
    const scripts = scriptsOf(await packageJson(clone.dir)); // before a merge: that file may clash
    const env: NodeJS.ProcessEnv = {
      ...runEnv(deps.env, clone.tmp, clone.dir, attempt.session),
      EVIDENCE: evidenceDir(attempt.log),
    };
    const { saved, packages } = await this.#getReady(clone, env, clashOf(fix), goesOn);
    const playbooks = playbooksDir(attempt.log);
    await placePlaybooks(playbooks, (await this.#pickPstack()).from);
    await placeTool(playbooks);
    // Beside them, in the one folder it may read and never write, which goes with the run.
    const rough = await this.context.rough?.(join(playbooks, "rough"));
    const seen = { dir: clone.dir, log: attempt.log };
    const { news, brief } = await this.briefs(clone, seen, {
      ...{ scripts, packages, fix, saved, rough },
    });
    await mkdir(outbox(attempt.log), { recursive: true, mode: 0o700 });
    const { resume } = this.context;
    const look = this.onlyLooks;
    const readOnly = [playbooks, ...(look ? [clone.dir] : [])];
    const desk =
      process.platform === "darwin" && !look ? await this.#openDesk(clone, playbooks) : [];
    Object.assign(env, desk[0] ? { PROVE_DESK: desk[0] } : browserHere(deps.env));
    const { engineFiles, shut = [] } = this.context;
    const own = [clone.dir, clone.tmp, outbox(attempt.log), playbooks, claudeTemp(attempt.session)];
    const made = sandboxFor(clone.dir, clone.tmp, engineFiles, readOnly, desk);
    const sandbox = letIn(made, shut, own);
    const start = async (told?: News) => {
      const text = await brief(told);
      const options = { playbooks, plugin: true, look, resume: told && resume?.file };
      const args = claudeArgs(attempt, scripts, sandbox, options);
      return this.#spawn(clone, args, env, text);
    };
    const { ended } = await start(news);
    if (!news) return { ended };
    this.context.resumed?.(true);
    return { ended: ended.then(() => this.#orAfresh(() => start())) };
  }

  /** The clone with its packages and the work of the run before (#workBefore), and what to tell the agent of both. */
  async #getReady(clone: Clone, env: NodeJS.ProcessEnv, clash?: PrClash, from?: SavePoint) {
    // First, while every file in the clone is still the branch's own: what an agent left there, put back
    // after, could have the engine run anything, outside any sandbox.
    const before = from && (await this.#packages(clone, env));
    const saved = await this.#workBefore(clone, clash, from);
    const tools = toolEnv(this.context.deps.env);
    const theirs =
      saved?.back && from && before?.startsWith(INSTALLED)
        ? await otherPackages(clone, from, tools)
        : "";
    const packages = `${before ?? (await this.#packages(clone, env))}${theirs}`;
    this.context.log(`pre-install: ${packages}`);
    return { saved, packages };
  }

  /** Installs its clone's packages, and Electron with them, if that is safe; answers what to tell the agent. */
  async #packages(clone: Clone, env: NodeJS.ProcessEnv): Promise<string> {
    const { signal } = this.install;
    const unsafe = await unsafeToInstall(clone, toolEnv(this.context.deps.env));
    if (unsafe) return `the engine installed no packages: ${unsafe}.`;
    const said = await preinstall(clone, env, signal).catch(
      (error) => `the engine couldn't install the packages: ${message(error).split("\n")[0]}.`,
    );
    return `${said}${await getElectron(clone, env, signal)}`;
  }

  /** Has the app opened for its agent, whose own sandbox can't on a Mac (proof-desk.ts); where it reads the answers. */
  async #openDesk({ dir, tmp }: Clone, playbooks: string): Promise<string[]> {
    const { attempt, deps, log } = this.context;
    const places = { log: attempt.log, clone: dir, session: attempt.session, env: deps.env };
    const web = { playbooks, tmp, browser: () => getBrowser(deps.env) };
    this.#desk = new Desk({ ...places, ...(!this.#ownTool && { web }), say: log });
    await this.#desk.open();
    // Meanwhile, so that it is there once the agent asks; why it isn't is said then, in the proof.
    if (opensApp(dir, this.#ownTool))
      web.browser().catch((error) => log(`no browser yet: ${message(error)}`));
    return [answersDir(attempt.log)];
  }

  /** The folder of the pstack for this run; `began` is the commit of the one its conversation began with. */
  protected async pstackFor(began?: string): Promise<string> {
    return (await this.context.pstack?.(began)) ?? PSTACK;
  }

  /** The pstack it works by, the same for all of the run, and whether its conversation knows another. */
  #pickPstack() {
    this.#pstack ??= (async () => {
      const { resume, log } = this.context;
      const began = resume && (await readNote(resume.log)).pstack;
      const from = await this.pstackFor(began);
      const { version, commit } = await readVendored(from);
      log(`works by pstack ${version} (${commit.slice(0, 8)})`);
      await this.#noteStart({ pstack: commit });
      return { from, isOther: resume !== undefined && commit !== began };
    })();
    return this.#pstack;
  }

  /** Makes its private clone, where the work it goes on from began, if there is any. */
  protected async ownClone(tools: NodeJS.ProcessEnv, from?: SavePoint): Promise<Clone> {
    const { deps, attempt } = this.context;
    const made = await isolatedClone(deps.isolation, attempt, tools, from, this.onItsBranch);
    this.clone = { ...made, ticket: this.#ticketHash() };
    this.#ownTool = await defaultTool(this.clone, tools);
    return this.clone;
  }

  /** Its ticket's own branch, for a clone of it, once it is on GitHub. */
  protected get onItsBranch(): { landed: string } | undefined {
    const { own } = this.context;
    return own?.on_github ? own : undefined;
  }

  /** The saved work it goes on from; undefined when there is none, or it can only be given as a tag. */
  async #pointToGoOnFrom(tools: NodeJS.ProcessEnv): Promise<SavePoint | undefined> {
    const { attempt, deps, saved, log, fix } = this.context;
    const point = saved?.point;
    if (!point || this.onlyLooks) return undefined;
    const settles = fix !== undefined && "review" in fix && fix.review.adapter === CLASH;
    if (settles !== (point.merged !== undefined)) return undefined; // another kind of run's
    const from = { repo: attempt.repo, number: attempt.number, attempt: saved.attempt };
    const why = await cantGoOn(deps.isolation, from, point, tools).catch(message);
    if (why) log(`attempt ${saved.attempt}'s work isn't put back, only given as a tag: ${why}`);
    return why ? undefined : point;
  }

  /** Whether the default branch, which a ticket's first branch comes from, has gone on since the clone's start. */
  async #isBehind({ mirror, base, baseBranch, defaultBranch }: Clone): Promise<boolean> {
    if (baseBranch !== defaultBranch) return false;
    const g = (...args: string[]) =>
      git(["-C", mirror, ...SAFE, ...args], hardened(toolEnv(this.context.deps.env)));
    return !(await isIn(g, `refs/heads/${defaultBranch}`, base));
  }

  /** Whether the clone's branch has all of that work: a run that pushed it was cut off before it was told. */
  #hasAll({ mirror, base }: Clone, { commit }: SavePoint): Promise<boolean> {
    const env = hardened(toolEnv(this.context.deps.env));
    return isIn((...args) => git(["-C", mirror, ...SAFE, ...args], env), commit, base);
  }

  /** Whether the clone starts where that work did, and the default branch still has what it merges in. */
  async #startsThere({ mirror, base, defaultBranch }: Clone, point: SavePoint): Promise<boolean> {
    if (![point.base, point.tip].includes(base)) return false;
    const g = (...args: string[]) =>
      git(["-C", mirror, ...SAFE, ...args], hardened(toolEnv(this.context.deps.env)));
    return !point.merged || isIn(g, point.merged, `refs/heads/${defaultBranch}`);
  }

  /**
   * Gets the clone ready for the agent: the work of the run before, put back as it was when this run goes on
   * from it, and otherwise given as a tag; and the merge that a run that settles a clash finishes.
   */
  async #workBefore(
    clone: Clone,
    clash: PrClash | undefined,
    from?: SavePoint,
  ): Promise<SavedWork | undefined> {
    const { deps, log } = this.context;
    const begin = async () => (clash ? this.#startMerge(clone, clash) : "HEAD");
    const saved = await this.savedWork(clone);
    if (saved && from) {
      try {
        await putBack(clone, from, toolEnv(deps.env), begin);
        this.#savedTip = from.tip; // so what stands is replaced by more alone
        clone.ticket = (await this.#madeFor(saved)) ?? clone.ticket;
        log(`goes on from the work of attempt ${saved.attempt}, put back as it was`);
        return { ...saved, back: true, moved: await this.#isBehind(clone) };
      } catch (error) {
        log(`couldn't put back attempt ${saved.attempt}'s work: ${message(error)}`);
      }
    }
    if (clash) clone.begun = await begin();
    return saved;
  }

  /** Whether it changes nothing: a last look, or a run that only plans. */
  protected get onlyLooks(): boolean {
    return this.context.look !== undefined || this.context.plan !== undefined;
  }

  /**
   * What the run's agent is told, given what it is `told` is new or else as a whole, and that news.
   * `seen` is where the agent has its clone and the log its other files are named after (outbox,
   * playbooksDir), which on another machine aren't this one's; `rough` says which rough versions this run
   * has. Each brief is kept beside the log.
   */
  protected async briefs(
    clone: Clone,
    seen: { dir: string; log: string },
    {
      rough,
      ...found
    }: Pick<BriefInput, "scripts" | "packages" | "fix" | "saved"> & {
      rough?: string | undefined;
    },
  ): Promise<{ news?: News; brief: (told?: News) => Promise<string> }> {
    const { attempt, deps, title, body, undone, okayed, left } = this.context;
    const playbooks = playbooksDir(seen.log);
    const tools = toolEnv(deps.env);
    const { fix } = found;
    const findings = fix && "review" in fix ? fix.review.findings : [];
    const files = findings.map(({ file }) => file ?? "");
    const touched = [title, body, ...files].join("\n");
    const type = await this.#ticketType();
    const proof: ProofInput = {
      ...{ log: seen.log, base: clone.base, tool: toolFor(this.#ownTool, playbooks) },
      ...{ bug: type === "bugfix", fixes: attempt.fix_pr != null },
    };
    await this.#noteStart({ bug: proof.bug && !this.onlyLooks });
    const skill = await skillOf(clone, tools);
    const { trivial } = this.context;
    const input: BriefInput = {
      ...{ attempt: { ...attempt, log: seen.log }, title, body, ...found },
      ...{ okayed, left, undone },
      agents: await defaultRules(clone, tools),
      mistakes: mistakesSection(
        await readMistakes(clone, tools),
        touched,
        this.context.corrected?.(),
      ),
      pstack: this.onlyLooks ? pstackReading(playbooks) : pstackSection({ dir: playbooks, type }),
      steps: `${pstackSteps({ dir: playbooks, log: seen.log, base: scopeOf(clone), trivial })}\n${proofSection(proof)}`,
      ...(skill && { skill: skillRule(seen.log, skill) }),
      ...(!fix && { pieces: `${this.context.own?.news ?? ""}${piecesRule(seen.log)}` }),
      questions: `${this.context.asks ? `${askProduct(seen.log)}\n` : ""}${this.context.asked ?? ""}`,
    };
    const news = await this.#news(clone, seen, playbooks, proof);
    const brief = async (told?: News) => {
      const { from, isOther } = await this.#pickPstack();
      const start = told && !isOther ? "" : await potetoMode(playbooks, from); // a conversation has its own already
      const text = [`${start}${this.#brief(input, told)}`, ...(rough ? [rough] : [])].join("\n");
      await writeFile(attempt.log.replace(/\.log$/, ".brief.md"), text, { mode: 0o600 });
      return text;
    };
    return { news, brief };
  }

  /** What it is told: with `told` it goes on with a conversation, which has the rest. */
  #brief(input: BriefInput, told?: News): string {
    const { look, plan } = this.context;
    if (look) return lookBrief(input, look.tries, told);
    if (plan) return planBrief(input, plan.before, told);
    if (told && !told.resume.planned) return resumedBrief(input, told);
    return buildBrief({
      ...input,
      planned: told && newPlace(told, input.attempt.branch, input.saved),
    });
  }

  /** Starts claude and gives it its brief; resolves once it runs, with a promise of its end. */
  async #spawn(clone: Clone, args: string[], env: NodeJS.ProcessEnv, brief: string) {
    if (this.install.signal.aborted) throw new Error("stopped before claude started");
    const { attempt, log } = this.context;
    const id = `${attempt.repo}#${attempt.number}/${attempt.attempt}`;
    await this.#noteStart({ clone });
    this.#worked = true;
    log(`run ${id}: claude in ${clone.dir} on ${attempt.branch} from ${clone.base}`);
    const child = atWork(spawn("claude", args, { cwd: clone.dir, env, detached: true }));
    this.#child = child; // at once, so a stop while it starts finds it
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.stdin?.on("error", (error) => this.log(`stdin: ${error.message}`));
    child.stdin?.end(brief);
    const ended = this.#watch(child);
    return { ended };
  }

  /**
   * What is new to the agent whose conversation the run goes on with; undefined when there is none, or
   * it isn't one, which the log says in the engine's words. Notes beside the log what this run starts
   * from, for the next one.
   */
  async #news(
    clone: Clone,
    seen: { dir: string; log: string },
    playbooks: string,
    proof: ProofInput,
  ): Promise<News | undefined> {
    const { attempt, deps, resume, log } = this.context;
    const env = toolEnv(deps.env);
    const ticket = this.#ticketHash();
    await this.#noteStart({ main: await defaultTip(clone, env), ticket, base: clone.base });
    if (!resume) return undefined;
    try {
      await this.goOnWith(await messageIds(resume.file));
    } catch (error) {
      log(`starts over, with the whole brief: its earlier conversation: ${message(error)}`);
      this.context.resumed?.(false);
      return undefined;
    }
    const then = await readNote(resume.log);
    log(`goes on with the conversation of attempt ${resume.attempt}`);
    const mine = then.pushed ?? then.base ?? "";
    return {
      ...{ resume, dir: seen.dir, playbooks, otherPstack: (await this.#pickPstack()).isOther },
      steps: `${stepsAgain({ ...{ dir: playbooks, log: seen.log, base: scopeOf(clone) }, trivial: this.context.trivial })}\n${proofAgain(proof)}`,
      changed: await changedSince(clone, then.main ?? "", env),
      ...(attempt.fix_pr && { onPr: await changedSince(clone, mine, env, clone.base) }),
      rewritten: then.ticket !== ticket,
    };
  }

  /** The ticket's text, as a start is noted with it. */
  #ticketHash(): string {
    const { title, body } = this.context;
    return createHash("sha256").update(`${title}\n${body}`).digest("hex");
  }

  async showsBug(): Promise<boolean> {
    return (await readNote(this.context.attempt.log)).bug === true;
  }

  /** Adds to what is noted, by an engine before this one too: it may have started the run. */
  async #noteStart(more: StartNote): Promise<void> {
    const { log } = this.context.attempt;
    const note = { ...(await readNote(log)), ...more };
    await writeFile(startFile(log), JSON.stringify(note), { mode: 0o600 });
  }

  /**
   * Counts none of an earlier run's messages as this one's; undefined once it starts afresh. Noted
   * before claude starts, so an engine that takes the run over counts as this one does.
   */
  protected async goOnWith(old: ReadonlySet<string> | undefined): Promise<void> {
    await this.#noteStart({ earlier: old && [...old] });
    this.#without(old);
    this.#unsaid = old && [];
  }

  #without(old: ReadonlySet<string> | undefined): void {
    this.old = old;
    this.totals = new Totals(old);
    this.#saved = undefined;
    this.#usd = 0;
  }

  /**
   * Starts claude afresh when it ended without going on with the conversation: it reported an error or
   * exited badly before a word of its own, and not for anything outside it, such as the plan's limit.
   */
  async #orAfresh(start: () => Promise<{ ended: Promise<void> }>): Promise<void> {
    if (this.totals.seen.size > 0) return;
    const { attempt, deps, log, resumed, moved } = this.context;
    // What claude said without a word of its own stays out of the log: it may quote the conversation.
    this.#unsaid = undefined;
    const failed = this.result?.is_error || (this.exit?.code ?? 0) !== 0;
    if (!failed || apiFailure(this.result) || this.install.signal.aborted) {
      log("it ended before it said anything of its own");
      return;
    }
    log(
      "starts over, with the whole brief: Claude Code couldn't go on with its earlier conversation",
    );
    resumed?.(false);
    this.result = undefined;
    this.exit = undefined;
    this.#denials = [];
    try {
      // The copy it may have begun has this run's session id, which it wouldn't use twice.
      const begun = await findTranscript(deps.claudeProjects, attempt.session);
      if (begun) await rm(begun, { force: true });
      await this.goOnWith(undefined);
      const { ended } = await start();
      if (this.pid) moved?.(this.pid);
      await ended;
    } catch (error) {
      log(`couldn't start claude again: ${message(error)}`);
      this.exit = { code: 1, signal: null };
    }
  }

  /**
   * Logs what claude says, but for a run that goes on with a conversation only once it has said
   * something of its own: until then it may be refused, for a reason that quotes the conversation.
   */
  protected log(...lines: string[]): void {
    if (this.#unsaid) this.#unsaid.push(...lines);
    else this.context.log(...lines);
  }

  #saidSo(): void {
    const lines = this.#unsaid ?? [];
    this.#unsaid = undefined;
    this.context.log(...lines);
  }

  /** Starts the merge of the newest base in its clone, for claude to settle what clashes: startMerge's answer. */
  async #startMerge(clone: Clone, { commit, branch, files }: PrClash): Promise<string> {
    const { deps, log } = this.context;
    const g = async (args: string[], vars: NodeJS.ProcessEnv) => {
      const env = { ...hardened(toolEnv(deps.env)), ...vars };
      return (await git(["-C", clone.dir, ...SAFE, ...args], env)).trim();
    };
    const begun = await startMerge(g, commit, join(clone.tmp, "begun.index"));
    log(`merging ${branch} at ${commit} into it; files that clash: ${files.length}`);
    return begun;
  }

  /**
   * For a fix run: what it changes its PR for, its clone checked to start at the commit reviewed, if one
   * was. For one that settles a clash, also what clashes now, with the newest base in the clone (bringBase),
   * or the one that the work it goes on `from` merges in.
   */
  protected async fixToMake(
    clone: Clone,
    from?: SavePoint,
  ): Promise<(Fix & { body: string }) | undefined> {
    const { attempt, deps, fix } = this.context;
    if (!fix) return undefined;
    if ("review" in fix && clone.base !== fix.head) {
      throw new Error(`PR #${fix.pr}'s branch is at ${clone.base}, not the ${fix.head} reviewed`);
    }
    const gh = forRepo(deps.gh, attempt.repo);
    const view = JSON.parse(await gh(["pr", "view", String(fix.pr), "--json", "body"]));
    const { body } = view as { body: string };
    const settles = "review" in fix && fix.review.adapter === CLASH && !this.onlyLooks;
    if (!settles) return { ...fix, body };
    const env = toolEnv(deps.env);
    const to = {
      branch: clone.defaultBranch,
      commit: from?.merged ?? (await defaultTip(clone, env)),
    };
    const clash = await prClash(clone.mirror, clone.base, to, env);
    if (!clash.files.length) throw new Error(`PR #${fix.pr} no longer clashes with ${to.branch}`);
    await bringBase(clone, to.commit, env);
    return { ...fix, body, clash };
  }

  /** The work an earlier try left, once it is in the clone; without it, the run starts afresh. */
  protected async savedWork(clone: Clone): Promise<SavedWork | undefined> {
    const { attempt, deps, saved, log } = this.context;
    if (!saved) return undefined;
    const { repo, number } = attempt;
    const from = { repo, number, attempt: saved.attempt };
    if (saved.point && (await this.#hasAll(clone, saved.point))) {
      log(
        `nothing is left of attempt ${saved.attempt}'s work to go on with: its branch has it all`,
      );
      return undefined;
    }
    const then = await this.#madeFor(saved);
    const rewritten = then !== undefined && then !== this.#ticketHash();
    return bringSaved(clone, from, toolEnv(deps.env)).then(
      (moved) => ({ ...saved, moved, ...(rewritten && { rewritten }) }),
      (error) => {
        log(`couldn't get attempt ${saved.attempt}'s saved work: ${message(error)}`);
        return undefined;
      },
    );
  }

  /** The ticket's text that work was begun for, as a hash; undefined when nobody noted it. */
  async #madeFor({ point, log }: SavedWork): Promise<string | undefined> {
    return point?.ticket ?? (log ? (await readNote(log)).ticket : undefined);
  }

  /**
   * The ticket's `type:` label as GitHub has it now; null when it has none or GitHub can't say: the
   * run goes on without it. A stop ends the call, and then claude never starts.
   */
  async #ticketType(): Promise<string | null> {
    const { attempt, deps, log } = this.context;
    const gh = forRepo(deps.gh, attempt.repo);
    try {
      const view = ["issue", "view", String(attempt.number), "--json", "labels"];
      const issue = await gh(view, this.install.signal);
      return ticketLabels(JSON.parse(issue).labels).type;
    } catch (error) {
      log(
        `the brief leaves its type out: couldn't read the ticket's type: ${message(error).split("\n")[0]}`,
      );
      return null;
    }
  }

  #watch(child: ChildProcess): Promise<void> {
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) =>
      this.onLine(line),
    );
    createInterface({ input: child.stderr as NodeJS.ReadableStream }).on("line", (line) =>
      this.log(`stderr: ${line}`),
    );
    return new Promise((resolve) =>
      child.once("close", (code, signal) => {
        this.exit = { code, signal };
        resolve();
      }),
    );
  }

  /** Takes one line it printed. One that isn't as Claude Code writes them is passed over, and logged. */
  protected onLine(line: string): void {
    try {
      this.#onLine(line);
    } catch (error) {
      this.context.log(`passed over a line it printed: ${message(error)}`);
    }
  }

  #onLine(line: string): void {
    const event = parseEvent(line);
    if (!event) {
      this.log(line);
      return;
    }
    this.log(...logLines(event, this.old !== undefined));
    if (event.type === "system" && event.subtype === "permission_denied") {
      this.#denials.push(denial(event));
    }
    if (event.type === "result") this.result = event;
    if (event.type === "assistant") this.#count(event);
  }

  /** Adds an assistant message's usage to the run's live dollars. */
  #count(event: StreamEvent): void {
    try {
      this.totals.add(event as Entry);
      if (this.totals.seen.size > 0) this.#saidSo();
    } catch (error) {
      this.context.log(`can't count this message: ${message(error)}`);
    }
    void this.price();
  }

  /** Counts what its transcripts and its helpers' have gained; answers whether they gained anything. */
  async look(): Promise<boolean> {
    const { attempt, deps } = this.context;
    this.#saved ??= new LiveSpend(deps.claudeProjects, attempt.session, this.old);
    const grew = await this.#saved.look();
    if (grew) await this.price();
    return grew;
  }

  /** Prices the run so far: by its transcripts, or by what it printed while that is more. */
  protected price(): Promise<void> {
    return this.context
      .prices()
      .then((prices) => {
        const [said, saved] = [this.totals, this.#saved?.totals].map((one) =>
          one ? costSoFar(prices, one.byModel) : 0,
        ) as [number, number];
        this.#usd = Math.max(said, saved);
        this.context.spent(this.#usd);
      })
      .catch((error) => {
        this.#usd = undefined;
        // It counts at what was seen before; say so once.
        if (this.#priceError) return;
        this.#priceError = true;
        this.context.log(`can't price this run: ${message(error)}`);
      });
  }

  /**
   * After an engine start: a run whose engine is gone is stopped, with its process tree, if its
   * worker still runs (its command line carries the session id, so a reused pid is never killed).
   */
  async recover(): Promise<void> {
    const { pid, session, log } = this.context.attempt;
    const { earlier, clone } = await readNote(log);
    if (clone) await this.#takeClone(clone);
    if (earlier) {
      this.#without(new Set(earlier));
      this.#usd = undefined; // nothing of it was seen by this engine: what its row has stands
    }
    if (!pid || !(await isWorker(pid, session))) return;
    const tree = [pid, ...(await descendants(pid))];
    signal(tree, "SIGTERM", tree);
    const deadline = Date.now() + this.context.deps.graceMs;
    while (tree.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    signal(tree, "SIGKILL", tree);
  }

  /**
   * The clone claude was started in, by an engine that is gone. A disk's own number can change when the machine
   * starts again, so it is the one the clones' folder has now.
   */
  async #takeClone(clone: Clone): Promise<Clone> {
    const { attempt, deps } = this.context;
    const disk = await lstat(deps.isolation.workDir).catch(() => null);
    const identity = { ino: clone.identity.ino, dev: disk?.dev ?? clone.identity.dev };
    const [mirror, dir] = [mirrorOf(deps.isolation, attempt.repo), attempt.worktree];
    const apart = namesFor(deps.isolation, attempt.repo); // which its note can't hold
    this.clone = { ...clone, identity, mirror, dir, gitDir: join(dir, ".git"), apart };
    this.#worked = true;
    return this.clone;
  }

  /**
   * Before claude runs: kills the pre-install (its whole group) and keeps claude from starting.
   * Then SIGTERM to claude's group at once, then to every process below it, and SIGKILL to all of
   * them after the grace period. Resolves once the SIGTERMs are sent.
   */
  async stop(): Promise<void> {
    this.install.abort(); // a pre-install still going is killed, and claude never starts
    const pid = this.#child?.pid;
    if (!pid) return;
    // The tree first: a child whose parent has gone is the init process's, past finding.
    const tree = [pid, ...(await descendants(pid))];
    this.#tree = tree;
    signal(tree, "SIGTERM", tree);
    setTimeout(() => signal(tree, "SIGKILL", tree), this.context.deps.graceMs).unref();
  }

  kill(): void {
    if (this.#tree) signal(this.#tree, "SIGKILL", this.#tree);
  }

  /**
   * Kills what the run left running before anything of it is read: anything in claude's group,
   * its tree's SIGKILL now, and (sweep) any process with a file or folder open in its clone,
   * outbox or temp folder.
   */
  async settle(): Promise<void> {
    await this.#desk?.close();
    const pid = this.#child?.pid;
    if (pid) signal([], "SIGTERM", [pid]); // anything it left running in its group
    this.kill();
    const { attempt } = this.context;
    const own = [attempt.worktree, outbox(attempt.log), runTemp(attempt.log)];
    const dirs = [...own, claudeTemp(attempt.session)];
    const found = await sweep(dirs);
    if (found) this.context.log(`killed ${found} process(es) it left running`);
  }

  /** An error it reported, else a non-zero exit; what it was denied; and what it says it cost. */
  outcome(): WorkerOutcome {
    const result = this.result;
    const denied = deniedActions(result, this.#denials);
    // Claude's own figure is the whole conversation's, so a run that goes on with one says what it saw.
    const said = { denied, usd: this.old ? this.#usd : result?.total_cost_usd };
    const cutOff = apiFailure(result);
    if (cutOff) return { failure: `cut short by ${cutOff}`, cause: "outside", ...said };
    if (result?.is_error && result.subtype === "error_max_budget_usd") {
      return {
        failure: "past its dollar budget, by Claude Code's count",
        cause: "budget",
        ...said,
      };
    }
    if (result?.is_error) {
      return { failure: `the run ended in an error (${result.subtype})`, ...said };
    }
    const exit = this.exit;
    if (exit?.signal && !result && !this.#tree) {
      return { failure: `claude crashed (${exit.signal})`, cause: "crash", ...said };
    }
    if (exit && exit.code !== 0) {
      return { failure: `claude exited with ${exit.code ?? exit.signal}`, ...said };
    }
    return said;
  }

  /** What it wrote in its outbox (saidFiles); a file that can't be read says why in its place. */
  async said(): Promise<Said> {
    const { log } = this.context.attempt;
    const files = saidFiles(log);
    const read = (path: string, what: string) =>
      readHanded(log, path, PR_LIMITS.body).then(
        (text) => text?.trim() || null, // an emptied file takes it back
        (error) => `${what} iStack couldn't read: ${message(error)}`,
      );
    const problem = await read(files.problem, "It gave a reason");
    const disputed = await read(files.disputed, "It disputes what the check found, in words");
    const taste = await readHanded(log, files.taste, PR_LIMITS.body).catch(() => null);
    const questions = await readHanded(log, questionsFile(log), PR_LIMITS.body).catch(() => null);
    const trivial = await read(files.trivial, "It gave a reason");
    const drafts = await read(files.drafts, "It listed problems");
    return { problem, disputed, trivial, drafts, taste, questions };
  }

  async asking(): Promise<string | null> {
    return readOutboxFile(questionsFile(this.context.attempt.log), PR_LIMITS.body).catch(
      () => null,
    );
  }

  async answers(text: string): Promise<number | null> {
    const { log } = this.context.attempt;
    await writePrivate(playbooksDir(log), answersFile(log), text);
    return writtenAt(answersFile(log));
  }

  async goingPieces(had: TakenFiles): Promise<GoingHanded | null> {
    const { attempt, deps } = this.context;
    const clone = this.clone;
    if (this.onlyLooks || attempt.fix_pr || !clone || !this.#worked) return null;
    this.#going ??= new GoingParts(attempt);
    const going = this.#going;
    const pieces = await going.take(clone, had, toolEnv(deps.env), deps.fetchMs);
    return { base: clone.base, pieces, refused: going.refused };
  }

  async pieceNews(text: string): Promise<number | null> {
    const { log } = this.context.attempt;
    await writePrivate(playbooksDir(log), newsFile(log), text);
    return writtenAt(newsFile(log));
  }

  async wrote(): Promise<number | null> {
    const { log } = this.context.attempt;
    return handedAt(log, prFiles(log).body);
  }

  async looked(): Promise<string | null> {
    const { log } = this.context.attempt;
    const read = readHanded(log, lookFile(log), PR_LIMITS.body);
    return read.catch(() => null);
  }

  /** Its plan, and whether its branch has moved on from where it began, though it was to change nothing. */
  async planned(): Promise<Planned> {
    const { log } = this.context.attempt;
    const read = readHanded(log, planFile(log), PR_LIMITS.body);
    return { text: await read.catch(() => null), committed: await this.committed() };
  }

  protected async committed(): Promise<boolean | null> {
    const clone = this.clone;
    const { attempt, deps } = this.context;
    if (!clone || !this.#child) return null;
    const tip = serial(clone.mirror, () =>
      harvest(clone, attempt, toolEnv(deps.env), deps.fetchMs),
    );
    return tip.then(
      (one) => one !== clone.base,
      () => null,
    );
  }

  /** Where its transcript is, if anywhere. */
  protected transcript(): Promise<string | undefined> {
    const { attempt, deps } = this.context;
    return findTranscript(deps.claudeProjects, attempt.session);
  }

  /** Its transcript, once it holds an answer that the conversation it went on with doesn't. */
  async conversation(): Promise<string | null> {
    const file = await this.transcript();
    if (!file) return null;
    const now = await messageIds(file).catch(() => new Set<string>());
    return [...now].some((one) => !this.old?.has(one)) ? file : null;
  }

  /** Its work, saved in the mirror (saveWork), once claude has run. */
  async save(): Promise<Saved | null> {
    const clone = this.clone;
    const { attempt, deps } = this.context;
    if (!clone || !this.#worked || this.onlyLooks) return null;
    if (!(await isFolder(clone.dir))) return { saved: null, lost: CLONE_GONE, further: false };
    return serial(clone.mirror, () => saveWork(clone, attempt, toolEnv(deps.env), deps.fetchMs));
  }

  /** What save does, of a run that is over, from the clone that was kept for it. */
  async saveAgain(): Promise<Saved | null> {
    const { attempt, deps } = this.context;
    const { clone, whole } = await readNote(attempt.log);
    if (!clone || !(await isFolder(attempt.worktree)))
      return { saved: null, lost: CLONE_GONE, further: false };
    const its = await this.#takeClone(clone);
    return serial(its.mirror, () => saveWork(its, attempt, toolEnv(deps.env), deps.fetchMs, whole));
  }

  /** Notes how a clone is to be saved from later (saveAgain), when that isn't as claude was started in it. */
  protected noteWhole = (clone: Clone, left: string | null) =>
    this.#noteStart({ clone, whole: { left } });

  /** Its commits so far (saveCommits), while claude works on. */
  async saveNow(): Promise<Saved | null> {
    const clone = this.clone;
    const { attempt, deps } = this.context;
    if (!clone || !this.#worked || this.onlyLooks) return null;
    const saved = await serial(clone.mirror, () =>
      saveCommits(clone, attempt, toolEnv(deps.env), deps.fetchMs, this.#savedTip),
    );
    this.#savedTip = saved?.point?.tip ?? this.#savedTip;
    return saved;
  }

  async pr(opened: boolean, note?: string): Promise<number | null> {
    const { fix_pr } = this.context.attempt;
    if (this.onlyLooks) return null; // whatever its outbox holds
    // Its PR is already there, so only a push makes it this run's.
    if (fix_pr) return opened ? this.#pushFix(fix_pr, note) : null;
    // One from its ticket's own branch is an earlier run's, maybe closed: pieces.ts finds or opens that.
    const found = this.context.own ? null : await this.#findPr();
    if (found !== null || !opened) return found;
    return this.#openPr(note);
  }

  /**
   * The PR open on the run's branch, if there is one in this repo (not a fork's, whose branch
   * could have the same name) opened by gh's own login, the engine.
   */
  async #findPr(): Promise<number | null> {
    const { attempt, deps } = this.context;
    const gh = forRepo(deps.gh, attempt.repo);
    const fields = "number,isCrossRepository,author";
    const args = ["pr", "list", "--head", attempt.branch, "--state", "all", "--json", fields];
    const found = JSON.parse(await github(gh(args))) as {
      number: number;
      isCrossRepository: boolean;
      author?: { login?: string };
    }[];
    const login = await this.context.login();
    const ours = found.find((pr) => !pr.isCrossRepository && pr.author?.login === login);
    return login ? (ours?.number ?? null) : null;
  }

  /** What it hands in for its ticket's own branch (WorkerRun.pieces). */
  async pieces(well: boolean, note?: string, had: TakenFiles = new Map()): Promise<Handed | null> {
    const { attempt, own } = this.context;
    const clone = this.clone;
    if (this.onlyLooks || attempt.fix_pr || !clone) return null;
    const asked = await readPieces(attempt.log, clone.dir, had);
    if (!asked.length && !(well && (own || had.size))) return null;
    const taken = serial(clone.mirror, () => this.#handed(clone, asked, well, had, note));
    // A full disk, say, is no fault of the work: the ticket goes on from what is saved of it.
    return taken.catch((error) => {
      const { message: why } = error as Error;
      if (error instanceof NotTrivial) throw error;
      const its = error instanceof Refused || /couldn't find remote ref/.test(why); // it renamed its branch
      throw its ? error : new Outside(why);
    });
  }

  /** Checks what it hands in and keeps it, for `pieces`; null for nothing. */
  async #handed(clone: Clone, asked: HandedPiece[], well: boolean, had: TakenFiles, note?: string) {
    const { attempt, deps } = this.context;
    const env = toolEnv(deps.env);
    const made = await harvest(clone, attempt, env, deps.fetchMs);
    const refused = (error: Refused) => this.#noGithub(error);
    const pieces = await checkPieces(clone, made, asked, env, had, refused);
    const bad = pieces.find((one) => one.problem !== undefined)?.problem;
    const { whole, problem = bad } =
      well && !bad
        ? await this.#wholeOf(clone, made, pieces.length + had.size > 0, note)
        : { whole: null };
    const tip = whole?.tip ?? pieces.findLast((one) => one.tip !== null)?.tip;
    // Not once parts of it are on their way: it then goes on as it began.
    if (tip && !had.size && (await this.#isTrivial(clone, tip)))
      return this.#straight(clone, whole, well, problem);
    if (tip) await keepHanded(clone, attempt, tip, env);
    const handed = { base: clone.base, pieces, whole, ...(!bad && problem && { problem }) };
    return pieces.length || whole ? handed : null;
  }

  /**
   * A change taken as trivial goes straight through, with no small pull request: as the whole of its ticket's
   * branch, or, before there is one, as any other run's (`pr`).
   */
  async #straight(clone: Clone, whole: Whole | null, well: boolean, problem?: string) {
    const { attempt, deps, own } = this.context;
    if (well && !whole && !problem) throw new Refused(NO_PARTS);
    if (!own) return null;
    if (problem) throw new Refused(problem);
    if (!whole) return null;
    await keepHanded(clone, attempt, whole.tip, toolEnv(deps.env));
    return { base: clone.base, pieces: [], whole };
  }

  /** Whether the run says that all up to `tip` is trivial, and iStack takes it as that (`weigh`). */
  async #isTrivial(clone: Clone, tip: string): Promise<boolean> {
    const { deps, weigh } = this.context;
    if (tip === clone.base || !weigh) return false;
    return weigh(() => branchChange(clone, tip, toolEnv(deps.env)));
  }

  /** Has a change that is called trivial and holds something in `.github/` answered: it isn't (`weigh`). */
  async #noGithub(error: unknown): Promise<void> {
    if (error instanceof GithubFiles) await this.context.weigh?.(() => Promise.reject(error));
  }

  /** The whole, or why it can't be taken: that loses none of the pieces below it. Without any, it throws. */
  async #wholeOf(clone: Clone, made: string, hasPieces: boolean, note?: string) {
    try {
      return { whole: await this.#whole(clone, made, note) };
    } catch (error) {
      await this.#noGithub(error);
      if (!hasPieces || !(error instanceof Refused)) throw error;
      return { whole: null, problem: error.message };
    }
  }

  /** The big pull request its ticket's branch is to be, if it asked for one. */
  async #whole(clone: Clone, made: string, note?: string): Promise<Whole | null> {
    const words = await this.#words().catch((error) => {
      if (error instanceof Outside) throw error;
      throw new Refused((error as Error).message); // it is what its agent wrote
    });
    if (words === null) return null;
    const skill = await this.#toPush(clone, made, { body: words.body, before: "" });
    const body = await readFile(await this.#toSend(words.body, note, skill), "utf8");
    return { title: this.#titleOf(words.title), body, tip: skill.tip };
  }

  #titleOf(title: string): string {
    return (title.split("\n")[0]?.trim() || this.context.title).slice(0, 256);
  }

  /**
   * Whether this run may hand in with no commit: a fix run whose review asked for nothing but proof, or one
   * whose ticket's work is all in its branch already.
   */
  get #mayOnlyProve(): boolean {
    const { fix, own } = this.context;
    if (own?.some) return true;
    return fix !== undefined && "review" in fix && asksOnlyProof(fix.review);
  }

  /** The commits to push of a snapshot, checked, with the run's edit of the skill on top if it left one. */
  async #toPush(
    clone: Clone,
    made: string,
    said: { body: string; before: string },
  ): Promise<SkillEdit> {
    const { attempt, deps, log } = this.context;
    const env = toolEnv(deps.env);
    const check = () => checkIncoming(clone, made, env);
    if (made !== clone.base) await check();
    const own = await withoutMentions(clone, made, env);
    await checkSettled(clone, own, said, env);
    const skill = await withSkillEdit(clone, own, attempt.log, env);
    if (skill.problem) log(`its edit of the skill was left out: ${skill.problem}`);
    // Refuses a run that made nothing at all, but one that only had proof to hand in.
    if (skill.tip === clone.base && !this.#mayOnlyProve) await check();
    return skill;
  }

  /**
   * Pushes what the run asked for in its outbox (see prFiles). First one snapshot of its branch
   * into the mirror (harvest); everything after reads the mirror, so nothing the worker still
   * changes counts. Then its outbox, read untrusted; the snapshot checked (checkIncoming: commits,
   * ancestry, size, secrets; checkSettled, by the body its PR has `before`); its edit of the skill that proves a change, put on top (skill-edit.ts);
   * `weigh`, for one that says its change is trivial; `ready`, for a last check; and the push from the mirror. Answers the title it wrote and the file
   * holding the PR body to send (#toSend, with `note`), and the commit its PR stays at when it handed in
   * proof alone; null when it asked for nothing.
   */
  async #pushAsked(
    note?: string,
    ready: (clone: Clone) => Promise<void> = async () => {},
    before = "",
  ) {
    const clone = this.clone;
    const { attempt, deps, log } = this.context;
    if (!clone) throw new Error("it has no clone");
    const env = toolEnv(deps.env);
    return serial(mirrorOf(deps.isolation, attempt.repo), async () => {
      const made = await harvest(clone, attempt, env, deps.fetchMs);
      log(`snapshot: ${made}`);
      const words = await this.#words();
      if (words === null) return null;
      const { weigh } = this.context;
      const skill = await this.#toPush(clone, made, { body: words.body, before }).catch(
        async (error) => {
          await this.#noGithub(error);
          throw error;
        },
      );
      const { tip } = skill;
      const same = tip === clone.base;
      if (!same) await weigh?.(() => branchChange(clone, tip, env));
      await ready(clone);
      if (!same) {
        await this.#noteStart({ pushed: tip });
        this.context.pushing?.(tip);
        await github(pushIncoming(clone, attempt, tip, env));
      }
      const sent = await this.#toSend(words.body, note, skill);
      return { title: words.title, sent, same: same ? tip : null };
    });
  }

  /** The PR's title and body it wrote in its outbox, read untrusted; null when it asked for nothing. */
  async #words(): Promise<{ title: string; body: string } | null> {
    const { attempt } = this.context;
    const files = prFiles(attempt.log);
    const body = await readHanded(attempt.log, files.body, PR_LIMITS.body);
    if (body === null) return null;
    const title = (await readHanded(attempt.log, files.title, PR_LIMITS.title)) ?? "";
    const secret = findSecret(`${title}\n${body}`);
    if (secret) throw new Error(`its PR's title or body holds what looks like a secret: ${secret}`);
    const check = (await github(Promise.resolve(this.clone?.apart?.()))) ?? null;
    await refuseNames(check, OF_PR, `${title}\n${body}`);
    const dir = this.clone?.dir ?? "";
    return { title: publicText(title, dir), body: publicText(body, dir) };
  }

  /** The file holding the PR body to send (withNote, prBody), beside the log, out of the worker's reach. */
  async #toSend(words: string, note?: string, skill?: SkillEdit): Promise<string> {
    const { log, repo, number } = this.context.attempt;
    const own = (body: string) => prBody(withNote(body, note), repo, number);
    const sent = log.replace(/\.log$/, ".pr-body.md");
    await writeFile(sent, skill ? withSkillNote(words, skill, own) : own(words), { mode: 0o600 });
    return sent;
  }

  /**
   * Whether a run that asked for nothing, or made nothing, has answered all the same, by disputing what the
   * check found. One that left work of its own, committed or not, hasn't; what an earlier run left and this
   * one found in its clone, and left as it was, is none.
   */
  async #onlyDisputes(): Promise<boolean> {
    const left = await saving(this.save());
    if (left && (left.further || left.lost !== null || left.left?.length)) return false;
    if (left?.saved && left.point?.tip !== this.context.saved?.point?.tip) return false;
    return this.context.onlyDisputes?.() === true;
  }

  /** Opens the PR the run asked for: `gh pr create` with its title and body. No labels, ever. */
  async #openPr(note?: string): Promise<number | null> {
    const asked = await this.#pushAsked(note);
    if (!asked) return null;
    const { attempt, deps, log } = this.context;
    const title = this.#titleOf(asked.title);
    const gh = forRepo(deps.gh, attempt.repo);
    const body = ["--body-file", asked.sent];
    await github(gh(["pr", "create", "--head", attempt.branch, "--title", title, ...body]));
    log(`opened its PR: ${title}`);
    return this.#findPr();
  }

  /**
   * Pushes a fix run's commits onto its PR's branch, then updates the PR's body: only that, if it wrote one,
   * for a run whose answer is a dispute (#onlyDisputes). Throws Superseded, with nothing pushed, when the PR
   * is no longer open at the commit the run started from: asked of GitHub just before the push, and again if
   * the push is refused (pushIncoming's lease). A run that handed in proof alone pushes nothing: the body
   * is then all it hands in, so it must be updated.
   */
  async #pushFix(pr: number, note?: string): Promise<number | null> {
    const { attempt, deps, log } = this.context;
    const gh = forRepo(deps.gh, attempt.repo);
    const still = async (clone: Clone) => {
      const args = ["pr", "view", String(pr), "--json", "state,headRefOid"];
      const now = JSON.parse(await github(gh(args))) as { state: string; headRefOid: string };
      const moved =
        now.state !== "OPEN"
          ? `was ${now.state.toLowerCase()}`
          : now.headRefOid !== clone.base && `got other commits (now ${now.headRefOid})`;
      if (moved) throw new Superseded(`PR #${pr} ${moved} while it ran, so nothing was pushed`);
    };
    const settles = this.clone?.merged !== undefined;
    const said = settles ? await github(gh(["pr", "view", String(pr), "--json", "body"])) : "{}";
    const { body = "" } = JSON.parse(said) as { body?: string };
    let did = `pushed its fixes to PR #${pr}`;
    const only = async () => {
      if (!this.clone || !(await this.#onlyDisputes())) return null;
      await still(this.clone);
      did = `it changed nothing, and disputes what the check of PR #${pr} found`;
      const words = await this.#words();
      return { sent: words && (await this.#toSend(words.body, note)), same: null };
    };
    const pushed = await this.#pushAsked(note, still, body).catch(async (error) => {
      const answer = error instanceof NoCommits ? await only() : null;
      if (answer) return answer;
      const moved = this.clone && (await still(this.clone).catch((one) => one));
      throw moved instanceof Superseded ? moved : error;
    });
    const asked = pushed ?? (await only());
    if (!asked) return null;
    const { sent, same } = asked;
    const edit = async () => sent && gh(["pr", "edit", String(pr), "--body-file", sent]);
    if (same) {
      await github(edit());
      log(`handed in its proof for PR #${pr}, with no new commit`);
      this.context.provedOnly?.(same);
      return pr;
    }
    log(did);
    // The fixes are up already: a body that can't be updated is no reason to fail the run.
    await edit().catch((error) => log(`couldn't update PR #${pr}'s body: ${message(error)}`));
    return pr;
  }

  async discard(keepCopy = false): Promise<string | null> {
    const { attempt, deps } = this.context;
    const left = await discard(deps.isolation, attempt, toolEnv(deps.env), keepCopy);
    const copy = remove(playbooksDir(attempt.log), { in: runsDirOf(deps.isolation) });
    const kept = await copy.then(() => dropDesk(attempt.log)).then(() => null, message);
    return left ?? kept;
  }

  /** From its transcript, priced; none when there is no transcript or no usage. */
  async usage(): Promise<WorkerUsage> {
    const { attempt, deps } = this.context;
    const transcript = await findTranscript(deps.claudeProjects, attempt.session);
    if (!transcript) throw new Error(`no transcript for session ${attempt.session}`);
    const used = await claudeCodeReader(deps.claudeProjects).read({
      ...{ transcript, without: this.old },
    });
    const usd = costUsd(await this.context.prices(), used.byModel);
    const { models, effort, tokens, sessions } = used;
    return { models, effort, tokens, usd, sessions };
  }
}

/** What a run's own changes are looked at against: where it started, or the base it merges in. */
const scopeOf = ({ base, merged }: Clone) => merged ?? base;

/** The PR body to send: it closes the run's own issue, whether it says so or not, and no other (closingOnly). */
export function prBody(body: string, repo: string, number: number): string {
  const { text, closes } = closingOnly(body, repo, number);
  return `${text.trimEnd()}${closes ? "" : `\n\nCloses #${number}`}\n`;
}

const NOTE = "## A note from iStack";

/** The body with the engine's own note at its end, in place of one it had: a fix run starts from the body before. */
export function withNote(body: string, note?: string): string {
  const own = body.replace(new RegExp(`^${NOTE}\\r?\\n.*(\\r?\\n)*`, "gm"), "");
  return note ? `${own.trimEnd()}\n\n${NOTE}\n${note}\n` : own;
}

export const claudeCode: WorkerAdapter = {
  agent: "claude-code",
  run: (context) => new ClaudeRun(context),
};
