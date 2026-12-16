// The sandboxed preload must be CommonJS, hence require.
import type { Channel, IstackBridge } from "./bridge.ts";

const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

const invoke = (channel: Channel, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const bridge: IstackBridge = {
  connection: () => invoke("engine:connection"),
  getSettings: () => invoke("settings:get"),
  setVoice: (voice) => invoke("settings:voice", voice),
};

contextBridge.exposeInMainWorld("istack", bridge);
