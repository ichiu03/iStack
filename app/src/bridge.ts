// What the preload script exposes to the window as `window.istack`. Types only: the sandboxed
// preload can't load local modules at run time.
import type { Settings, Voice } from "../../engine/src/api.ts";
import type { EngineConnection } from "./engine-client.ts";

export type ConnectionState = ({ ok: true } & EngineConnection) | { ok: false; error: string };

export interface IstackBridge {
  connection(): Promise<ConnectionState>;
  getSettings(): Promise<Settings>;
  setVoice(voice: Voice): Promise<Settings>;
}

/** IPC channels between preload and main, one per bridge method. */
export type Channel = "engine:connection" | "settings:get" | "settings:voice";
