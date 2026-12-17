// The user's settings file, shared with Alfred's voice-mode.sh: `key=value` lines outside the repo.
// Keys: `voice=on|off`, `effort=low|medium|high`, `agent.<name>=on|off`. Unknown lines are kept.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DEFAULT_EFFORT, EFFORTS, type Effort, type Voice, type VoiceSetting } from "./api.ts";
import { readLines } from "./lines.ts";

/** The value of the last `key=` line, or undefined when there is none. */
async function readSetting(file: string, key: string): Promise<string | undefined> {
  return (await readLines(file))
    .filter((line) => line.startsWith(`${key}=`))
    .at(-1)
    ?.slice(key.length + 1);
}

// Writes queue up, so two writes of different keys at once can't drop each other's line.
let writes: Promise<unknown> = Promise.resolve();

/** Replaces the key's line, keeps the others, and swaps the file in atomically. */
function writeSetting(file: string, key: string, value: string): Promise<void> {
  const write = writes.then(async () => {
    const lines = (await readLines(file)).filter((line) => !line.startsWith(`${key}=`));
    lines.push(`${key}=${value}`);
    await mkdir(dirname(file), { recursive: true });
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
