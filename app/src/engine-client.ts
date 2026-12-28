// How the app finds, starts and talks to the engine. No Electron imports, so it is unit-tested.
import { readFile } from "node:fs/promises";
import {
  type AgentDrafts,
  type AgentSwitches,
  type AlfredState,
  type AutoMergeSetting,
  type AutopilotView,
  type Board,
  type CallAnswer,
  type CallsView,
  type CatchUpAnswer,
  type CatchUpReason,
  type CleanedLeftovers,
  type CloudSetting,
  type DailyLimitSetting,
  ENGINE_NAME,
  type EvidencePage,
  type Health,
  type Leftovers,
  type Look,
  type LookSetting,
  type NamesSetting,
  type OutsideSetting,
  type PlantedSetting,
  type PstackView,
  type ReportWindow,
  type ReposView,
  type Results,
  type ReviewsState,
  ROUTES,
  type Role,
  type RolesSetting,
  type RoleTerms,
  type RoughView,
  type RoutedTicket,
  type RunDecisions,
  type Settings,
  type TicketKey,
  type TryState,
  type Voice,
} from "../../engine/src/api.ts";

export interface EngineConnection {
  url: string;
  pid: number;
  /** existing: already running; started: the app spawned it; replaced: an old build was swapped. */
  source: "existing" | "started" | "replaced";
}

/** An engine process the app started: its pid, and how to stop it (and anything it started). */
export interface SpawnedEngine {
  pid: number;
  stop: () => void;
}

export interface EnsureOptions {
  port: number;
  /** The engine build the app ships with; a running engine of another build is replaced. */
  build: string;
  /** Starts the engine process; called only when no current engine answers on the port. */
  spawn: () => SpawnedEngine;
  /** Stops an outdated engine by pid. */
  stop: (pid: number) => void;
  /** Where a spawned engine writes its output; its tail explains a failed start. */
  logFile?: string;
  timeoutMs?: number;
  probeTimeoutMs?: number;
}

const POLL_MS = 100;
const TICK_MS = 50;

/**
 * Times out after timeoutMs in which the event loop was free to read an answer. Time it spent
 * stalled (a busy main process on a loaded machine) doesn't count: when the loop wakes, timers run
 * before waiting I/O is read, so a plain timer would fire first and a live engine would look
 * foreign. It fires only on a tick that came on time, so the last I/O has been read.
 */
function awakeTimeout(timeoutMs: number) {
  const controller = new AbortController();
  let awake = 0;
  let last = performance.now();
  const ticker = setInterval(() => {
    const gap = performance.now() - last;
    last += gap;
    awake += Math.min(gap, TICK_MS);
    if (awake >= timeoutMs && gap < 2 * TICK_MS) {
      controller.abort(new DOMException(`No answer within ${timeoutMs} ms`, "TimeoutError"));
    }
  }, TICK_MS);
  return { signal: controller.signal, clear: () => clearInterval(ticker) };
}

/**
 * The engine's health; null if nothing listens; "foreign" if something else holds the port,
 * including something that accepts connections but never answers.
 */
async function probe(url: string, timeoutMs: number): Promise<Health | "foreign" | null> {
  const timeout = awakeTimeout(timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(`${url}/health`, { signal: timeout.signal });
    } catch (error) {
      return (error as Error).name === "TimeoutError" ? "foreign" : null;
    }
    const body = (await res.json().catch(() => null)) as Partial<Health> | null;
    return body?.name === ENGINE_NAME ? (body as Health) : "foreign";
  } finally {
    timeout.clear();
  }
}

/** Polls check until it returns something other than undefined, or the time runs out. */
async function waitFor<T>(check: () => Promise<T | undefined>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, POLL_MS));
    const result = await check();
    if (result !== undefined) return result;
  }
  return undefined;
}

async function logTail(logFile: string | undefined): Promise<string> {
  if (!logFile) return "";
  const text = await readFile(logFile, "utf8").catch(() => "");
  const tail = text.trim().split("\n").slice(-5).join("\n");
  return tail ? `. Engine log (${logFile}):\n${tail}` : `. The engine log (${logFile}) is empty`;
}

