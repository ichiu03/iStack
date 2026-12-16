import type { Settings } from "../../engine/src/api.ts";
import type { IstackBridge } from "./bridge.ts";
import type { EngineConnection } from "./engine-client.ts";

type ConnectionSource = EngineConnection["source"];

declare global {
  interface Window {
    istack: IstackBridge;
  }
}

const HOW: Record<ConnectionSource, string> = {
  started: "started it",
  existing: "already running",
  replaced: "replaced an outdated engine",
};

const status = document.getElementById("status") as HTMLElement;
const voice = document.getElementById("voice") as HTMLInputElement;
const hint = document.getElementById("voice-hint") as HTMLElement;

// Always show what the engine saved, never what we hoped to save.
function showVoice(settings: Settings): void {
  voice.checked = settings.voice === "on";
  voice.disabled = false;
  hint.textContent = settings.voice === "unset" ? "Not set yet: Alfred will ask." : "";
}

async function connect(): Promise<void> {
  const state = await window.istack.connection();
  if (!state.ok) {
    status.dataset.state = "error";
    status.textContent = `Not connected: ${state.error}`;
    return;
  }
  Object.assign(status.dataset, { state: "connected", source: state.source, pid: state.pid });
  status.textContent = `Connected to the engine at ${state.url} (${HOW[state.source]}, pid ${state.pid})`;
  showVoice(await window.istack.getSettings());
}

voice.addEventListener("change", async () => {
  voice.disabled = true;
  try {
    showVoice(await window.istack.setVoice(voice.checked ? "on" : "off"));
  } catch (error) {
    voice.checked = !voice.checked;
    voice.disabled = false;
    hint.textContent = `Couldn't save: ${(error as Error).message}`;
  }
});

connect();
