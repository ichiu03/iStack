// The sandboxed preload must be CommonJS, hence require.
import type { Channel, IstackBridge } from "./bridge.ts";

const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

const invoke = (channel: Channel, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const bridge: IstackBridge = {
  connection: () => invoke("engine:connection"),
  getSettings: () => invoke("settings:get"),
  setVoice: (voice) => invoke("settings:voice", voice),
  getAgents: () => invoke("agents:get"),
  setAgent: (name, enabled) => invoke("agents:set", name, enabled),
  getEffort: () => invoke("effort:get"),
  setEffort: (effort) => invoke("effort:set", effort),
  ledgerReport: (window) => invoke("ledger:report", window),
  queue: () => invoke("conductor:queue"),
  sync: () => invoke("conductor:sync"),
  approve: (key, version) => invoke("conductor:decide", "conductorApprove", key, { version }),
  unapprove: (key) => invoke("conductor:decide", "conductorUnapprove", key),
  reassign: (key, agent, model) =>
    invoke("conductor:decide", "conductorReassign", key, { agent, model }),
  setTicketEffort: (key, effort) => invoke("conductor:decide", "conductorEffort", key, { effort }),
  sendBack: (key) => invoke("conductor:decide", "conductorSendBack", key),
  requeue: (key) => invoke("conductor:decide", "conductorRequeue", key),
  reviewAgain: (key) => invoke("conductor:decide", "conductorReviewAgain", key),
  resumeReviews: () => invoke("conductor:resume"),
  evidence: (pr) => invoke("evidence:get", pr),
  dispatch: (key) => invoke("conductor:decide", "conductorDispatch", key),
  runs: () => invoke("conductor:runs"),
};

contextBridge.exposeInMainWorld("istack", bridge);
