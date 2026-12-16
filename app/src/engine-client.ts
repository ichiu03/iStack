// How the app finds, starts and talks to the engine. No Electron imports, so it is unit-tested.
import { ENGINE_NAME, type Health, type Settings, type Voice } from "../../engine/src/api.ts";

export interface EngineConnection {
  url: string;
  pid: number;
  /** "existing": an engine was already running; "started": the app spawned it. */
  source: "existing" | "started";
}

export interface EnsureOptions {
  port: number;
  /** Starts the engine process; called only when nothing answers on the port. */
  spawn: () => void;
  timeoutMs?: number;
}

const POLL_MS = 100;

/** The engine's health, null if nothing listens, or "foreign" if something else holds the port. */
async function probe(url: string): Promise<Health | "foreign" | null> {
  let res: Response;
  try {
    res = await fetch(`${url}/health`);
  } catch {
    return null;
  }
  const body = (await res.json().catch(() => null)) as Partial<Health> | null;
  return body?.name === ENGINE_NAME ? (body as Health) : "foreign";
}

export async function ensureEngine({
  port,
  spawn,
  timeoutMs = 10_000,
}: EnsureOptions): Promise<EngineConnection> {
  const url = `http://127.0.0.1:${port}`;
  const foreign = new Error(`Port ${port} is in use by something that is not the iStack engine`);
  const first = await probe(url);
  if (first === "foreign") throw foreign;
  if (first) return { url, pid: first.pid, source: "existing" };

  spawn();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, POLL_MS));
    const health = await probe(url);
    if (health === "foreign") throw foreign;
    if (health) return { url, pid: health.pid, source: "started" };
  }
  throw new Error(`The engine did not start on port ${port} within ${timeoutMs} ms`);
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
