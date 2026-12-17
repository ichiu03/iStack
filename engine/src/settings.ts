// The user's settings file, shared with Alfred's voice-mode.sh: `key=value` lines outside the repo.
// Keys: `voice=on|off`, `effort=low|medium|high`, `agent.<name>=on|off`. Unknown lines are kept.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_EFFORT, EFFORTS, type Effort, type Voice, type VoiceSetting } from "./api.ts";
import { readLines } from "./lines.ts";

/** The value of the last `key=` line, or undefined when there is none. */
async function readSetting(file: string, key: string): Promise<string | undefined> {
  return (await readLines(file))
    .filter((line) => line.startsWith(`${key}=`))
    .at(-1)
    ?.slice(key.length + 1);
}

// Other processes (Alfred's voice-mode.sh) write the file too. Every writer holds the lock, a
// `<file>.lock` folder (mkdir is atomic in bash and Node alike), while it reads, changes and swaps
// the file in. voice-mode.sh uses the same lock and the same timings: keep them in step.
// Breaking a stale lock is best-effort: two writers breaking the same one at once could both go on.
export const lockTimings = {
  staleMs: 5_000, // a write takes milliseconds; an older lock is a crashed writer's
  waitMs: 10_000, // then give up rather than write unlocked
  retryMs: 10,
};

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

async function isStale(lock: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(lock)).mtimeMs > lockTimings.staleMs;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false; // just released: try again
    throw error;
  }
}

/** True when this call made the lock folder, false when another writer holds it. */
async function tryLock(lock: string): Promise<boolean> {
  try {
    await mkdir(lock);
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

async function takeLock(lock: string): Promise<void> {
  const deadline = Date.now() + lockTimings.waitMs;
  while (!(await tryLock(lock))) {
    if (Date.now() > deadline) throw new Error(`${lock} is held by another writer`);
    // A stale lock that can't be removed (not empty, say) still ends at the deadline.
    const broken =
      (await isStale(lock)) &&
      (await rmdir(lock).then(
        () => true,
        () => false,
      ));
    if (!broken) await sleep(lockTimings.retryMs);
  }
}

async function withLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  await takeLock(lock);
  try {
    return await work();
  } finally {
    await rmdir(lock).catch(() => {});
  }
}

// Writes also queue up within the engine, so its own writes never wait on each other's lock.
let writes: Promise<unknown> = Promise.resolve();

/** Replaces the key's line, keeps the others, and swaps the file in atomically, under the lock. */
function writeSetting(file: string, key: string, value: string): Promise<void> {
  const write = writes.then(async () => {
    await mkdir(dirname(file), { recursive: true });
    await withLock(file, async () => {
      const lines = (await readLines(file)).filter((line) => !line.startsWith(`${key}=`));
      lines.push(`${key}=${value}`);
      // A temp name per write, so writes from other processes never rename this file away.
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, `${lines.join("\n")}\n`);
        await rename(tmp, file);
      } catch (error) {
        await rm(tmp, { force: true });
        throw error;
      }
    });
  });
  writes = write.catch(() => {});
  return write;
}

export async function readVoice(file: string): Promise<VoiceSetting> {
  const value = await readSetting(file, "voice");
  return value === "on" || value === "off" ? value : "unset";
}

export const writeVoice = (file: string, voice: Voice) => writeSetting(file, "voice", voice);

export async function readEffort(file: string): Promise<Effort> {
  const value = await readSetting(file, "effort");
  return EFFORTS.find((effort) => effort === value) ?? DEFAULT_EFFORT;
}

export const writeEffort = (file: string, effort: Effort) => writeSetting(file, "effort", effort);

/** The user's saved agent switches by registry name. As for voice, the last line per agent wins. */
export async function readAgentChoices(file: string): Promise<Record<string, boolean>> {
  const choices = new Map<string, string>();
  for (const line of await readLines(file)) {
    const match = /^agent\.([\w.-]+)=(.*)$/.exec(line);
    if (match?.[1]) choices.set(match[1], match[2] ?? "");
  }
  const saved = [...choices].filter(([, value]) => value === "on" || value === "off");
  return Object.fromEntries(saved.map(([name, value]) => [name, value === "on"]));
}

export const writeAgent = (file: string, name: string, enabled: boolean) =>
  writeSetting(file, `agent.${name}`, enabled ? "on" : "off");
