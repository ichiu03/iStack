// The engine's install of a repo's packages, before anything that can't install them itself needs them: a
// worker's sandbox denies pnpm's file locks. From the lockfile alone, running nothing of the project's or a
// package's. What installs those of a branch nobody vouches for is try/packages.ts.
import { spawn } from "node:child_process";
import { lstat, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { type LockPlaces, locked } from "../try/lock.ts";
import { ELECTRON, electronVars } from "./electron.ts";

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
export const INSTALLED = "the engine installed the packages";

/** From the lockfile alone, running nothing of the project's or a package's. */
export const INSTALL = ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"];

/** How long an install may take. */
export const INSTALL_MS = 600_000;

/** What ends a command by itself: its time, and how much of the disk it may fill, in bytes. */
export interface Limits {
  ms?: number;
  most?: number;
}

/** What the disk of `dir` has left, in bytes. */
const free = async (dir: string) => {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
};

/** Calls `full` once the disk of `dir` has `most` bytes less than now, or next to nothing left; answers what ends that. */
function watchDisk(dir: string, most: number, full: () => void): () => void {
  let before: number | undefined;
  const look = async () => {
    const left = await free(dir).catch(() => before ?? 0);
    before ??= left;
    if (before - left > most || left < Math.min(most, 1e9)) full();
  };
  const timer = setInterval(look, 500);
  void look();
  return () => clearInterval(timer);
}

/** How long what a command said last is waited for once it has ended. */
const HEARD_MS = 2000;

/**
 * Runs `command` in `dir` with `env` until it ends; `signal`, or a limit, kills it and all of its process group,
 * and what of that is left as it ends goes too. What left the group is for whoever runs such a thing to end.
 * It throws the first line that names an error, with the last of all it said on stderr as that one's cause.
 */
export function runIn(
  dir: string,
  command: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  { ms = INSTALL_MS, most }: Limits = {},
): Promise<void> {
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
    let past: string | undefined;
    // The whole group: the pinned pnpm runs under npm exec, which runs under sh.
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // It has just ended by itself.
      }
    };
    // What it left behind may hold its output open for as long as it likes, so nobody waits for that.
    let heard: NodeJS.Timeout | undefined;
    child.once("exit", () => {
      kill();
      heard = setTimeout(() => child.stderr?.destroy(), HEARD_MS);
    });
    const stop = (why: string) => () => {
      past ??= why;
      kill();
    };
    const timer = setTimeout(stop(`it took over ${+(ms / 60_000).toFixed(2)} min`), ms);
    const calm =
      most === undefined
        ? undefined
        : watchDisk(
            dir,
            most,
            stop(`it filled over ${+(most / 1e9).toFixed(2)} GB of the disk, or all of it`),
          );
    signal?.addEventListener("abort", kill, { once: true });
    if (signal?.aborted) kill();
    const over = () => {
      clearTimeout(timer);
      clearTimeout(heard);
      calm?.();
      signal?.removeEventListener("abort", kill);
    };
    child.once("error", (error) => {
      over();
      reject(error);
    });
    child.once("close", (code, sig) => {
      over();
      if (code === 0) resolve();
      else {
        const said = stderr.split("\n").find((line) => /ERR_|rror/.test(line));
        const why = (past ?? said ?? `exit ${code ?? sig}`).trim();
        reject(new Error(why, { cause: past ? undefined : stderr }));
      }
    });
  });
}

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
    return ` It couldn't get Electron, so the app can't be opened in this run: ${(error as Error).message}.`;
  }
}
