// Electron main process: finds or starts the engine, opens the window, and relays the window's
// calls to the engine. The window never talks to the network itself.
import { type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, Menu, powerMonitor, shell } from "electron";
import {
  type AgentSwitches,
  type AutoMergeSetting,
  buildId,
  type CallAnswer,
  type CatchUp,
  type CatchUpAnswer,
  engineLogPath,
  enginePort,
  type Look,
  plainName,
  type ReportWindow,
  type Role,
  type RoleTerms,
  type TicketKey,
  type Voice,
} from "../../engine/src/api.ts";
import type { Channel, ConnectionState, NamedSwitch } from "./bridge.ts";
import * as engine from "./engine-client.ts";
import { filesLinks, isRepoPage, pullLinks, reportLinks, runsLinks } from "./evidence-links.ts";
import { isIssueUrl } from "./issue-link.ts";
import { keep, keptPath, readKept } from "./kept.ts";
import { launchMode } from "./launch-mode.ts";
import { presence } from "./present.ts";
import { logPaths, readRunLog } from "./run-log.ts";
import { sessionEnd } from "./session-end.ts";

// Built to dist/app/src/main.js; the repo root is three folders up.
const root = resolve(import.meta.dirname, "../../..");
const engineDir = join(root, "dist/engine/src");
const logFile = engineLogPath(process.env);

// Electron's own binary runs the engine as plain Node, so no separate Node install is needed.
// Detached: the engine keeps running after the window closes, as the leader of its own process
// group, so stop() reaches anything it started too. Its output goes to the log, so a failed start
// can say why.
function spawnEngine(): engine.SpawnedEngine {
  mkdirSync(dirname(logFile), { recursive: true });
  const log = openSync(logFile, "w");
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  const stdio: StdioOptions = ["ignore", log, log];
  const child = spawn(process.execPath, [join(engineDir, "main.js")], {
    detached: true,
    stdio,
    env,
  });
  child.unref();
  closeSync(log);
  if (child.pid === undefined) throw new Error(`Couldn't start the engine (${process.execPath})`);
  const pid = child.pid;
  const stop = () => {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Already gone, e.g. it exited because the port was taken.
    }
  };
  return { pid, stop };
}

const connection = (async () =>
  engine.ensureEngine({
    port: enginePort(process.env),
    build: await buildId(engineDir),
    spawn: spawnEngine,
    stop: (pid) => process.kill(pid, "SIGTERM"),
    logFile,
  }))();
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
const url = async () => (await connection).url;
handle("settings:get", async () => engine.getSettings(await url()));
handle("settings:voice", async (voice: Voice) => engine.putVoice(await url(), voice));
const named = ({ agents }: AgentSwitches): NamedSwitch[] =>
  agents.map((agent) => ({ ...agent, label: plainName(agent.name) }));
handle("agents:get", async () => named(await engine.getAgents(await url())));
handle("agents:set", async (name: string, enabled: boolean) =>
  named(await engine.putAgent(await url(), name, enabled)),
);
handle("look:get", async () => engine.getLook(await url()));
handle("look:set", async (look: Look) => engine.putLook(await url(), look));
handle("names:get", async () => engine.getNames(await url()));
handle("names:set", async (names: string[]) => engine.putNames(await url(), names));
handle("outside:set", async (login: string) => engine.putOutside(await url(), login));

/** Whether the engine merges by itself, as it last said: quitting can't wait to ask. */
let autoMerge: Voice = "off";
const keepAutoMerge = (setting: AutoMergeSetting) => {
  autoMerge = setting.auto_merge;
  return setting;
};
handle("auto-merge:get", async () => keepAutoMerge(await engine.getAutoMerge(await url())));
handle("auto-merge:set", async (on: Voice) =>
  keepAutoMerge(await engine.putAutoMerge(await url(), on)),
);
handle("cloud:get", async () => engine.getCloud(await url()));
handle("cloud:set", async (on: Voice) => engine.putCloud(await url(), on));
handle("roles:get", async () => engine.getRoles(await url()));
handle("roles:set", async (role: Role, change: Partial<RoleTerms>) =>
  engine.putRole(await url(), role, change),
);

handle("daily-limit:set", async (on: Voice) => engine.putDailyLimit(await url(), on));
handle("planted:set", async (on: Voice) => engine.putPlanted(await url(), on));
handle("pstack:answer", async (id: number, use: boolean) =>
  engine.answerPstack(await url(), id, use),
);
handle("planted:seen", async (id: number) => engine.seePlanted(await url(), id));

handle("autopilot:on", async ({ version, bed }: { version: string; bed: boolean }) =>
  engine.autopilotOn(await url(), String(version), bed === true),
);
handle("autopilot:off", async () => engine.autopilotOff(await url()));

