// How the app finds, starts and talks to the engine. No Electron imports, so it is unit-tested.
import { readFile } from "node:fs/promises";
import { ENGINE_NAME, type Health, type Settings, type Voice } from "../../engine/src/api.ts";

export interface EngineConnection {
  url: string;
  pid: number;
  /** existing: already running; started: the app spawned it; replaced: an old build was swapped. */
  source: "existing" | "started" | "replaced";
}

export interface EnsureOptions {
  port: number;
  /** The engine build the app ships with; a running engine of another build is replaced. */
  build: string;
  /** Starts the engine process; called only when no current engine answers on the port. */
  spawn: () => void;
  /** Stops an outdated engine by pid. */
  stop: (pid: number) => void;
  /** Where a spawned engine writes its output; its tail explains a failed start. */
  logFile?: string;
  timeoutMs?: number;
  probeTimeoutMs?: number;
}

const POLL_MS = 100;

/**
 * The engine's health; null if nothing listens; "foreign" if something else holds the port,
 * including something that accepts connections but never answers.
 */
async function probe(url: string, timeoutMs: number): Promise<Health | "foreign" | null> {
  let res: Response;
  try {
    res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    return (error as Error).name === "TimeoutError" ? "foreign" : null;
  }
  const body = (await res.json().catch(() => null)) as Partial<Health> | null;
  return body?.name === ENGINE_NAME ? (body as Health) : "foreign";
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

  options.spawn();
  const health = await waitFor(async () => (await check()) ?? undefined, timeoutMs);
  if (!health) {
    const reason = await logTail(options.logFile);
    throw new Error(`The engine did not start on port ${port} within ${timeoutMs} ms${reason}`);
  }
  return { url, pid: health.pid, source: running ? "replaced" : "started" };
}

async function call(url: string, init?: RequestInit): Promise<Settings> {
  const res = await fetch(`${url}/settings`, init);
  if (!res.ok) throw new Error(`Engine answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as Settings;
}

export const getSettings = (url: string) => call(url);

export const putVoice = (url: string, voice: Voice) =>
  call(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ voice }),
  });
