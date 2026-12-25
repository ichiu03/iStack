// A pull request's version of the app, run on this Mac with sample data: a private copy of exactly
// one commit in a temp folder, its packages from the lockfile, its build, then the app over the
// pretend GitHub, Claude and Alfred of its own `test-support/`. An agent wrote that code, so it is
// given an environment built from a short list of names (`copyEnv`), with a home folder of its own
// and no login, and on a Mac each step that runs it is behind a lock (lock.ts).
//
// The copy's folder (`dir`) holds two folders that are the code's, the files and a temp folder, and
// beside them iStack's own: the log, the mark (left.ts) and what opens the app. The code can't change
// those. Once any of it has run, iStack opens nothing in its two folders, nor the paths of these: a
// link may be there.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, existsSync, openSync } from "node:fs";
import { open, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { preinstall, preinstallEnv } from "../conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../conductor/claude-worker.ts";
import { ELECTRON, electronVars } from "../conductor/electron.ts";
import { makeTemp } from "../conductor/isolation.ts";
import type { Gh } from "../gh.ts";
import type { WebSetting } from "../prove/web-setting.ts";
import { packageRoot } from "../registry.ts";
import { copyPr } from "../review/clone.ts";
import { endLeft } from "./left.ts";
import { type LockPlaces, locked } from "./lock.ts";
import { TRY_LOOK } from "./pictures.ts";
import type { TryPull } from "./pull.ts";
import { webApp } from "./web-app.ts";

/**
 * The iStack that runs this (the repo, or the packaged app), which a pull request can't change: its
 * package.json says which pnpm installs and builds the copy, and PRACTICE opens the copy's app on
 * sample data.
 */
const HERE = packageRoot(import.meta.dirname);
const PRACTICE = join(HERE, "test-support/practice.ts");
const STEP_MS = 10 * 60_000;
const OPEN_MS = 2 * 60_000;

export interface CopyRequest {
  gh: Gh;
  repo: string;
  pull: TryPull;
  /** Where git fetches from; GitHub when not given. */
  url?: string;
  env: NodeJS.ProcessEnv;
  /** An empty folder everything goes in. */
  dir: string;
  /** Stops whatever is running for it. */
  signal: AbortSignal;
  say: (line: string) => void;
  /** More folders its code may use, for tests. */
  more?: string[];
  /** What opens the app, when it isn't PRACTICE: then it is taken for iStack's own. */
  practice?: string;
}

export interface Copy {
  /** The version's files, built. */
  root: string;
  /** What its code runs with. */
  env: NodeJS.ProcessEnv;
  /** The node that runs its programs. */
  node: string;
  /** What its code is locked out of, and where it may write. */
  lock: LockPlaces;
  /** The file its programs print to. */
  log: string;
  /** How it is started when it is a web app; null for iStack's own. */
  web: WebSetting | null;
}

export interface OpenOptions {
  /** A port the window can be driven through. */
  port?: string;
  /** What opens the app, when it isn't PRACTICE. */
  practice?: string;
  /** How long it may take to open. */
  openMs?: number;
}

/** An app opened by `openApp`. */
export interface Opened {
  /** Settles once its window has closed, or it was stopped; `clean` ends what it left running. */
  closed: Promise<unknown>;
}

/**
 * The node that runs the copy's programs: this one, unless this is the packaged app, whose own can't
 * open a window for another program. Then it is the user's, which the pretend GitHub and Claude are
 * run with too, and it must be as new as iStack needs.
 */
export async function findNode(
  env: NodeJS.ProcessEnv,
  packaged = "electron" in process.versions,
): Promise<string> {
  if (!packaged) return process.execPath;
  const { engines } = JSON.parse(await readFile(join(HERE, "package.json"), "utf8"));
  const least = Number(/\d+/.exec(engines.node)?.[0]);
  const ask = ["-p", "process.execPath + ' ' + process.versions.node"];
  const { stdout } = await promisify(execFile)("node", ask, { env }).catch(() => ({ stdout: "" }));
  const [, node = "", version = "0"] = /^(.*) (\S+)\s*$/.exec(stdout) ?? [];
  if (Number.parseInt(version, 10) >= least) return node;
  const found = node ? `the one it found is ${version}` : "it found none";
  throw new Error(
    `This needs Node ${least} or newer on this Mac to build the pull request's version, and ${found}. ` +
      "Install it with “brew install node”, then try again.",
  );
}

/** What a window needs to find the screen where that isn't a Mac's. */
const SCREEN = ["DISPLAY", "XAUTHORITY"];

/**
 * The only environment the copy's code gets: the pre-install's (allowlisted names, HOME and every
 * cache in `tmp`, no Claude login), with git kept to local folders, so nothing reaches GitHub.
 */
export function copyEnv(env: NodeJS.ProcessEnv, tmp: string, root: string, session: string) {
  const focus = env.ISTACK_NO_FOCUS === "1" ? { ISTACK_NO_FOCUS: "1" } : {};
  const screen = SCREEN.flatMap((name) => (env[name] ? [[name, env[name]]] : []));
  return {
    ...preinstallEnv(runEnv(env, tmp, root, session), tmp),
    ...{ GIT_ALLOW_PROTOCOL: "file", ...focus, ...Object.fromEntries(screen) },
  };
}

/** A signal to a process group; false once nothing is left of it. */
function signalGroup(child: ChildProcess, name: NodeJS.Signals | 0): boolean {
  try {
    return child.pid !== undefined && process.kill(-child.pid, name);
  } catch {
    return false;
  }
}

/**
 * Ends a program and everything in its process group, and waits until it has gone, so nothing still
 * writes in the folder about to be deleted: SIGTERM, then after 10 s SIGKILL.
 */
async function endGroup(child: ChildProcess): Promise<void> {
  for (const name of ["SIGTERM", "SIGKILL"] as const) {
    signalGroup(child, name);
    for (let waited = 0; waited < 100 && signalGroup(child, 0); waited++) await sleep(100);
  }
}

/**
 * Starts a program of the copy in a process group of its own, printing to the copy's log. `signal`
 * ends the group. `ended` settles with its exit code once all of the group has gone.
 */
function start(command: string[], copy: Copy, signal: AbortSignal, more: "ipc"[] = []) {
  signal.throwIfAborted();
  const [file = "", ...args] = locked(command, copy.lock);
  const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW } = constants;
  const out = openSync(copy.log, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
  const child = spawn(file, args, {
    ...{ cwd: copy.root, env: copy.env, detached: true, stdio: ["ignore", out, out, ...more] },
  });
  closeSync(out);
  const end = () => void endGroup(child);
  signal.addEventListener("abort", end, { once: true });
  const ended = once(child, "exit")
    .then(async ([code]) => {
      await endGroup(child);
      return code as number | null;
    })
    .finally(() => signal.removeEventListener("abort", end));
  return { child, ended };
}

/** `signal`, which also aborts, saying `why`, once `ms` have passed; unless `clear` comes first. */
function within(signal: AbortSignal, ms: number, why: string) {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(new Error(why)), ms).unref();
  return { signal: AbortSignal.any([signal, late.signal]), clear: () => clearTimeout(timer) };
}