/** The last report of what the user missed that the window was given: its pull requests may open. */
let report: CatchUp | null = null;
const keepReport = (answer: CatchUpAnswer) => {
  report = answer.report;
  return answer;
};
handle("catch-up:get", async () => keepReport(await engine.getCatchUp(await url())));
handle("catch-up:make", async () => keepReport(await engine.makeCatchUp(await url(), "requested")));
handle("catch-up:seen", async (id: string) => {
  // It came to a window nobody sees any more: it stays new, for the next time the app opens.
  if (ending.leaving()) throw new Error("iStack is quitting");
  return engine.seenCatchUp(await url(), id);
});
handle("calls:get", async () => engine.getCalls(await url()));
handle("calls:answer", async (answer: CallAnswer) => engine.answerCall(await url(), answer));
handle("drafts:get", async () => engine.getDrafts(await url()));
handle("drafts:write", async (write: engine.DraftWrite, body: object) =>
  engine.writeDraft(await url(), write, body),
);
handle("rough:get", async () => engine.getRough(await url()));
handle("rough:say", async (says: engine.RoughSays, id: string) =>
  engine.sayRough(await url(), says, id),
);
handle("rough:open", async (id: string) => {
  const { path } = await engine.roughPage(await url(), id);
  // The page holds what Alfred made in a frame that reaches nothing (engine/src/rough/page.ts).
  const problem = await shell.openPath(path);
  if (problem) throw new Error(problem);
});
handle("ledger:results", async (window: ReportWindow) => engine.getResults(await url(), window));

// What the last board the engine gave lets the window reach: its pages on GitHub and its runs' logs,
// which stay readable once a run ends: that is when its log says why.
let repo = "";
let pages = new Set<string>();
let logs = new Map<string, string>();
handle("conductor:board", async () => {
  const board = await engine.getBoard(await url());
  repo = board.repo;
  pages = new Set([...pullLinks(board), ...filesLinks(board), ...runsLinks(board)]);
  logs = logPaths(board, logs);
  return board;
});
handle("conductor:log", async (key: TicketKey) => readRunLog(logs, key));
handle("conductor:decisions", async (key: TicketKey) => engine.getDecisions(await url(), key));
handle("conductor:sync", async () => engine.syncTickets(await url()));
handle("conductor:resume", async () => engine.resumeReviews(await url()));
handle("conductor:decide", async (decision: engine.Decision, key: TicketKey, extra?: object) =>
  engine.decide(await url(), decision, key, extra),
);
handle("leftovers:get", async () => engine.getLeftovers(await url()));
handle("leftovers:clean", async (ids: { shown: string[]; yes: string[] }) =>
  engine.cleanLeftovers(await url(), ids),
);
const aPr = (pr: number) => {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error("pr must be a PR number");
  return pr;
};
handle("evidence:get", async (pr: number) => engine.getEvidence(await url(), aPr(pr)));
handle("try:start", async (pr: number, head: string) =>
  engine.startTry(await url(), aPr(pr), String(head)),
);
handle("try:stop", async () => engine.stopTry(await url()));

handle("alfred:get", async () => engine.getAlfred(await url()));
handle("alfred:write", async (write: engine.AlfredWrite, body: object) =>
  engine.writeAlfred(await url(), write, body),
);
const unsentFile = keptPath(process.env, "unsent-words");
handle("unsent:get", async () => readKept(unsentFile));
handle("unsent:keep", async (text: string) => keep(unsentFile, text));
const ticketFile = keptPath(process.env, "last-ticket");
handle("ticket:last", async () => readKept(ticketFile));
handle("ticket:keep", async (id: string) => keep(ticketFile, id));
// macOS only: what its own Edit menu's Start Dictation sends to the focused field. macOS doesn't say
// whether dictation started, so true means only that it was asked to.
ipcMain.handle("alfred:dictate" satisfies Channel, ({ sender }) => {
  if (process.platform !== "darwin") return false;
  sender.focus();
  Menu.sendActionToFirstResponder("startDictation:");
  return true;
});

/** Whether the user has the window in front of them (present.ts); asked for once the app is ready. */
let isPresent: ReturnType<typeof presence> | null = null;
ipcMain.handle("window:present" satisfies Channel, ({ sender }) => {
  isPresent ??= presence(powerMonitor);
  return isPresent(BrowserWindow.fromWebContents(sender));
});

/** The pages the window may open in the user's browser, and nothing else. */
const opens = (target: string) =>
  isIssueUrl(target) ||
  isRepoPage(target, repo) ||
  pages.has(target) ||
  reportLinks(repo, report).includes(target);

const mode = launchMode(process.env, process.platform);
if (mode.accessory) app.setActivationPolicy("accessory");

const ending = sessionEnd({
  isOn: () => autoMerge === "on",
  report: async () => engine.makeCatchUp(await url(), "session_end"),
  hide: () => {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  },
  quit: () => app.quit(),
});
app.on("before-quit", ending.quitting);

app.whenReady().then(() => {
  powerMonitor.on("shutdown", ending.shutdown); // macOS says so before it asks the app to quit
  const window = new BrowserWindow({
    ...{ width: 1280, height: 820, minWidth: 1100, minHeight: 720, useContentSize: true },
    title: "iStack",
    show: mode.takeFocus,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      ...(mode.accessory && { backgroundThrottling: false }), // out of sight, it draws all the same
    },
  });
  // The window shows one local page: no navigating away, no new windows.
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // The window itself opens nothing; the repo's page, a ticket's issue or a pull request goes to the browser.
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (opens(target)) {
      shell.openExternal(target).catch((error: Error) => {
        console.error(`Couldn't open ${target} in the browser: ${error.message}`);
      });
    }
    return { action: "deny" };
  });
  // On a Mac a quiet window is never shown: a see-through one still takes the user's keyboard as
  // soon as something focuses it. Elsewhere it is shown behind theirs.
  if (!mode.takeFocus && !mode.accessory) {
    window.once("ready-to-show", () => window.showInactive());
  }
  window.loadFile(join(root, "app/static/index.html"));
});

app.on("window-all-closed", () => app.quit());
