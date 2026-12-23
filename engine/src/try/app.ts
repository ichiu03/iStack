// A pull request's version of the app, run on this Mac with sample data: a private copy of exactly
// one commit in a temp folder, its packages from the lockfile, its build, then the app over the
// pretend GitHub, Claude and Alfred of its own `test-support/`. An agent wrote that code and
// nothing here is a sandbox, so what limits it is what it is given: an environment built from a
// short list of names (`copyEnv`), with a home folder of its own and no login.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, openSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { preinstall, preinstallEnv } from "../conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../conductor/claude-worker.ts";
import { makeTemp } from "../conductor/isolation.ts";
import type { Gh } from "../gh.ts";
import { copyPr } from "../review/clone.ts";
import { TRY_LOOK } from "./pictures.ts";
import type { TryPull } from "./pull.ts";

/** Opens the copy's app on sample data; from this checkout, so a pull request can't change it. */
export const PRACTICE = join(import.meta.dirname, "../../../test-support/practice.ts");
const STEP_MS = 10 * 60_000;

export interface CopyRequest {
  gh: Gh;
  repo: string;
  pull: TryPull;
  /** Where git fetches from; GitHub when not given. */
  url?: string;
  env: NodeJS.ProcessEnv;
  /** An empty folder everything goes in. */
  dir: string;
  signal: AbortSignal;
  say: (line: string) => void;
}

export interface Copy {
  /** The version's files, built. */
  root: string;
  /** What its code runs with. */
  env: NodeJS.ProcessEnv;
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

/** Runs one step in the copy; a failure says which, with the last lines it printed. */
async function step(what: string, command: string[], copy: Copy, signal: AbortSignal) {
  const [file = "", ...args] = command;
  const options = { cwd: copy.root, env: copy.env, signal, timeout: STEP_MS, maxBuffer: 2 ** 26 };
  await promisify(execFile)(file, args, options).catch(
    (error: Error & { stdout?: string; stderr?: string }) => {
      const said = `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim().split("\n").slice(-5);
      throw new Error(`${what} failed: ${said.join("\n") || error.message}`);
    },
  );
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
      const branch = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
      const { clone: root } = await copyPr({
        ...{ url: url ?? `https://github.com/${repo}.git`, pr: pull.number, head: pull.head },
        // Its base branch may be gone once it's merged, and only its files matter here.
        ...{ baseRef: branch, defaultBranch: branch, dir, env },
      });
      signal.throwIfAborted();
      const tmp = await makeTemp({ log: join(dir, "a.log"), session }, root, "");
      const copy = { root, env: copyEnv(env, tmp, root, session) };
      say("Installing its packages from the lockfile (a few minutes) …");
      await install(copy, tmp, signal);
      say("Building it …");
      await step("The build", ["pnpm", "run", "build"], copy, signal);
      return copy;
    },
    async clean(): Promise<void> {
      const gone = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
      await rm(claudeTemp(session), gone);
      await rm(dir, gone);
    },
  };
}

/** An app opened by `openApp`. */
export interface Opened {
  /** Settles once its window has closed and what it started has stopped. */
  closed: Promise<unknown>;
  stop: () => void;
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
 * Ends everything the practice started and waits until it has gone, so nothing still writes in the
 * folder about to be deleted: SIGTERM, then after 10 s SIGKILL.
 */
async function endGroup(child: ChildProcess): Promise<void> {
  signalGroup(child, "SIGTERM");
  for (let waited = 0; waited < 100 && signalGroup(child, 0); waited++) await setTimeout(100);
  signalGroup(child, "SIGKILL");
}

/** Opens the copy with sample data; resolves once its window is on its way up. */
export async function openApp(
  copy: Copy,
  log: string,
  port: string | undefined,
  practice = PRACTICE,
): Promise<Opened> {
  const out = openSync(log, "a");
  const debug = port === undefined ? [] : [`--remote-debugging-port=${port}`];
  const child = spawn(process.execPath, [practice, copy.root, TRY_LOOK, ...debug], {
    ...{ cwd: copy.root, env: copy.env, detached: true, stdio: ["ignore", out, out, "ipc"] },
  });
  closeSync(out);
  const closed = once(child, "exit").then(async ([code]) => {
    await endGroup(child);
    return code as number | null;
  });
  const early = closed.then((code) => {
    throw new Error(`The sample app stopped before it opened (${code}).`);
  });
  early.catch(() => {}); // after it opened, its end is no error
  await Promise.race([once(child, "message"), early]);
  return { closed, stop: () => void signalGroup(child, "SIGTERM") };
}
