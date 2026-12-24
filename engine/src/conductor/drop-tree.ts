// How the engine deletes a folder that code it doesn't trust has worked in: a run's clone and temp
// folders (isolation.ts) and a fresh agent's room (review/check-place.ts). A program of that code may
// still run there, and Node's own `rm` goes by path: a folder swapped for a link as it looks away has
// it delete what the link leads to, which may be the user's.
import { execFile } from "node:child_process";
import { lstat, rename } from "node:fs/promises";
import { promisify } from "node:util";

/** The name a folder is deleted under: beside it, where no sandbox lets anything in it write. */
export const goneName = (dir: string) => `${dir}.gone`;

/** The system's own tool, by its whole path. `rm -rf` may name every file it can't remove. */
const tool = (path: string, args: string[]) =>
  promisify(execFile)(path, args, { maxBuffer: 64 * 1024 * 1024 }).catch((error) => {
    const why = String(error.stderr ?? "").trim() || error.message;
    throw new Error(why.split("\n").at(-1));
  });

/** Lets its owner remove a folder and all in it, whatever ran there did to stop that. */
async function unlock(dir: string): Promise<void> {
  const open = () => tool("/bin/chmod", ["-R", "u+rwx", dir]).catch(() => {});
  // First too: a shut folder keeps what is in it from the next two.
  await open();
  if (process.platform === "darwin") {
    // Its files' own flags, and its access lists.
    await tool("/usr/bin/chflags", ["-R", "-P", "nouchg,nouappnd", dir]).catch(() => {});
    await tool("/bin/chmod", ["-R", "-P", "-N", dir]).catch(() => {});
  }
  await open();
}

/** Deletes what is at `path`; the system's `rm` follows no link, and takes a tree of any depth. */
const remove = (path: string) =>
  tool("/bin/rm", ["-rf", path]).catch(async () => {
    await unlock(path);
    await tool("/bin/rm", ["-rf", path]);
  });

/**
 * Moves `dir` to `to`; whether there was one. Of a link put in its place only the link moves, so what
 * arrives has to be looked at (`isFolder`) before anything goes through it.
 */
export async function moveAway(dir: string, to: string): Promise<boolean> {
  const move = () => rename(dir, to).then(() => true);
  const none = (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  };
  return move()
    .catch(none)
    .catch(async () => {
      // On macOS a flag on the folder itself keeps it where it is.
      if (process.platform === "darwin")
        await tool("/usr/bin/chflags", ["-h", "nouchg,nouappnd", dir]).catch(() => {});
      return move().catch(none);
    });
}

/** Whether a real folder is at `path`, not a link to one. */
export const isFolder = async (path: string) =>
  (await lstat(path).catch(() => null))?.isDirectory() === true;

/** Deletes only what an earlier go at deleting `dir` left. */
export const dropRest = (dir: string) => remove(goneName(dir));

/**
 * Deletes a folder: first out of reach of whatever still runs in it (goneName), then for good. Takes
 * along what was left of an earlier go. One that isn't there is nothing to do; throws why it can't.
 */
export async function dropTree(dir: string): Promise<void> {
  await dropRest(dir);
  if (await moveAway(dir, goneName(dir))) await remove(goneName(dir));
}
