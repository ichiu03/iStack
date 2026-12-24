// The one way the engine deletes a copy of a repo, or any folder an agent could write in. The path is
// first checked to be in the folder it must be in, after every link above it is followed; a link there is
// removed as a link. A folder is then given another name (GONE), where no program that may write in it by
// its path can, and a child process deletes it (delete-child.ts) without ever following a link or going
// into another disk. See docs/architecture.md, "Cleaning up".
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, realpath, rename } from "node:fs/promises";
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
 * that looks whole, and of two engines one has it; the first group is the name it had.
 */
export const GONE = /^(.+)\.gone-[0-9a-f-]{36}$/;
/** The name something had before its delete began. */
export const nameOf = (name: string) => GONE.exec(name)?.[1] ?? name;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const orNull = (error: unknown) => {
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

/** Runs the child on what is at `real`. */
const emptied = (real: string) =>
  promisify(execFile)(process.execPath, [CHILD, dirname(real), basename(real)], {
    // Under Electron this makes the child a node, as it did this one.
    env: { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE },
    maxBuffer: 16 * 1024 * 1024,
  });

/** What the child said, else why it couldn't run. */
const said = ({ stderr, message }: ChildError) => (stderr ?? "").trim().split("\n")[0] || message;

/** "operation not permitted", of what node says of a call that failed. */
const reason = ({ message }: Error) => /^\w+: ([^,]+),/.exec(message)?.[1] ?? message;

const failed = (path: string, why: string) => new Error(`couldn't delete ${path}: ${why}`);

/**
 * Gives a folder the name that says its delete has begun; answers its path then. Null when it is gone. A
 * file or a link keeps its name: it goes in one step.
 */
async function begin(real: string, path: string): Promise<string | null> {
  const there = await lstat(real).catch(orNull);
  if (!there) return null;
  if (!there.isDirectory() || GONE.test(basename(real))) return real;
  const gone = `${real}.gone-${randomUUID()}`;
  return rename(real, gone).then(
    () => gone,
    (error) => {
      if (isMissing(error)) return null;
      throw failed(path, reason(error as Error));
    },
  );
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
  const real = await ownPath(path, place);
  const gone = real && (await begin(real, path));
  if (!real || !gone) return;
  const error = await empty(gone);
  if (!error) return;
  if (error.code === MOUNTED) await rename(gone, real).catch(() => {}); // nothing went: it is whole
  throw failed(path, said(error));
}

/** Deletes a temp folder this program made with `mkdtemp`, in the system's or in `folder`. */
export const removeTemp = (path: string, folder = tmpdir()) =>
  remove(path, { in: folder, named: /^[\w-]+$/ });
