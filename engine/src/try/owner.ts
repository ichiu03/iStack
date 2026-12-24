// Whose a try-it copy is: which command runs it, for the engine to delete the copy of one that died, such
// as when the Mac was turned off (cleanup.ts). Where there is no lock (lock.ts) the pull request's code can
// write there too, so nothing in it decides what is deleted: the copy's name does, which also names its
// Claude Code temp folder.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { claudeTemp } from "../conductor/claude-worker.ts";
import { GONE, nameOf, type Place, remove } from "../conductor/delete.ts";
import { CLAUDE_TEMP, readOutboxFile } from "../conductor/isolation.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { isThere } from "../conductor/traces.ts";
import { endLeft } from "./left.ts";

/** Where the copies are, and what they are called. */
const TRIES = (temp: string): Place => ({
  in: temp,
  named: /^try-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
});
const OWNER = "owner.json";
/** One that doesn't say whose it is may be being made, for this long. */
const UNSAID_MS = 60 * 60_000;

/** Makes the folder a copy goes in, which says that this command runs it. */
export async function newTry(): Promise<{ dir: string; session: string }> {
  const session = randomUUID();
  const dir = join(tmpdir(), `try-${session}`);
  await mkdir(dir, { mode: 0o700 });
  const owner = { pid: process.pid, started: (await processStart(process.pid)) ?? "" };
  await writeFile(join(dir, OWNER), JSON.stringify(owner), { mode: 0o600 });
  return { dir, session };
}

/** Whether the command that made the copy still runs. */
async function isUsed(dir: string, now: Date): Promise<boolean> {
  const said = await readOutboxFile(join(dir, OWNER), 1024).catch(() => null);
  try {
    const { pid, started } = JSON.parse(said ?? "") as { pid: unknown; started: unknown };
    if (Number.isSafeInteger(pid) && Number(pid) > 1 && typeof started === "string") {
      return await ownerRuns({ owner_pid: Number(pid), owner_started: started });
    }
  } catch {
    // It doesn't say.
  }
  const { mtimeMs } = await stat(dir);
  return now.getTime() - mtimeMs < UNSAID_MS;
}

/** The try-it copies in `temp` whose command has gone. */
export async function deadTries(now: Date, temp = tmpdir()): Promise<string[]> {
  const { named } = TRIES(temp);
  const all = (await readdir(temp)).filter((name) => named?.test(nameOf(name)));
  const used = await Promise.all(
    // One whose delete was begun is no longer used.
    all.map((name) => !GONE.test(name) && isUsed(join(temp, name), now).catch(() => true)),
  );
  return all.filter((_, i) => !used[i]).map((name) => join(temp, name));
}

/** The file in a copy that what its code started is told by (left.ts); there before any of it runs. */
export const markOf = (dir: string) => join(dir, "mark");

/**
 * Ends what a try-it copy left running, then deletes it with its Claude Code temp folder. Answers null, or
 * in plain words what is still there: with one of its programs running nothing is deleted, since that
 * could put a link to the user's files in the way.
 */
export async function removeTry(dir: string, temp = tmpdir()): Promise<string | null> {
  const left = (await isThere(markOf(dir))) ? await endLeft(markOf(dir)) : null;
  if (left) return `${left} Its copy is still in ${dir}.`;
  await remove(dir, TRIES(temp)); // which refuses a name that isn't a try's, before it is used
  await remove(claudeTemp(nameOf(basename(dir)).slice("try-".length)), CLAUDE_TEMP);
  return null;
}
