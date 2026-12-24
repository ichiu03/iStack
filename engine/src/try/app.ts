// A pull request's version of the app, run on this Mac with sample data: a private copy of exactly
// one commit in a temp folder, its packages from the lockfile, its build, then the app over the
// pretend GitHub, Claude and Alfred of its own `test-support/`. An agent wrote that code and
// nothing here is a sandbox, so what limits it is what it is given: an environment built from a
// short list of names (`copyEnv`), with a home folder of its own and no login.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { preinstall, preinstallEnv } from "../conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../conductor/claude-worker.ts";
import { remove, removeTemp } from "../conductor/delete.ts";
import { CLAUDE_TEMP, makeTemp } from "../conductor/isolation.ts";
import type { Gh } from "../gh.ts";
import { copyPr } from "../review/clone.ts";
import { TRY_LOOK } from "./pictures.ts";
import type { TryPull } from "./pull.ts";

/** Opens the copy's app on sample data; from this checkout, so a pull request can't change it. */
export const PRACTICE = join(import.meta.dirname, "../../../test-support/practice.ts");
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
}

export interface Copy {
  /** The version's files, built. */
  root: string;
  /** What its code runs with. */
  env: NodeJS.ProcessEnv;
  /** The file its programs print to. */
  log: string;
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
  /** Settles once its window has closed, or it was stopped, and what it started has gone. */
  closed: Promise<unknown>;
}

/**
 * The only environment the copy's code gets: the pre-install's (allowlisted names, HOME and every
 * cache in `tmp`, no Claude login), with git kept to local folders, so nothing reaches GitHub.
 */
export function copyEnv(env: NodeJS.ProcessEnv, tmp: string, root: string, session: string) {
  const focus = env.ISTACK_NO_FOCUS === "1" ? { ISTACK_NO_FOCUS: "1" } : {};
  return {
    ...preinstallEnv(runEnv(env, tmp, root, session), tmp),
    ...{ GIT_ALLOW_PROTOCOL: "file", ...focus },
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
  const [file = "", ...args] = command;
  const out = openSync(copy.log, "a");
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

/** The last lines the copy's programs printed. */
const lastLines = async ({ log }: Copy) =>
  (await readFile(log, "utf8")).trim().split("\n").slice(-8).join("\n");

/** Runs one step in the copy; a failure says which, with the last lines it printed. */
async function step(what: string, command: string[], copy: Copy, signal: AbortSignal) {
  const limit = within(signal, STEP_MS, `${what} took over ${STEP_MS / 60_000} minutes.`);
  const code = await start(command, copy, limit.signal).ended.finally(limit.clear);
  limit.signal.throwIfAborted();
  if (code !== 0) throw new Error(`${what} failed: ${await lastLines(copy)}`);
}

/** The commit's files with their packages, no script of theirs run but Electron's own download. */
async function install(copy: Copy, tmp: string, signal: AbortSignal): Promise<void> {
  const said = await preinstall({ dir: copy.root, tmp }, copy.env, signal);
  const electron = join(copy.root, "node_modules/electron/install.js");
  if (!existsSync(electron)) throw new Error(`Its packages couldn't be installed: ${said}`);
  // The one install script pnpm-workspace.yaml allows. It checks what it downloads, and shares the
  // Mac's cache of it, so a second try doesn't download it again.
  const env = { ...copy.env, electron_config_cache: join(homedir(), "Library/Caches/electron") };
  await step("Getting Electron", [process.execPath, electron], { ...copy, env }, signal);
}

/** The pull request's commit, copied, installed and built in `dir`; `clean` removes all of it. */
export function appCopy({ gh, repo, pull, url, env, dir, signal, say }: CopyRequest) {
  const session = randomUUID();
  return {
    async make(): Promise<Copy> {
      say(`Copying commit ${pull.head} …`);
      const branch = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"], signal)).trim();
      const { clone: root } = await copyPr({
        ...{ url: url ?? `https://github.com/${repo}.git`, pr: pull.number, head: pull.head },
        // Its base branch may be gone once it's merged, and only its files matter here.
        ...{ baseRef: branch, defaultBranch: branch, dir, env, signal },
      });
      signal.throwIfAborted();
      const tmp = await makeTemp({ log: join(dir, "a.log"), session }, root, "");
      const copy = { root, env: copyEnv(env, tmp, root, session), log: join(dir, "app.log") };
      say("Installing its packages from the lockfile (a few minutes) …");
      await install(copy, tmp, signal);
      say("Building it …");
      await step("The build", ["pnpm", "run", "build"], copy, signal);
      return copy;
    },
    async clean(): Promise<void> {
      await remove(claudeTemp(session), CLAUDE_TEMP);
      await removeTemp(dir, dirname(dir));
    },
  };
}

/**
 * Opens the copy with sample data; resolves once its window is on its way up. `signal` ends it, open
 * or not, and so does taking over `openMs` to open.
 */
export async function openApp(
  copy: Copy,
  signal: AbortSignal,
  { port, practice = PRACTICE, openMs = OPEN_MS }: OpenOptions,
): Promise<Opened> {
  const debug = port === undefined ? [] : [`--remote-debugging-port=${port}`];
  const command = [process.execPath, practice, copy.root, TRY_LOOK, ...debug];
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
