// The one way the engine deletes a copy of a repo, or any folder an agent could write in. The path is
// first checked to be in the folder it must be in, after every link above it is followed; a link there is
// removed as a link. The deleting is done by the system's `rm`, not by Node: the packaged engine runs on
// Electron's Node, whose `fs` takes an `.asar` file for a folder, so deleting a copy that holds one (any
// Electron project with its packages) fails or never ends. Turning that off (`process.noAsar`) would hold
// for the whole engine, which reads its own files from an `.asar`. See docs/architecture.md, "Cleaning up".
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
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

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The real path of a folder; null when there is none. */
const realOf = (folder: string): Promise<string | null> =>
  realpath(folder).catch((error) => {
    if (isMissing(error)) return null;
    throw error;
  });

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
  const [root, parent] = [await realOf(folder), await realOf(dirname(path))];
  if (parent === null) return null;
  const real = join(parent, name);
  if (root !== null && (named ? parent === root && named.test(name) : isBelow(root, real))) {
    return real;
  }
  throw new Error(`${path} isn't in ${folder}, so it isn't deleted`);
}

/** What `rm` said last. */
const said = ({ stderr, message }: Error & { stderr?: string }) =>
  (stderr ?? "").trim().split("\n").at(-1) || message;

/** Deletes what is at `path`, if anything is, with all it holds. Throws why it couldn't. */
export async function remove(path: string, place: Place): Promise<void> {
  const real = await ownPath(path, place);
  if (real === null) return;
  for (let tries = 1; ; tries++) {
    try {
      await promisify(execFile)("/bin/rm", ["-rf", "--", real], { env: { LC_ALL: "C" } });
      return;
    } catch (error) {
      if (tries === TRIES) throw new Error(`couldn't delete ${path}: ${said(error as Error)}`);
      await sleep(RETRY_MS * tries);
    }
  }
}

/** Deletes a temp folder this program made with `mkdtemp`, in the system's or in `folder`. */
export const removeTemp = (path: string, folder = tmpdir()) =>
  remove(path, { in: folder, named: /^[\w-]+$/ });

/** The name `removeCopy` gives what it deletes; its first group is the name it had. */
export const GONE = /^\.gone-(.+)-[0-9a-f-]{36}$/;

/**
 * Deletes a copy that was checked and found to hold nothing to keep, or that the user gave up. In one step it
 * gets a name that says so (GONE), so an engine stopped half way leaves no half copy to ask about, and of
 * two engines one has it.
 */
export async function removeCopy(path: string, place: Place): Promise<void> {
  const real = await ownPath(path, place);
  if (real === null) return;
  const gone = join(dirname(real), `.gone-${basename(real)}-${randomUUID()}`);
  try {
    await rename(real, gone);
  } catch (error) {
    if (isMissing(error)) return;
    throw new Error(`couldn't delete ${path}: ${(error as Error).message}`);
  }
  await remove(gone, place);
}
