// The sandboxed preload must be CommonJS, hence require.
import type { AppChannel, IstackBridge, IstackWindow, RepoChannel } from "./bridge.ts";

const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");

const invoke = (channel: AppChannel, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

/**
 * All the window can ask about one repo. That repo goes with each request, as the last thing said: here and
 * nowhere else, and a request that is about a repo has no other way out (RepoChannel).
 */
function bridgeOf(which: string): IstackBridge {
  const ask = (channel: RepoChannel, ...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args, which);
  return {
    connection: () => invoke("engine:connection"),
    getSettings: () => ask("settings:get"),
    setVoice: (voice) => ask("settings:voice", voice),
    getAgents: () => ask("agents:get"),
    setAgent: (name, enabled) => ask("agents:set", name, enabled),
    getLook: () => ask("look:get"),
    setLook: (look) => ask("look:set", look),
    getNames: () => ask("names:get"),
    setNames: (names) => ask("names:set", names),
    setOutside: (login) => ask("outside:set", login),
    getAutoMerge: () => ask("auto-merge:get"),
    setAutoMerge: (on) => ask("auto-merge:set", on),
    getCloud: () => ask("cloud:get"),
    setCloud: (on) => ask("cloud:set", on),
    getRoles: () => ask("roles:get"),
    setRole: (role, change) => ask("roles:set", role, change),
    setDailyLimit: (on) => ask("daily-limit:set", on),
    setTodaysLimit: (today) => ask("daily-limit:today", today),
    autopilotOn: (yes) => ask("autopilot:on", yes),
    autopilotOff: () => ask("autopilot:off"),
    setPlanted: (on) => ask("planted:set", on),
    seePlanted: (id) => ask("planted:seen", id),
    answerPstack: (id, use) => ask("pstack:answer", id, use),
    catchUp: () => ask("catch-up:get"),
    makeCatchUp: () => ask("catch-up:make"),
    seenCatchUp: (id) => ask("catch-up:seen", id),
    results: (window) => ask("ledger:results", window),
    calls: () => ask("calls:get"),
    answerCall: (answer) => ask("calls:answer", answer),
    drafts: () => ask("drafts:get"),
    draftFile: (pick) => ask("drafts:write", "draftFile", pick),
    draftDrop: (draft) => ask("drafts:write", "draftDrop", draft),
    draftRetry: (draft) => ask("drafts:write", "draftRetry", draft),
    draftSeen: (draft) => ask("drafts:write", "draftSeen", draft),
    rough: () => ask("rough:get"),
    roughSay: (says, id) => ask("rough:say", says, id),
    roughOpen: (id) => ask("rough:open", id),
    board: () => ask("conductor:board"),
    sync: () => ask("conductor:sync"),
    approve: (key, version) =>
      ask("conductor:decide", "conductorApprove", key, { version, start: true }),
    unapprove: (key) => ask("conductor:decide", "conductorUnapprove", key),
    reassign: (key, agent, model) =>
      ask("conductor:decide", "conductorReassign", key, { agent, model }),
    setTicketEffort: (key, effort) => ask("conductor:decide", "conductorEffort", key, { effort }),
    changePlan: (key, version, text) =>
      ask("conductor:decide", "conductorPlanChange", key, { version, text }),
    answerQuestion: (key, answer) => ask("conductor:decide", "conductorAnswer", key, answer),
    pickTaste: (key, pick) => ask("conductor:decide", "conductorTaste", key, pick),
    sendBack: (key) => ask("conductor:decide", "conductorSendBack", key),
    requeue: (key, undo) =>
      ask("conductor:decide", "conductorRequeue", key, undo ? { undo: true } : {}),
    reviewAgain: (key) => ask("conductor:decide", "conductorReviewAgain", key),
    withoutOutside: (key) => ask("conductor:decide", "conductorWithoutOutside", key),
    askOutside: (key) => ask("conductor:decide", "conductorAskOutside", key),
    stop: (key) => ask("conductor:decide", "conductorStop", key),
    dispatch: (key) => ask("conductor:decide", "conductorDispatch", key),
    answerCopy: (key, answer) => ask("conductor:decide", "conductorCopy", key, answer),
    leftovers: () => ask("leftovers:get"),
    cleanLeftovers: (ids) => ask("leftovers:clean", ids),
    present: () => invoke("window:present"),
    looked: (key, at) => ask("conductor:decide", "conductorLooked", key, at),
    resumeReviews: () => ask("conductor:resume"),
    evidence: (pr) => ask("evidence:get", pr),
    tryStart: (pr, head) => ask("try:start", pr, head),
    tryStop: () => ask("try:stop"),
    log: (key) => ask("conductor:log", key),
    decisions: (key) => ask("conductor:decisions", key),
    alfred: () => ask("alfred:get"),
    alfredSend: (send) => ask("alfred:write", "alfredSend", send),
    alfredRevise: (revise) => ask("alfred:write", "alfredRevise", revise),
    alfredFile: (file) => ask("alfred:write", "alfredFile", file),
    alfredCancel: (cancel) => ask("alfred:write", "alfredCancel", cancel),
    dictate: () => invoke("alfred:dictate"),
    unsent: () => ask("unsent:get"),
    keepUnsent: (text) => ask("unsent:keep", text),
    lastTicket: () => ask("ticket:last"),
    keepTicket: (id) => ask("ticket:keep", id),
  };
}

const istack: IstackWindow = {
  ...bridgeOf("own"), // OWN in which.ts, which can't be loaded here
  repos: () => invoke("repos:get"),
  of: bridgeOf,
  shownRepo: () => invoke("shown:get"),
  keepShownRepo: (repo) => invoke("shown:keep", repo),
};

contextBridge.exposeInMainWorld("istack", istack);