export async function ensureEngine(options: EnsureOptions): Promise<EngineConnection> {
  const { port, build, timeoutMs = 10_000, probeTimeoutMs = 2_000 } = options;
  const url = `http://127.0.0.1:${port}`;
  const foreign = new Error(`Port ${port} is in use by something that is not the iStack engine`);
  const check = async () => {
    const health = await probe(url, probeTimeoutMs);
    if (health === "foreign") throw foreign;
    return health;
  };

  const running = await check();
  if (running?.build === build) return { url, pid: running.pid, source: "existing" };
  if (running) {
    options.stop(running.pid);
    const freed = await waitFor(async () => ((await check()) ? undefined : true), timeoutMs);
    if (!freed) throw new Error(`The outdated engine (pid ${running.pid}) did not stop`);
  }

  // Only the engine just spawned counts: an answer from another pid means something else holds
  // the port, and a spawned engine left behind on any failure would keep running, owned by nothing.
  const spawned = options.spawn();
  try {
    const health = await waitFor(async () => (await check()) ?? undefined, timeoutMs);
    if (!health) {
      const reason = await logTail(options.logFile);
      throw new Error(`The engine did not start on port ${port} within ${timeoutMs} ms${reason}`);
    }
    if (health.pid !== spawned.pid || health.build !== build) {
      throw new Error(
        `Port ${port} answers as engine pid ${health.pid}, build ${health.build}: ` +
          `not the engine the app started (pid ${spawned.pid}, build ${build})`,
      );
    }
    return { url, pid: health.pid, source: running ? "replaced" : "started" };
  } catch (error) {
    spawned.stop();
    throw error;
  }
}

/** `path` at the engine, about the repo that `url` names (`aboutRepo`, which.ts), or iStack's own. */
function addressOf(url: string, path: string): URL {
  const address = new URL(path, url);
  const repo = new URL(url).searchParams.get("repo");
  if (repo !== null) address.searchParams.set("repo", repo);
  return address;
}

