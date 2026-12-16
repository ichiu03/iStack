// The engine's HTTP contract. The app may import this file, and nothing else from engine/.

export const ENGINE_NAME = "istack-engine";
export const DEFAULT_PORT = 47474;

export type Voice = "on" | "off";
export type VoiceSetting = Voice | "unset";

export interface Health {
  name: typeof ENGINE_NAME;
  pid: number;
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
