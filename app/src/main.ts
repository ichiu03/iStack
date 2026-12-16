// Electron main process: finds or starts the engine, opens the window, and relays the window's
// calls to the engine. The window never talks to the network itself.
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { enginePort, type Voice } from "../../engine/src/api.ts";
import type { Channel, ConnectionState } from "./bridge.ts";
import { ensureEngine, getSettings, putVoice } from "./engine-client.ts";
import { launchMode } from "./launch-mode.ts";

// Built to dist/app/src/main.js; the repo root is three folders up.
const root = resolve(import.meta.dirname, "../../..");

// Electron's own binary runs the engine as plain Node, so no separate Node install is needed.
// Detached: the engine keeps running after the window closes.
function spawnEngine(): void {
  const entry = join(root, "dist/engine/src/main.js");
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  spawn(process.execPath, [entry], { detached: true, stdio: "ignore", env }).unref();
}

const connection = (async () =>
  ensureEngine({ port: enginePort(process.env), spawn: spawnEngine }))();
connection.catch(() => {}); // reported to the window through "engine:connection"

const handle = (channel: Channel, handler: (...args: never[]) => Promise<unknown>) =>
  ipcMain.handle(channel, (_event, ...args) => handler(...(args as never[])));

handle("engine:connection", async (): Promise<ConnectionState> => {
  try {
    return { ok: true, ...(await connection) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});
handle("settings:get", async () => getSettings((await connection).url));
handle("settings:voice", async (voice: Voice) => putVoice((await connection).url, voice));

const mode = launchMode(process.env, process.platform);
if (mode.accessory) app.setActivationPolicy("accessory");

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 520,
    height: 340,
    title: "iStack",
    show: mode.takeFocus,
    webPreferences: { preload: join(import.meta.dirname, "preload.cjs") },
  });
  if (!mode.takeFocus) window.once("ready-to-show", () => window.showInactive());
  window.loadFile(join(root, "app/static/index.html"));
});

app.on("window-all-closed", () => app.quit());
