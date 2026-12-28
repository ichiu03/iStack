// The one way the engine deletes a copy of a repo, or any folder an agent could write in. The path is
// first checked to be in the folder it must be in, after every link above it is followed; a link there is
// removed as a link. A folder is then given another name (GONE), where no program that may write in it by
// its path can, and a child process deletes it (delete-child.ts) without ever following a link or going
// into another disk. What was looked at first can be looked at once more in between. See docs/architecture.md, "Cleaning up".
import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath, rename } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

/** Where something that may be deleted has to be. */
export interface Place {
  /** A folder of iStack's: anything below it. */
  in: string;
  /** Only what is right in that folder with such a name: for a folder iStack shares, such as `/tmp`. */
  named?: RegExp;
}

/** How often it is tried: what was just killed may still be writing there. */
const TRIES = 5;
const RETRY_MS = 100;

/** This engine's own build of the child, beside this file. */
const CHILD = join(import.meta.dirname, `delete-child${extname(import.meta.filename)}`);
/** How it ends when a disk is mounted in the folder (delete-child.ts). */
const MOUNTED = 3;

/**
 * What a folder is called once its delete has begun, so an engine stopped half way leaves no half copy
 * that looks whole, and of two engines one has it; the first group is the name it had. Without an id it is
 * one that an engine of before this began.
 */
export const GONE = /^(.+)\.gone(?:-[0-9a-f-]{36})?$/;
/** The name something had before its delete began. */
export const nameOf = (name: string) => GONE.exec(name)?.[1] ?? name;

/**
 * What a copy is called that was at a new run's path, or while it is looked at once more; the first group
 * is its name before. Nothing deletes one unasked, so an engine that is stopped meanwhile loses nothing.
 */
export const ASIDE = /^(.+)\.kept-[0-9a-f-]{36}$/;
/** Such a name for what is at `path`: another one, and never two, for what has one already. */
export const asideOf = (path: string) => `${ASIDE.exec(path)?.[1] ?? path}.kept-${randomUUID()}`;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
/** Null for what isn't there; any other failure is no answer, and is thrown. */
export const orNull = (error: unknown) => {
  if (isMissing(error)) return null;
  throw error;
};

/** Whether `path` is below `folder`, both real. */
function isBelow(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/**
 * The real path of what is at `path`, itself not followed if it is a link; null when the folder it would
 * be in is gone. Throws when that isn't in `place`.
 */
async function ownPath(path: string, { in: folder, named }: Place): Promise<string | null> {
  const name = basename(path);
  if (!isAbsolute(path) || name === ".." || name === ".") throw new Error(`odd path ${path}`);
  const root = await realpath(folder).catch(orNull);
  const parent = await realpath(dirname(path)).catch(orNull);
  if (parent === null) return null;
  const real = join(parent, name);
  const ours = named ? parent === root && named.test(nameOf(name)) : root && isBelow(root, real);
  if (root !== null && ours) return real;
  throw new Error(`${path} isn't in ${folder}, so it isn't deleted`);
}

type Child = ChildProcessWithoutNullStreams;
/** How long a child waits for the next folder: starting one takes far longer than most deletes, and a run has several. */
const WAIT_MS = 3000;
/** The children that wait for one, each with what ends it. They keep no engine running, and end with it. */
const waiting = new Map<Child, NodeJS.Timeout>();

/** Whether this program goes on for as long as the child does. */
function hold(child: Child, how: "ref" | "unref"): void {
  const pipes = [child.stdin, child.stdout, child.stderr] as unknown as Socket[];
  for (const one of [child, ...pipes]) one[how]();
}

/** A new one; with no `pid` when it couldn't be started, which its "error" says. */
function started(): Child {
  const child = spawn(process.execPath, [CHILD], {
    // Under Electron this makes the child a node, as it did this one.
    env: { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE },
  });
  const unheard = () => {}; // when it has ended, its end says why
  child.on("error", unheard);
  if (child.pid) child.stdin.on("error", unheard);
  return child.once("close", () => stopWaiting(child));
}

function stopWaiting(child: Child): void {
  clearTimeout(waiting.get(child));
  waiting.delete(child);
}

/** Leaves it to wait for another folder, for a while. */
function rest(child: Child): void {
  hold(child, "unref");
  const end = () => {
    stopWaiting(child);
    child.stdin.end();
  };
  waiting.set(child, setTimeout(end, WAIT_MS).unref());
}

/** Has a child delete what is at `real`. Throws what it said when it couldn't, and then it has ended. */
function emptied(real: string): Promise<void> {
  // Only one that runs on what this program would start now.
  const idle = [...waiting.keys()].find((one) => one.spawnfile === process.execPath);
  const child = idle ?? started();
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    if (!child.pid) return;
    stopWaiting(child);
    hold(child, "ref");
    let stderr = "";
    const listen = (chunk: Buffer) => {
      stderr = `${stderr}${chunk}`.slice(0, 64 * 1024);
    };
    const ended = (code: number | null, signal: string | null) =>
      reject(Object.assign(new Error(`it ended (${signal ?? code})`), { code, stderr }));
    child.once("close", ended).stderr.on("data", listen);
    child.stdout.once("data", () => {
      child.off("error", reject).off("close", ended).stderr.off("data", listen);
      rest(child);
      resolve();
    });
    child.stdin.write(`${JSON.stringify([dirname(real), basename(real)])}\n`);
  });
}

