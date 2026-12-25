// Installs the packages of a tree nobody vouches for: a branch an agent changed what is installed on
// (docs/architecture.md, "New packages"). All of it happens behind the lock of registry-lock.ts: pnpm, the settings
// and patches it reads in the tree, and whatever those have it run. That may change the copy of the tree it is
// given and a temp folder of its own, and nothing else, and reaches the package registry alone.
//
// Nothing of it is trusted once it is over, so of all it leaves only the folders of packages are taken, each put
// in the untouched tree at the place it was made for. The tree waits elsewhere meanwhile, out of its reach.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, cp, lstat, mkdir, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { RUN_TEMP_DIRS, runEnv } from "../conductor/claude-worker.ts";
import { isFolder, moveAway, remove } from "../conductor/delete.ts";
import { ELECTRON, electronVars } from "../conductor/electron.ts";
import { readUntrusted } from "../conductor/isolation.ts";
import {
  INSTALL,
  type Limits,
  lockfileRefusal,
  preinstallEnv,
  runIn,
} from "../conductor/preinstall.ts";
import { endLeft } from "./left.ts";
import { behindRegistryLock } from "./registry-lock.ts";

export const PACKAGES = "node_modules";
/** Where all of it is, in the temp folder of the run or the check. */
const APART = "packages";
/** How much of the disk an install may fill, with its own store: a big repo's takes a few of these. */
export const MOST = 12e9;
/** How big a lockfile may be. */
export const MOST_LOCKFILE = 32 * 1024 * 1024;

/**
 * What is at the tree's place can't be trusted: something of an install still runs, or the copy it had there
 * couldn't be taken away. Nothing may be run or read there.
 */
export class NotTheTree extends Error {}

export interface ApartPlaces {
  /** The tree, whose packages go in it. */
  dir: string;
  /** The temp folder of what uses them (makeTemp), whose pnpm installs them. */
  tmp: string;
}

/** The folders in one of a tree, by their paths there. Throws when one is a folder of packages. */
async function foldersIn(dir: string, folder: string): Promise<string[]> {
  const all = await readdir(join(dir, folder), { withFileTypes: true });
  const own = all.find(({ name }) => name.toLowerCase() === PACKAGES);
  if (own) throw new Error(`it has a folder of packages of its own, ${join(folder, own.name)}`);
  const folders = all.filter((one) => one.isDirectory()).map(({ name }) => join(folder, name));
  return folders.filter((path) => path !== ".git");
}

/**
 * Every folder of a tree that packages can be put in, itself first. Throws when it came with some. Folder by folder,
 * since a recursive `readdir` goes where a link leads, out of the tree too.
 */
export async function foldersOf(dir: string): Promise<string[]> {
  const found = [""];
  for (const folder of found) found.push(...(await foldersIn(dir, folder)));
  return found;
}

/**
 * Moves what the install made, whatever it set on that to have it stay. `moveAway` sees to a folder's flags and
 * access list on a Mac; left are its owner's rights, without which it can't come into another folder, and
 * the flags of a file or a link in its place. Only once nothing of it runs, which could put a link there.
 */
async function moveOut(from: string, to: string): Promise<void> {
  await moveAway(from, to).catch(async (error) => {
    if (await isFolder(from)) await chmod(from, 0o700);
    else if (process.platform === "darwin")
      await promisify(execFile)("/usr/bin/chflags", ["-h", "nouchg,nouappnd", from]);
    else throw error;
    await rename(from, to);
  });
}

/** Puts each folder of packages made in `from` in the same place in `dir`, and nothing else of it. Answers in which. */
export async function take(folders: string[], from: string, dir: string): Promise<string[]> {
  if (!(await lstat(from)).isDirectory()) throw new Error("its folder was replaced");
  const root = await realpath(from);
  const taken = [];
  for (const path of folders) {
    const there = await realpath(join(from, path)).catch(() => null);
    // A folder swapped for a link would have us take one of the user's.
    if (there !== join(root, path)) continue;
    const made = await lstat(join(there, PACKAGES)).catch(() => null);
    if (!made?.isDirectory()) continue;
    await mkdir(join(dir, path), { recursive: true, mode: 0o700 });
    await moveOut(join(there, PACKAGES), join(dir, path, PACKAGES));
    taken.push(path);
  }
  return taken;
}

/**
 * The temp folder of the install itself, with what runEnv names in it, and the lock's mark. Answers what Electron's
 * script is told, null when Electron isn't used: a copy of the user's downloads, made before anything could have
 * put a link where it goes.
 */
export async function makeOwn(own: string, mark: string, electron: boolean) {
  for (const name of ["", ...RUN_TEMP_DIRS])
    await mkdir(join(own, name), { recursive: true, mode: 0o700 });
  for (const name of ["npmrc", "gitconfig"]) await writeFile(join(own, name), "", { mode: 0o600 });
  await writeFile(mark, "");
  return electron ? electronVars(own) : null;
}

