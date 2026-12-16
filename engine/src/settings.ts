// The user's settings file, shared with Alfred's voice-mode.sh: `key=value` lines outside the repo.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Voice, VoiceSetting } from "./api.ts";

const VOICE_KEY = "voice=";

/** The file's lines, blank ones included; [] when it doesn't exist. */
async function readLines(file: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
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
  // A temp name per write, so concurrent writes never rename each other's file away.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${lines.join("\n")}\n`);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
