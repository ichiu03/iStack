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
import type { AppChannel, ConnectionState, NamedSwitch, RepoChannel } from "./bridge.ts";
import * as engine from "./engine-client.ts";
import { keep, keptPath, readKept, shownPath } from "./kept.ts";
import { launchMode } from "./launch-mode.ts";
import { presence } from "./present.ts";
import { Reach } from "./reach.ts";
import { readRunLog } from "./run-log.ts";
import { sessionEnd } from "./session-end.ts";
import { aboutRepo, OWN, REPO, type Which, whichOf } from "./which.ts";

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

const handle = (channel: AppChannel, handler: (...args: never[]) => Promise<unknown>) =>
  ipcMain.handle(channel, (_event, ...args) => handler(...(args as never[])));

handle("engine:connection", async (): Promise<ConnectionState> => {
  try {
    return { ok: true, ...(await connection) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
});

/** What a request is about: which repo, and where the engine answers for that one. */
interface About {
  which: Which;
  url(): Promise<string>;
}
/**
 * Answers a request about one repo, which the window names after all else it says (preload.cts). The engine
 * is reached only through `url`, so that none can go out without the repo.
 */
const about = (channel: RepoChannel, handler: (at: About, ...args: never[]) => Promise<unknown>) =>
  ipcMain.handle(channel, async (_event, ...args) => {
    const which = whichOf(args.pop());
    const url = async () => aboutRepo((await connection).url, which);
    return handler({ which, url }, ...(args as never[]));
  });

/** The repos besides iStack's own that are on, as the engine last said. */
let others: string[] = [];
handle("repos:get", async () => {
  const view = await engine.getRepos((await connection).url);
  others = view.repos.flatMap(({ repo, own, on }) => (on && !own ? [repo] : []));
  return view;
});
const shownFile = shownPath(process.env);
handle("shown:get", async () => {
  const kept = readKept(shownFile);
  return REPO.test(kept) ? kept : "";
});
handle("shown:keep", async (repo: string) => keep(shownFile, repo));

about("settings:get", async ({ url }) => engine.getSettings(await url()));
about("settings:voice", async ({ url }, voice: Voice) => engine.putVoice(await url(), voice));
const named = ({ agents }: AgentSwitches): NamedSwitch[] =>
  agents.map((agent) => ({ ...agent, label: plainName(agent.name) }));
about("agents:get", async ({ url }) => named(await engine.getAgents(await url())));
about("agents:set", async ({ url }, name: string, enabled: boolean) =>
  named(await engine.putAgent(await url(), name, enabled)),
);
about("look:get", async ({ url }) => engine.getLook(await url()));
about("look:set", async ({ url }, look: Look) => engine.putLook(await url(), look));
about("names:get", async ({ url }) => engine.getNames(await url()));
about("names:set", async ({ url }, names: string[]) => engine.putNames(await url(), names));
about("outside:set", async ({ url }, login: string) => engine.putOutside(await url(), login));

/** Whether the engine merges by itself, as it last said: quitting can't wait to ask. */
let autoMerge: Voice = "off";
const keepAutoMerge = (setting: AutoMergeSetting) => {
  autoMerge = setting.auto_merge;
  return setting;
};
about("auto-merge:get", async ({ url }) => keepAutoMerge(await engine.getAutoMerge(await url())));
about("auto-merge:set", async ({ url }, on: Voice) =>
  keepAutoMerge(await engine.putAutoMerge(await url(), on)),
);
about("cloud:get", async ({ url }) => engine.getCloud(await url()));
about("cloud:set", async ({ url }, on: Voice) => engine.putCloud(await url(), on));
about("roles:get", async ({ url }) => engine.getRoles(await url()));
about("roles:set", async ({ url }, role: Role, change: Partial<RoleTerms>) =>
  engine.putRole(await url(), role, change),
);

about("daily-limit:set", async ({ url }, on: Voice) => engine.putDailyLimit(await url(), on));
about("daily-limit:today", async ({ url }, today: string | null) =>
  engine.putTodaysLimit(await url(), today),
);
about("planted:set", async ({ url }, on: Voice) => engine.putPlanted(await url(), on));
about("pstack:answer", async ({ url }, id: number, use: boolean) =>
  engine.answerPstack(await url(), id, use),
);
about("planted:seen", async ({ url }, id: number) => engine.seePlanted(await url(), id));

about("autopilot:on", async ({ url }, { version, bed }: { version: string; bed: boolean }) =>
  engine.autopilotOn(await url(), String(version), bed === true),
);
about("autopilot:off", async ({ url }) => engine.autopilotOff(await url()));

/** What the window may open and read, from the boards and the reports that the engine gave. */
const reach = new Reach();
const keepReport = (which: Which, answer: CatchUpAnswer) => {
  reach.report(which, answer.report);
  return answer;
};
about("catch-up:get", async ({ which, url }) =>
  keepReport(which, await engine.getCatchUp(await url())),
);
about("catch-up:make", async ({ which, url }) =>
  keepReport(which, await engine.makeCatchUp(await url(), "requested")),
);
about("catch-up:seen", async ({ url }, id: string) => {
  // It came to a window nobody sees any more: it stays new, for the next time the app opens.
  if (ending.leaving()) throw new Error("iStack is quitting");
  return engine.seenCatchUp(await url(), id);
});
about("calls:get", async ({ url }) => engine.getCalls(await url()));
about("calls:answer", async ({ url }, answer: CallAnswer) =>
  engine.answerCall(await url(), answer),
);
about("drafts:get", async ({ url }) => engine.getDrafts(await url()));
about("drafts:write", async ({ url }, write: engine.DraftWrite, body: object) =>
  engine.writeDraft(await url(), write, body),
);
about("rough:get", async ({ url }) => engine.getRough(await url()));
about("rough:say", async ({ url }, says: engine.RoughSays, id: string) =>
  engine.sayRough(await url(), says, id),
);
about("rough:open", async ({ url }, id: string) => {
  const { path } = await engine.roughPage(await url(), id);
  // The page holds what Alfred made in a frame that reaches nothing (engine/src/rough/page.ts).
  const problem = await shell.openPath(path);
  if (problem) throw new Error(problem);
});
about("ledger:results", async ({ url }, window: ReportWindow) =>
  engine.getResults(await url(), window),
);

about("conductor:board", async ({ which, url }) => {
  const board = await engine.getBoard(await url());
  reach.board(which, board);
  return board;
});
about("conductor:log", async (_at, key: TicketKey) => readRunLog(reach.logs, key));
about("conductor:decisions", async ({ url }, key: TicketKey) =>
  engine.getDecisions(await url(), key),
);
about("conductor:sync", async ({ url }) => engine.syncTickets(await url()));
about("conductor:resume", async ({ url }) => engine.resumeReviews(await url()));
about(
  "conductor:decide",
  async ({ url }, decision: engine.Decision, key: TicketKey, extra?: object) =>
    engine.decide(await url(), decision, key, extra),
);
about("leftovers:get", async ({ url }) => engine.getLeftovers(await url()));
about("leftovers:clean", async ({ url }, ids: { shown: string[]; yes: string[] }) =>
  engine.cleanLeftovers(await url(), ids),
);
const aPr = (pr: number) => {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error("pr must be a PR number");
  return pr;
};
about("evidence:get", async ({ url }, pr: number) => engine.getEvidence(await url(), aPr(pr)));
about("try:start", async ({ url }, pr: number, head: string) =>
  engine.startTry(await url(), aPr(pr), String(head)),
);
about("try:stop", async ({ url }) => engine.stopTry(await url()));

about("alfred:get", async ({ url }) => engine.getAlfred(await url()));
about("alfred:write", async ({ url }, write: engine.AlfredWrite, body: object) =>
  engine.writeAlfred(await url(), write, body),
);
const unsentFile = ({ which }: About) => keptPath(process.env, "unsent-words", which);
about("unsent:get", async (at) => readKept(unsentFile(at)));
about("unsent:keep", async (at, text: string) => keep(unsentFile(at), text));
const ticketFile = ({ which }: About) => keptPath(process.env, "last-ticket", which);
about("ticket:last", async (at) => readKept(ticketFile(at)));
about("ticket:keep", async (at, id: string) => keep(ticketFile(at), id));
// macOS only: what its own Edit menu's Start Dictation sends to the focused field. macOS doesn't say
// whether dictation started, so true means only that it was asked to.
ipcMain.handle("alfred:dictate" satisfies AppChannel, ({ sender }) => {
  if (process.platform !== "darwin") return false;
  sender.focus();
  Menu.sendActionToFirstResponder("startDictation:");
  return true;
});

/** Whether the user has the window in front of them (present.ts); asked for once the app is ready. */
let isPresent: ReturnType<typeof presence> | null = null;
ipcMain.handle("window:present" satisfies AppChannel, ({ sender }) => {
  isPresent ??= presence(powerMonitor);
  return isPresent(BrowserWindow.fromWebContents(sender));
});

const mode = launchMode(process.env, process.platform);
if (mode.accessory) app.setActivationPolicy("accessory");

const ending = sessionEnd({
  isOn: () => autoMerge === "on",
  // One for each repo, as each has its own; one that can't be made keeps no other from being waited for.
  report: async () => {
    const { url } = await connection;
    const make = (which: Which) => engine.makeCatchUp(aboutRepo(url, which), "session_end");
    return Promise.allSettled([OWN, ...others].map(make));
  },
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
    if (reach.opens(target)) {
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