/** What pnpm is had to do in a tree nobody vouches for. */
export interface Doing {
  /** All of the command, given where pnpm is, and the folder of the tree it is run in. */
  command: (pnpm: string) => string[];
  cwd: string;
  /** The tree, and beside it: a folder for all pnpm keeps (makeOwn), and the lock's mark (`mark` in lock.ts). */
  dir: string;
  own: string;
  mark: string;
  /** The temp folder of what uses the packages (makeTemp), whose pnpm it is. */
  tmp: string;
  /** Has Electron got too, with these (makeOwn). */
  electron: Awaited<ReturnType<typeof makeOwn>>;
}

/** Whether a lockfile has Electron. */
export const usesElectron = (lockfile: string) => /^ {2}'?electron@/m.test(lockfile);

/** pnpm, then all it runs, behind the lock. Answers what to say of Electron: "" when it is there or isn't used. */
export async function pnpmApart(
  { command, cwd, dir, own, mark, tmp, electron }: Doing,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  limits: Limits,
): Promise<string> {
  const vars = {
    ...preinstallEnv(runEnv(env, own, dir, randomUUID()), own),
    ...{ PATH: env.PATH, ISTACK_KEEP_PNPM: "1" },
  };
  const pnpm = join(tmp, "bin", "pnpm");
  const [bin, npm] = [join(tmp, "bin"), join(tmp, "npm")];
  const lock = { env: { ...process.env, PATH: env.PATH }, mark };
  // First pnpm itself, for whatever uses the packages too: with nothing of the tree there, so it is what npm got.
  await behindRegistryLock({ ...lock, own: [own, npm], read: [bin] }, ({ wrap, env: way }) =>
    runIn(own, wrap([pnpm, "--version"]), { ...vars, ...way }, signal, limits),
  );
  return behindRegistryLock(
    { ...lock, own: [dir, own], read: [bin, npm] },
    async ({ wrap, env: way }) => {
      const all = { ...vars, ...way };
      await runIn(cwd, wrap(command(pnpm)), all, signal, limits);
      if (!electron) return "";
      const get = wrap(["node", join(dir, ELECTRON)]);
      return runIn(dir, get, { ...all, ...electron }, signal, limits).then(
        () => "",
        () =>
          " Electron isn't there, so the app can't be opened: it isn't among this machine's downloads, and only the package registry can be reached.",
      );
    },
  );
}

/**
 * Installs the packages that the lockfile of `dir` pins, by the rules of the engine's own install (preinstall)
 * and behind the lock. Answers what to say of Electron: "" when it is there or isn't used. Throws why there are
 * no packages, with the tree as it was; and NotTheTree when that can't be had.
 */
export async function installApart(
  places: ApartPlaces,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  { ms, most = MOST }: Limits = {},
): Promise<string> {
  const { dir, tmp } = places;
  const folders = await foldersOf(dir);
  const lockfile = String((await readUntrusted(join(dir, "pnpm-lock.yaml"), MOST_LOCKFILE)) ?? "");
  const refused = lockfileRefusal(lockfile);
  if (refused) throw new Error(refused);
  const apart = join(tmp, APART);
  const [given, made] = [join(apart, "given"), join(apart, "made")];
  const [own, mark] = [join(apart, "own"), join(apart, "mark")];
  await mkdir(apart, { mode: 0o700 });
  let said: string;
  try {
    const electron = await makeOwn(own, mark, usesElectron(lockfile));
    const command = (pnpm: string) => [pnpm, ...INSTALL];
    await rename(dir, given);
    const mode = constants.COPYFILE_FICLONE;
    const filter = (path: string) => path !== join(given, ".git");
    const [done] = await Promise.allSettled([
      cp(given, dir, { recursive: true, verbatimSymlinks: true, mode, filter }).then(() =>
        pnpmApart({ command, cwd: dir, dir, own, mark, tmp, electron }, env, signal, { ms, most }),
      ),
    ]);
    // On Linux all of it is gone with its sandbox (SETTLE in registry-lock.ts).
    const left = process.platform === "darwin" ? await endLeft(mark) : null;
    if (left) throw new NotTheTree(left);
    // Whatever it did to its copy to have that stay (`moveOut`): the engine goes on with what is there.
    await moveOut(dir, made)
      .then(() => rename(given, dir))
      .catch((error: Error) => {
        throw new NotTheTree(`its copy of the code couldn't be taken away: ${error.message}`);
      });
    if (done.status === "rejected") throw done.reason;
    await take(folders, made, dir);
    said = done.value;
  } catch (error) {
    // Whether the tree can be used is in this one, so one of the clean-up never takes its place.
    await remove(apart, { in: tmp }).catch(() => {});
    throw error;
  }
  await remove(apart, { in: tmp });
  return said;
}
