// The engine's contract and shared configuration. The app may import this file, and nothing
// else from engine/.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ENGINE_NAME = "istack-engine";
export const DEFAULT_PORT = 47474;

export type Voice = "on" | "off";
export type VoiceSetting = Voice | "unset";

export interface Health {
  name: typeof ENGINE_NAME;
  pid: number;
  /** Which build of the engine is running; see buildId. */
  build: string;
}

export interface Settings {
  voice: VoiceSetting;
}

/** The engine's port: ISTACK_ENGINE_PORT if set, else DEFAULT_PORT. */
export function enginePort(env: NodeJS.ProcessEnv): number {
  const raw = env.ISTACK_ENGINE_PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`ISTACK_ENGINE_PORT must be a port number, got "${raw}"`);
  }
  return port;
}

/** The user's settings file, shared with Alfred's voice-mode.sh. */
export function settingsPath(env: NodeJS.ProcessEnv): string {
  return env.ISTACK_SETTINGS || join(homedir(), ".istack", "settings");
}

/** Where an engine the app starts writes its output: next to the settings file. */
export function engineLogPath(env: NodeJS.ProcessEnv): string {
  return join(dirname(settingsPath(env)), "engine.log");
}

/**
 * A fingerprint of the engine's code: a hash of the .js or .ts files in its folder. The app
 * compares it with a running engine's, so after a rebuild it replaces the old engine.
 */
export async function buildId(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const files = (await readdir(dir)).filter((name) => /\.(js|ts)$/.test(name)).sort();
  for (const name of files) hash.update(name).update(await readFile(join(dir, name)));
  return hash.digest("hex").slice(0, 16);
}