/** What the child said, else why it couldn't run. */
const said = ({ stderr, message }: ChildError) => (stderr ?? "").trim().split("\n")[0] || message;

/** "operation not permitted", of what node says of a call that failed. */
const reason = ({ message }: Error) => /^\w+: ([^,]+),/.exec(message)?.[1] ?? message;

const failed = (path: string, why: string) => new Error(`couldn't delete ${path}: ${why}`);

/** What on a Mac takes off a folder the flags and the access list that keep it from another name. */
const FREES = [
  ["/usr/bin/chflags", "-h", "nouchg,nouappnd"],
  // With `-h` it leaves a folder's list as it is. So never on a link: no agent can put one here (isolation.ts).
  ["/bin/chmod", "-N"],
] as const;

/** Gives a folder another name; on a Mac, a flag or an access list on the folder itself can keep it from that. */
const renamed = (from: string, to: string) =>
  rename(from, to).catch(async (error) => {
    if (process.platform !== "darwin" || !["EPERM", "EACCES"].includes(error.code)) throw error;
    if (!(await isFolder(from))) throw error;
    for (const [tool, ...args] of FREES)
      await promisify(execFile)(tool, [...args, from]).catch(() => {});
    await rename(from, to);
  });

/**
 * Moves what is at `from` to `to`; whether there was anything. Of a link put in its place only the link
 * moves, so what arrives has to be looked at (`isFolder`) before anything goes through it.
 */
export const moveAway = (from: string, to: string): Promise<boolean> =>
  renamed(from, to).then(
    () => true,
    (error) => orNull(error) !== null,
  );

/** Whether a real folder is at `path`, not a link to one; throws when that can't be told. */
export const isFolder = async (path: string) =>
  (await lstat(path).catch(orNull))?.isDirectory() === true;

/** Gives what is at `from` the name `to`, which it answers; null when it is gone. */
const moved = (from: string, to: string, path: string): Promise<string | null> =>
  moveAway(from, to).then(
    (was) => (was ? to : null),
    (error: Error) => {
      throw failed(path, reason(error));
    },
  );

/** Says whether a folder that is about to be deleted, at its path of that moment, is still what it was. */
export type Still = (at: string) => Promise<boolean>;

/**
 * Whether the folder at `real` is still what it was found to be, asked under a name nothing saves to by its
 * path; answers that name, or null when it isn't, and then it has its own again. Should something be there
 * by now, it keeps the other one (ASIDE).
 */
async function unchanged(real: string, still: Still, path: string): Promise<string | null> {
  const aside = await moved(real, asideOf(real), path);
  if (!aside) return real; // another engine has it
  let same = false;
  try {
    same = await still(aside);
  } finally {
    if (!same) await rename(aside, real).catch(() => {});
  }
  return same ? aside : null;
}

type ChildError = Error & { code?: unknown; stderr?: string };

/** Runs the child until all is gone, at most TRIES times. */
async function empty(gone: string): Promise<ChildError | null> {
  for (let tries = 1; ; tries++) {
    const error = await emptied(gone).then(
      () => null,
      (why: ChildError) => why,
    );
    if (!error || error.code === MOUNTED || tries === TRIES) return error;
    await sleep(RETRY_MS * tries);
  }
}

/** Deletes what is at `path`, if anything is, with all it holds. Throws why it couldn't. */
export async function remove(path: string, place: Place): Promise<void> {
  await removeIf(path, place);
}

/** The same, but a folder goes only if it is `still` what it was found to be: else it stays, and this is false. */
export async function removeIf(path: string, place: Place, still?: Still): Promise<boolean> {
  const real = await ownPath(path, place);
  const there = real && (await lstat(real).catch(orNull));
  if (!real || !there) return true;
  // A file or a link goes in one step, and half a folder is of no use to anyone.
  if (!there.isDirectory() || GONE.test(basename(real))) {
    await finish(real, null, path);
    return true;
  }
  const from = still ? await unchanged(real, still, path) : real;
  if (!from) return false;
  const gone = await moved(from, `${real}.gone-${randomUUID()}`, path);
  if (gone) await finish(gone, real, path);
  return true;
}

/** Deletes what is at `gone`. When a disk mounted in it kept all of it there, it gets the name `real` back. */
async function finish(gone: string, real: string | null, path: string): Promise<void> {
  const error = await empty(gone);
  if (!error) return;
  if (real && error.code === MOUNTED) await rename(gone, real).catch(() => {});
  throw failed(path, said(error));
}

/** What is at `path`, and what is left there of it by deletes that an engine began and never ended. */
export async function withHalves(path: string): Promise<string[]> {
  const beside = await readdir(dirname(path)).catch(() => []);
  const halves = beside.filter((name) => GONE.exec(name)?.[1] === basename(path));
  return [path, ...halves.map((name) => join(dirname(path), name))];
}

/** Deletes all of those. */
export async function removeAll(path: string, place: Place): Promise<void> {
  for (const one of await withHalves(path)) await remove(one, place);
}

/** Deletes a temp folder this program made with `mkdtemp`, in the system's or in `folder`. */
export const removeTemp = (path: string, folder = tmpdir()) =>
  remove(path, { in: folder, named: /^[\w-]+$/ });
