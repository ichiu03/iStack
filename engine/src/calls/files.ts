// Reads files a call may be writing at this moment, in a folder anything may be in: never through a
// link, never more than a set length, and never waiting on what isn't a plain file.
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

/** The most one file of a call may hold, in bytes. */
export const MOST_BYTES = 256 * 1024;

export type FileRead =
  | { text: string; at: number }
  /** Why it was passed over: words that go after its name. */
  | { why: string };

export const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** What stands at `path`, not following a link; null when nothing does. */
export async function kindOf(path: string): Promise<"file" | "folder" | "link" | "other" | null> {
  try {
    const found = await lstat(path);
    if (found.isSymbolicLink()) return "link";
    if (found.isDirectory()) return "folder";
    return found.isFile() ? "file" : "other";
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

/** The file at `path` with when it was last saved (ms); null when there is none. */
export async function readPlain(path: string): Promise<FileRead | null> {
  const kind = await kindOf(path);
  if (kind === null) return null;
  if (kind === "link") return { why: "is a link to somewhere else" };
  if (kind !== "file") return { why: "isn't a file" };
  // It may have been swapped since: a link then fails to open, and a pipe doesn't hold the engine up.
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (!file) return null;
  try {
    const { size, mtimeMs } = await file.stat();
    if (size > MOST_BYTES) return { why: "is too big" };
    const { buffer, bytesRead } = await file.read(Buffer.alloc(MOST_BYTES), 0, MOST_BYTES, 0);
    return { text: buffer.toString("utf8", 0, bytesRead), at: mtimeMs };
  } finally {
    await file.close();
  }
}
