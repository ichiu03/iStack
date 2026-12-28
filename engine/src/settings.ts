// The user's settings file, shared with Alfred's voice-mode.sh: `key=value` lines outside the repo.
// Keys: `voice=on|off`, `look=arcade|kitchen|midnight`, `auto_merge=on|off`, `daily_limit=on|off`, `limit_today=<a date> <dollars>`,
// `outside_reviewer=<a login on GitHub>`, `planted=on|off`, `planted_every=<1 to 999>`, `cloud=on|off`, `cloud_key=<a public key>` (`pnpm cloud-key`),
// `names=Bob,Ricky,…`, `agent.<name>=on|off`, `role.<role>.model=<a model id>`, `role.<role>.effort=low|medium|high`,
// `repo.<owner>/<name>=on|off` (another repo to work on: read in repos.ts, written by hand). Unknown lines are kept, like the `effort=`
// an older version saved.
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type CloudSetting,
  DEFAULT_LOOK,
  EFFORTS,
  LOOKS,
  type Look,
  MOST_NAMES,
  type NamesSetting,
  type PlantedSetting,
  type Role,
  type RoleTerms,
  STARTING_NAMES,
  type Voice,
  type VoiceSetting,
} from "./api.ts";
import { CLOUD_LIMIT } from "./conductor/cloud-limits.ts";
import { readPublicKey } from "./conductor/cloud-seal.ts";
import { readLines } from "./lines.ts";
import { cleanNames, faultOf } from "./names.ts";
import { plain } from "./review/plain.ts";

/** The value of the last `key=` line, or undefined when there is none. */
async function readSetting(file: string, key: string): Promise<string | undefined> {
  return (await readLines(file))
    .filter((line) => line.startsWith(`${key}=`))
    .at(-1)
    ?.slice(key.length + 1);
}

// Other processes (Alfred's voice-mode.sh) write the file too. Every writer holds the lock, a
// `<file>.lock` file it creates exclusively (O_EXCL: `wx` here, noclobber in bash), while it reads,
// changes and swaps the file in. Not a folder made with the `mkdir` command: uutils coreutils'
// mkdir reports success when the folder appears between its check and its create, so two writers
// could both hold it. An older writer's lock folder still counts as held, and a stale one is
// broken the same way. voice-mode.sh uses the same lock and the same timings: keep them in step.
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

