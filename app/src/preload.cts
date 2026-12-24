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
  getLook: () => invoke("look:get"),
  setLook: (look) => invoke("look:set", look),
  getNames: () => invoke("names:get"),
  setNames: (names) => invoke("names:set", names),
  getAutoMerge: () => invoke("auto-merge:get"),
  setAutoMerge: (on) => invoke("auto-merge:set", on),
  getCloud: () => invoke("cloud:get"),
  setCloud: (on) => invoke("cloud:set", on),
  getRoles: () => invoke("roles:get"),
  setRole: (role, change) => invoke("roles:set", role, change),
  setDailyLimit: (on) => invoke("daily-limit:set", on),
  setPlanted: (on) => invoke("planted:set", on),
  seePlanted: (id) => invoke("planted:seen", id),
  catchUp: () => invoke("catch-up:get"),
  makeCatchUp: () => invoke("catch-up:make"),
  seenCatchUp: (id) => invoke("catch-up:seen", id),
  results: (window) => invoke("ledger:results", window),
  calls: () => invoke("calls:get"),
  answerCall: (answer) => invoke("calls:answer", answer),
  drafts: () => invoke("drafts:get"),
  draftFile: (pick) => invoke("drafts:write", "draftFile", pick),
  draftDrop: (draft) => invoke("drafts:write", "draftDrop", draft),
  draftRetry: (draft) => invoke("drafts:write", "draftRetry", draft),
  draftSeen: (draft) => invoke("drafts:write", "draftSeen", draft),
  rough: () => invoke("rough:get"),
  roughSay: (says, id) => invoke("rough:say", says, id),
  roughOpen: (id) => invoke("rough:open", id),
  board: () => invoke("conductor:board"),
  sync: () => invoke("conductor:sync"),
  approve: (key, version) =>
    invoke("conductor:decide", "conductorApprove", key, { version, start: true }),
  unapprove: (key) => invoke("conductor:decide", "conductorUnapprove", key),
  reassign: (key, agent, model) =>
    invoke("conductor:decide", "conductorReassign", key, { agent, model }),
  setTicketEffort: (key, effort) => invoke("conductor:decide", "conductorEffort", key, { effort }),
  changePlan: (key, version, text) =>
    invoke("conductor:decide", "conductorPlanChange", key, { version, text }),
  pickTaste: (key, pick) => invoke("conductor:decide", "conductorTaste", key, pick),
  sendBack: (key) => invoke("conductor:decide", "conductorSendBack", key),
  requeue: (key, undo) =>
    invoke("conductor:decide", "conductorRequeue", key, undo ? { undo: true } : {}),
  reviewAgain: (key) => invoke("conductor:decide", "conductorReviewAgain", key),
  stop: (key) => invoke("conductor:decide", "conductorStop", key),
  dispatch: (key) => invoke("conductor:decide", "conductorDispatch", key),
  answerCopy: (key, answer) => invoke("conductor:decide", "conductorCopy", key, answer),
  leftovers: () => invoke("leftovers:get"),
  cleanLeftovers: (ids) => invoke("leftovers:clean", ids),
  resumeReviews: () => invoke("conductor:resume"),
  evidence: (pr) => invoke("evidence:get", pr),
  tryStart: (pr, head) => invoke("try:start", pr, head),
  tryStop: () => invoke("try:stop"),
  log: (key) => invoke("conductor:log", key),
  decisions: (key) => invoke("conductor:decisions", key),
  alfred: () => invoke("alfred:get"),
  alfredSend: (send) => invoke("alfred:write", "alfredSend", send),
  alfredRevise: (revise) => invoke("alfred:write", "alfredRevise", revise),
  alfredFile: (file) => invoke("alfred:write", "alfredFile", file),
  alfredCancel: (cancel) => invoke("alfred:write", "alfredCancel", cancel),
  dictate: () => invoke("alfred:dictate"),
  unsent: () => invoke("unsent:get"),
  keepUnsent: (text) => invoke("unsent:keep", text),
  lastTicket: () => invoke("ticket:last"),
  keepTicket: (id) => invoke("ticket:keep", id),
};

contextBridge.exposeInMainWorld("istack", bridge);