const LAST_BYTES = 16 * 1024;

/** The last lines the copy's programs printed, of however much. */
async function lastLines({ log }: Copy): Promise<string> {
  const file = await open(log, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = await file.stat();
    const { buffer, bytesRead } = await file.read({
      ...{ buffer: Buffer.alloc(LAST_BYTES), position: Math.max(0, size - LAST_BYTES) },
    });
    const text = buffer.toString("utf8", 0, bytesRead);
    return text.trim().split("\n").slice(-8).join("\n");
  } finally {
    await file.close();
  }
}

/** Runs one step in the copy; a failure says which, with the last lines it printed. */
async function step(what: string, command: string[], copy: Copy, signal: AbortSignal) {
  const limit = within(signal, STEP_MS, `${what} took over ${STEP_MS / 60_000} minutes.`);
  const code = await start(command, copy, limit.signal).ended.finally(limit.clear);
  limit.signal.throwIfAborted();
  if (code !== 0) throw new Error(`${what} failed: ${await lastLines(copy)}`);
}

/** Whether a package.json names packages the version needs. */
function needsPackages(text: string): boolean {
  const { dependencies, devDependencies } = JSON.parse(text) as Record<string, object | undefined>;
  return Object.keys({ ...dependencies, ...devDependencies }).length > 0;
}

/** The commit's files with their packages, no script of theirs run but Electron's own download (electron.ts). */
async function install(copy: Copy, says: string, tmp: string, signal: AbortSignal): Promise<void> {
  const said = await preinstall(
    { dir: copy.root, tmp, lock: copy.lock, keep: false },
    copy.env,
    signal,
  );
  const electron = join(copy.root, ELECTRON);
  const wanted = copy.web ? join(copy.root, "node_modules") : electron;
  if ((!copy.web || needsPackages(says)) && !existsSync(wanted)) {
    throw new Error(`Its packages couldn't be installed: ${said}`);
  }
  if (copy.web) return;
  const env = { ...copy.env, ...(await electronVars(tmp)) };
  await step("Getting Electron", [copy.node, electron], { ...copy, env }, signal);
}