/** True when this call made the lock file, false when another writer holds it. */
async function tryLock(lock: string): Promise<boolean> {
  try {
    await (await open(lock, "wx")).close();
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

/** Removes a lock file, or an older writer's empty lock folder; false when it can't. */
const removeLock = (lock: string): Promise<boolean> =>
  unlink(lock)
    .catch(() => rmdir(lock))
    .then(
      () => true,
      () => false,
    );

async function takeLock(lock: string): Promise<void> {
  const deadline = Date.now() + lockTimings.waitMs;
  while (!(await tryLock(lock))) {
    if (Date.now() > deadline) throw new Error(`${lock} is held by another writer`);
    // A stale lock that can't be removed (not empty, say) still ends at the deadline.
    const broken = (await isStale(lock)) && (await removeLock(lock));
    if (!broken) await sleep(lockTimings.retryMs);
  }
}

/**
 * Runs `work` holding the settings lock, so no setting changes meanwhile. For what must not start once
 * a setting is off (merges.ts), and for tests that play the other writer.
 */
export async function withLock<T>(file: string, work: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  await takeLock(lock);
  try {
    return await work();
  } finally {
    await unlink(lock).catch(() => {});
  }
}

/** The same for work that is no setting's write but must wait for what a setting lets start. */
export async function whileNothingStarts<T>(file: string, work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true });
  return withLock(file, work);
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

/** The key's value when it is one of `values`, else `fallback`. */
async function readOneOf<T extends string>(
  file: string,
  key: string,
  values: readonly T[],
  fallback: T,
): Promise<T> {
  const saved = await readSetting(file, key);
  return values.find((value) => value === saved) ?? fallback;
}

export const readLook = (file: string): Promise<Look> =>
  readOneOf(file, "look", LOOKS, DEFAULT_LOOK);

export const writeLook = (file: string, look: Look) => writeSetting(file, "look", look);

/** Whether the engine may merge by itself: only a valid `on` says so. */
export const readAutoMerge = (file: string): Promise<Voice> =>
  readOneOf<Voice>(file, "auto_merge", ["on", "off"], "off");

export const writeAutoMerge = (file: string, on: Voice) => writeSetting(file, "auto_merge", on);

/**
 * The outside reviewer's login on GitHub; "" while there is none. A line that is no login is given as it
 * is: nobody goes by it, so a PR waits for the user, and never goes in as if nobody were named.
 */
export const readOutsideReviewer = async (file: string): Promise<string> =>
  plain((await readSetting(file, "outside_reviewer"))?.trim() ?? "", 60);

export const writeOutsideReviewer = (file: string, login: string) =>
  writeSetting(file, "outside_reviewer", login);

/** Whether tickets run in the cloud, which only a valid `on` says, and the limit of a run there. */
export async function readCloud(file: string): Promise<CloudSetting> {
  return { cloud: await readOneOf<Voice>(file, "cloud", ["on", "off"], "off"), limit: CLOUD_LIMIT };
}

/**
 * The public half of the key GitHub's machines open what they are sent with (conductor/cloud-key.ts);
 * undefined until it is set up, or when the line isn't one.
 */
export async function readCloudKey(file: string): Promise<string | undefined> {
  const saved = await readSetting(file, "cloud_key");
  try {
    return saved && readPublicKey(saved) ? saved : undefined;
  } catch {
    return undefined;
  }
}

export const writeCloudKey = (file: string, key: string) => writeSetting(file, "cloud_key", key);

export const writeCloud = (file: string, on: Voice) => writeSetting(file, "cloud", on);

/**
 * Whether the daily money limit holds: only a valid `off` lifts it, so it holds too while the file
 * can't be read.
 */
export const readDailyLimit = (file: string): Promise<Voice> =>
  readOneOf<Voice>(file, "daily_limit", ["on", "off"], "on").catch(() => "on");

export const writeDailyLimit = (file: string, on: Voice) => writeSetting(file, "daily_limit", on);

/** What the user can do at the limit, as every place that says so has it. */
export const LIFT = "raise today's limit or switch the limit off in the settings";

/** The most a day's limit may be, so that a slip of the keys isn't one; to go past it, there is the switch. */
const MOST_A_DAY = 1000;

export const NOT_A_LIMIT = `today's limit has to be a whole number of dollars from 0 to ${MOST_A_DAY}, such as 300`;

/** The dollars that what the user typed says, or undefined when they can't be a day's limit. */
export function limitIn(typed: unknown): number | undefined {
  const usd = Number(/^\$?(\d+)(?:\.00)?$/.exec(String(typed).trim())?.[1]);
  return usd <= MOST_A_DAY ? usd : undefined;
}

/**
 * The last limit the user gave a day of its own, and the date that is for (dateOf); undefined for none, so that
 * the usual one counts, and while the file can't be read.
 */
export async function readLimitOfDay(
  file: string,
): Promise<{ date: string; usd: number } | undefined> {
  const saved = await readSetting(file, "limit_today").catch(() => undefined);
  const [, date, typed] = /^(\d{4}-\d{2}-\d{2}) (.*)$/.exec(saved ?? "") ?? [];
  const usd = limitIn(typed);
  return date === undefined || usd === undefined ? undefined : { date, usd };
}

/** Saves it for that date alone; null puts the usual one back. */
export const writeLimitOfDay = (file: string, date: string, usd: number | null) =>
  writeSetting(file, "limit_today", usd === null ? "" : `${date} ${usd}`);

/** How many changes are checked for each one that is planted, unless the user says. */
const PLANTED_EVERY = 20;

/** Whether the final check is given a change that is wrong on purpose now and then, and how often. */
export async function readPlanted(
  file: string,
): Promise<Pick<PlantedSetting, "planted" | "every">> {
  const planted = await readOneOf<Voice>(file, "planted", ["on", "off"], "on");
  const saved = (await readSetting(file, "planted_every")) ?? "";
  return { planted, every: /^[1-9]\d{0,2}$/.test(saved) ? Number(saved) : PLANTED_EVERY };
}

export const writePlanted = (file: string, on: Voice) => writeSetting(file, "planted", on);

/** The names agents go by. A name in the file the engine wouldn't save is passed over. */
export async function readNames(file: string): Promise<NamesSetting> {
  const saved = cleanNames([(await readSetting(file, "names")) ?? ""]);
  const usable = saved.filter((name) => !faultOf([name])).slice(0, MOST_NAMES);
  const names = usable.length ? usable : [...STARTING_NAMES];
  return { names, starting: names.join() === STARTING_NAMES.join() };
}

/** Saves names that are clean (cleanNames, faultOf); none puts the starting names back. */
export const writeNames = (file: string, names: string[]) =>
  writeSetting(file, "names", names.join());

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

/** What the user has a role run on instead of the usual; either is left out while it is the usual. */
export async function readRole(file: string, role: Role): Promise<Partial<RoleTerms>> {
  const model = await readSetting(file, `role.${role}.model`);
  const saved = await readSetting(file, `role.${role}.effort`);
  const effort = EFFORTS.find((one) => one === saved);
  return { ...(model && { model }), ...(effort && { effort }) };
}

/** Saves one of them; an empty value puts the usual back. */
export const writeRole = (file: string, role: Role, of: keyof RoleTerms, value: string) =>
  writeSetting(file, `role.${role}.${of}`, value);

export const writeAgent = (file: string, name: string, enabled: boolean) =>
  writeSetting(file, `agent.${name}`, enabled ? "on" : "off");