/** A GET, or a PUT (or `method`) when there is a body; a non-2xx answer throws with the reply. */
async function call<T>(url: string, path: string, body?: object, method = "PUT"): Promise<T> {
  const init = body && {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(addressOf(url, path).href, init);
  if (!res.ok) throw new Error(`Engine answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

/** Every repo iStack is on or has been, with what waits in each. */
export const getRepos = (url: string) => call<ReposView>(url, ROUTES.repos);

export const getSettings = (url: string) => call<Settings>(url, ROUTES.settings);

export const putVoice = (url: string, voice: Voice) =>
  call<Settings>(url, ROUTES.settings, { voice });

export const getAgents = (url: string) => call<AgentSwitches>(url, ROUTES.agents);

export const putAgent = (url: string, name: string, enabled: boolean) =>
  call<AgentSwitches>(url, `${ROUTES.agents}/${encodeURIComponent(name)}`, { enabled });

export const getLook = (url: string) => call<LookSetting>(url, ROUTES.look);

export const putLook = (url: string, look: Look) => call<LookSetting>(url, ROUTES.look, { look });

export const getNames = (url: string) => call<NamesSetting>(url, ROUTES.names);

export const putNames = (url: string, names: string[]) =>
  call<NamesSetting>(url, ROUTES.names, { names });

export const putOutside = (url: string, login: string) =>
  call<OutsideSetting>(url, ROUTES.outside, { login });

export const getAutoMerge = (url: string) => call<AutoMergeSetting>(url, ROUTES.autoMerge);

export const putAutoMerge = (url: string, auto_merge: Voice) =>
  call<AutoMergeSetting>(url, ROUTES.autoMerge, { auto_merge });

export const getCloud = (url: string) => call<CloudSetting>(url, ROUTES.cloud);

export const putCloud = (url: string, cloud: Voice) =>
  call<CloudSetting>(url, ROUTES.cloud, { cloud });

export const getRoles = (url: string) => call<RolesSetting>(url, ROUTES.roles);

export const putRole = (url: string, role: Role, change: Partial<RoleTerms>) =>
  call<RolesSetting>(url, ROUTES.roles, { role, ...change });

export const putDailyLimit = (url: string, daily_limit: Voice) =>
  call<DailyLimitSetting>(url, ROUTES.dailyLimit, { daily_limit });

export const putTodaysLimit = (url: string, today: string | null) =>
  call<DailyLimitSetting>(url, ROUTES.dailyLimit, { today });

export const autopilotOn = (url: string, version: string, bed: boolean) =>
  call<AutopilotView>(url, ROUTES.autopilotOn, { version, bed }, "POST");

export const autopilotOff = (url: string) =>
  call<AutopilotView>(url, ROUTES.autopilotOff, {}, "POST");

export const putPlanted = (url: string, planted: Voice) =>
  call<PlantedSetting>(url, ROUTES.planted, { planted });

/** The user's word on a newer pstack that waits for it. */
export const answerPstack = (url: string, id: number, use: boolean) =>
  call<PstackView>(url, ROUTES.pstackAnswer, { id, use }, "POST");

/** The user has seen a mistake the final check passed. */
export const seePlanted = (url: string, id: number) =>
  call<PlantedSetting>(url, ROUTES.plantedSeen, { id }, "POST");

/** The last catch-up report made. */
export const getCatchUp = (url: string) => call<CatchUpAnswer>(url, ROUTES.catchUp);

/** Makes a catch-up report: as the user asked, or as the app quits. */
export const makeCatchUp = (url: string, reason: CatchUpReason) =>
  call<CatchUpAnswer>(url, ROUTES.catchUp, { reason }, "POST");

export const seenCatchUp = (url: string, id: string) =>
  call<CatchUpAnswer>(url, ROUTES.catchUpSeen, { id }, "POST");

export const getResults = (url: string, window: ReportWindow) =>
  call<Results>(url, `${ROUTES.ledgerResults}?window=${encodeURIComponent(window)}`);

export const getCalls = (url: string) => call<CallsView>(url, ROUTES.calls);

export const answerCall = (url: string, answer: CallAnswer) =>
  call<CallsView>(url, ROUTES.callAnswer, answer, "POST");

export const getDrafts = (url: string) => call<AgentDrafts>(url, ROUTES.drafts);

const DRAFT_WRITES = ["draftFile", "draftDrop", "draftRetry", "draftSeen"] as const;
export type DraftWrite = (typeof DRAFT_WRITES)[number];

/** What the user says to one of them. */
export function writeDraft(url: string, write: DraftWrite, body: object) {
  if (!DRAFT_WRITES.includes(write)) throw new Error(`a draft has no "${write}"`);
  return call<AgentDrafts>(url, ROUTES[write], body, "POST");
}

export const getRough = (url: string) => call<RoughView>(url, ROUTES.rough);

const ROUGH_SAYS = { seen: "roughSeen", stop: "roughStop", again: "roughAgain" } as const;
export type RoughSays = keyof typeof ROUGH_SAYS;

/** What the user says to a rough version. */
export function sayRough(url: string, says: RoughSays, id: string) {
  if (!Object.hasOwn(ROUGH_SAYS, says)) throw new Error(`a rough version has no "${says}"`);
  return call<RoughView>(url, ROUTES[ROUGH_SAYS[says]], { id }, "POST");
}

/** Where its page is on this Mac. */
export const roughPage = (url: string, id: string) =>
  call<{ path: string }>(url, ROUTES.roughOpen, { id }, "POST");

export const getBoard = (url: string) => call<Board>(url, ROUTES.conductorBoard);

export const getDecisions = (url: string, { number }: TicketKey) =>
  call<RunDecisions[]>(url, `${ROUTES.conductorDecisions}?number=${encodeURIComponent(number)}`);

export const resumeReviews = (url: string) =>
  call<ReviewsState>(url, ROUTES.conductorResumeReviews, {}, "POST");

/** Syncs the repo's triage issues, then routes them. */
export async function syncTickets(url: string): Promise<void> {
  await call(url, ROUTES.conductorSync, {}, "POST");
  await call(url, ROUTES.conductorRoute, {}, "POST");
}

/** The engine's decision routes on one ticket, by name; see ROUTES in api.ts. */
export const DECISIONS = [
  "conductorApprove",
  "conductorUnapprove",
  "conductorReassign",
  "conductorEffort",
  "conductorPlanChange",
  "conductorTaste",
  "conductorAnswer",
  "conductorSendBack",
  "conductorRequeue",
  "conductorDispatch",
  "conductorReviewAgain",
  "conductorWithoutOutside",
  "conductorAskOutside",
  "conductorStop",
  "conductorCopy",
  "conductorLooked",
] as const;
export type Decision = (typeof DECISIONS)[number];

/** One decision on a ticket, with its extra fields (agent, version, what a copy holds, what to change). */
export function decide(url: string, decision: Decision, key: TicketKey, extra: object = {}) {
  if (!DECISIONS.includes(decision)) throw new Error(`no decision "${decision}"`);
  return call<RoutedTicket>(url, ROUTES[decision], { ...key, ...extra }, "POST");
}

/** What iStack left on this Mac. */
export const getLeftovers = (url: string) => call<Leftovers>(url, ROUTES.leftovers);

export const cleanLeftovers = (url: string, ids: { shown: string[]; yes: string[] }) =>
  call<CleanedLeftovers>(url, ROUTES.leftovers, ids, "POST");

/** The done check on one PR, as the engine reads it from GitHub. */
export const getEvidence = (url: string, pr: number) =>
  call<EvidencePage>(url, ROUTES.evidence, { pr }, "POST");

/** Opens that PR's own version, at the commit the user looked at, on sample data; and closes it. */
export const startTry = (url: string, pr: number, head: string) =>
  call<TryState>(url, ROUTES.tryStart, { pr, head }, "POST");
export const stopTry = (url: string) => call<TryState>(url, ROUTES.tryStop, {}, "POST");

export const getAlfred = (url: string) => call<AlfredState>(url, ROUTES.alfred);

const ALFRED_WRITES = ["alfredSend", "alfredRevise", "alfredFile", "alfredCancel"] as const;
export type AlfredWrite = (typeof ALFRED_WRITES)[number];

export function writeAlfred(url: string, write: AlfredWrite, body: object) {
  if (!ALFRED_WRITES.includes(write)) throw new Error(`Alfred has no "${write}"`);
  return call<AlfredState>(url, ROUTES[write], body, "POST");
}