/** The pull request's commit, copied, installed and built in `dir`; `clean` ends and removes it. */
export function appCopy(request: CopyRequest) {
  const { gh, repo, pull, url, env, dir, signal, say, more = [], practice } = request;
  const session = randomUUID();
  const mark = join(dir, "mark");
  return {
    async make(): Promise<Copy> {
      const node = await findNode(env);
      say(`Copying commit ${pull.head} …`);
      const branch = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"], signal)).trim();
      const { clone: root } = await copyPr({
        ...{ url: url ?? `https://github.com/${repo}.git`, pr: pull.number, head: pull.head },
        // Its base branch may be gone once it's merged, and only its files matter here.
        ...{ baseRef: branch, defaultBranch: branch, dir, env, signal },
      });
      signal.throwIfAborted();
      // As it was committed: none of its code has run, and copyPr leaves no links.
      const says = await readFile(join(root, "package.json"), "utf8").catch(() => "{}");
      const web = practice === undefined ? webApp(says) : null;
      const tmp = await makeTemp({ log: join(dir, "a.log"), session }, HERE, "");
      await writeFile(mark, "", { flag: "wx" });
      const own = copyEnv(env, tmp, root, session);
      // npm is found on the PATH it runs with, so the lock is told that one.
      const engine = { ...env, PATH: own.PATH };
      const lock = { env: engine, own: [root, tmp, ...more], read: [dir], mark, node };
      const copy = { root, env: own, node, lock, log: join(dir, "app.log"), web };
      say("Installing its packages from the lockfile (a few minutes) …");
      await install(copy, says, tmp, signal);
      if (web) return copy; // its script builds what it needs
      say("Building it …");
      await step("The build", ["pnpm", "run", "build"], copy, signal);
      return copy;
    },
    /**
     * Ends whatever it left running, then deletes it. Answers null, or in plain words what is still
     * there: with one of its programs running, nothing is deleted, since it could put a link to the
     * user's files in the way.
     */
    async clean(): Promise<string | null> {
      const left = existsSync(mark) ? await endLeft(mark) : null;
      if (left) return `${left} Its copy is still in ${dir}.`;
      // From the window this runs on Electron's node, which takes a .asar file, as Electron itself in
      // the copy has, for a folder: it could never delete it.
      Object.assign(process, { noAsar: true });
      const gone = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
      await rm(claudeTemp(session), gone);
      await rm(dir, gone);
      return null;
    },
  };
}

/**
 * What opens the app, put beside the copy: in the packaged app it is inside an archive, which no other
 * node reads, and the lock lets the code read it there.
 */
async function practiceIn({ log }: Copy, practice = PRACTICE): Promise<string> {
  const file = join(dirname(log), practice === PRACTICE ? "practice.mts" : basename(practice));
  await writeFile(file, await readFile(practice, "utf8"), { flag: "wx" });
  return file;
}

/**
 * Opens the copy with sample data; resolves once its window is on its way up. `signal` ends it, open
 * or not, and so does taking over `openMs` to open.
 */
export async function openApp(
  copy: Copy,
  signal: AbortSignal,
  { port, practice, openMs = OPEN_MS }: OpenOptions,
): Promise<Opened> {
  const debug = port === undefined ? [] : [`--remote-debugging-port=${port}`];
  const opener = await practiceIn(copy, practice);
  // Chromium's own sandbox can't start inside the lock, nor for every user of a Linux machine.
  const command = [copy.node, opener, copy.root, TRY_LOOK, "--no-sandbox", ...debug];
  const limit = within(signal, openMs, `The sample app didn't open in ${openMs / 1000} seconds.`);
  const { child, ended } = start(command, copy, limit.signal, ["ipc"]);
  const early = ended.then(async (code) => {
    const { aborted, reason } = limit.signal;
    const why = aborted ? reason.message : `The sample app stopped before it opened (${code}).`;
    throw new Error(`${why}\n${await lastLines(copy)}`);
  });
  early.catch(() => {}); // after it opened, its end is no error
  await Promise.race([once(child, "message"), early]).finally(limit.clear);
  return { closed: ended };
}
