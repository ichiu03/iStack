// Electron main process: finds or starts the engine, opens the window, and relays the window's
// calls to the engine. The window never talks to the network itself.
import { type StdioOptions, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, shell } from "electron";
import {
  buildId,
  type Effort,
  engineLogPath,
  enginePort,
  type ReportWindow,
  type TicketKey,
  type Voice,
} from "../../engine/src/api.ts";
import type { Channel, ConnectionState } from "./bridge.ts";
import {
  type Decision,
  decide,
  ensureEngine,
  getAgents,
  getEffort,
  getEvidence,
  getQueue,
  getReport,
  getRuns,
  getSettings,
  putAgent,
  putEffort,
  putVoice,
  resumeReviews,
  type SpawnedEngine,
  syncQueue,
} from "./engine-client.ts";
import { pageLinks } from "./evidence-links.ts";
import { isIssueUrl } from "./issue-link.ts";
import { launchMode } from "./launch-mode.ts";

// Built to dist/app/src/main.js; the repo root is three folders up.
const root = resolve(import.meta.dirname, "../../..");
const engineDir = join(root, "dist/engine/src");
const logFile = engineLogPath(process.env);

// Electron's own binary runs the engine as plain Node, so no separate Node install is needed.
// Detached: the engine keeps running after the window closes, as the leader of its own process
// group, so stop() reaches anything it started too. Its output goes to the log, so a failed start
// can say why.
function spawnEngine(): SpawnedEngine {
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
  ensureEngine({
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
handle("settings:get", async () => getSettings(await url()));
handle("settings:voice", async (voice: Voice) => putVoice(await url(), voice));
handle("agents:get", async () => getAgents(await url()));
handle("agents:set", async (name: string, enabled: boolean) =>
  putAgent(await url(), name, enabled),
);
handle("effort:get", async () => getEffort(await url()));
handle("effort:set", async (effort: Effort) => putEffort(await url(), effort));
handle("ledger:report", async (window: ReportWindow) => getReport(await url(), window));
handle("conductor:queue", async () => getQueue(await url()));
handle("conductor:sync", async () => syncQueue(await url()));
handle("conductor:resume", async () => resumeReviews(await url()));
handle("conductor:runs", async () => getRuns(await url()));
const DECISIONS: readonly Decision[] = [
  "conductorApprove",
  "conductorUnapprove",
  "conductorReassign",
  "conductorEffort",
  "conductorSendBack",
  "conductorRequeue",
  "conductorDispatch",
  "conductorReviewAgain",
];
handle("conductor:decide", async (decision: Decision, key: TicketKey, extra?: object) => {
  if (!DECISIONS.includes(decision)) throw new Error(`no decision "${decision}"`);
  return decide(await url(), decision, key, extra);
});

// The links the last evidence page holds: the engine built them, and the window may open only those.
let evidenceLinks = new Set<string>();
handle("evidence:get", async (pr: number) => {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error("pr must be a PR number");
  const page = await getEvidence(await url(), pr);
  evidenceLinks = new Set(pageLinks(page));
  return page;
});

const mode = launchMode(process.env, process.platform);
if (mode.accessory) app.setActivationPolicy("accessory");

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 760,
    height: 860,
    title: "iStack",
    show: mode.takeFocus,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // The window shows one local page: no navigating away, no new windows.
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // The window itself opens nothing; a ticket's link to its GitHub issue, or a link the engine
  // built for the evidence page, goes to the browser.
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isIssueUrl(target) || evidenceLinks.has(target)) {
      shell.openExternal(target).catch((error: Error) => {
        console.error(`Couldn't open ${target} in the browser: ${error.message}`);
      });
    }
    return { action: "deny" };
  });
  if (!mode.takeFocus) window.once("ready-to-show", () => window.showInactive());
  window.loadFile(join(root, "app/static/index.html"));
});

app.on("window-all-closed", () => app.quit());
