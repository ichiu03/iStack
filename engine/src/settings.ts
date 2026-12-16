// The user's settings file, shared with Alfred's voice-mode.sh: `key=value` lines outside the repo.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Voice, VoiceSetting } from "./api.ts";

const VOICE_KEY = "voice=";

export function settingsPath(env: NodeJS.ProcessEnv): string {
  return env.ISTACK_SETTINGS || join(homedir(), ".istack", "settings");
}

async function readLines(file: string): Promise<string[]> {
  try {
    return (await readFile(file, "utf8")).split("\n").filter((line) => line !== "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function readVoice(file: string): Promise<VoiceSetting> {
  const value = (await readLines(file))
    .filter((line) => line.startsWith(VOICE_KEY))
    .at(-1)
    ?.slice(VOICE_KEY.length);
  return value === "on" || value === "off" ? value : "unset";
}

/** Replaces the voice line, keeps the others, and swaps the file in atomically. */
export async function writeVoice(file: string, voice: Voice): Promise<void> {
  const lines = (await readLines(file)).filter((line) => !line.startsWith(VOICE_KEY));
  lines.push(`${VOICE_KEY}${voice}`);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${lines.join("\n")}\n`);
  await rename(tmp, file);
}
