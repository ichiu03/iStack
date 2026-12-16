import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ENGINE_NAME, type Health, type Settings } from "./api.ts";
import { readVoice, writeVoice } from "./settings.ts";

export interface EngineOptions {
  port: number;
  settingsFile: string;
  /** Reported on /health; see buildId in api.ts. */
  build: string;
}

const HOST = "127.0.0.1";
const LOCAL_NAMES = new Set([HOST, "localhost"]);

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// Only this machine's own names: a web page that rebinds its domain to 127.0.0.1 is refused.
function isLocalHost(req: IncomingMessage): boolean {
  const name = (req.headers.host ?? "").replace(/:\d+$/, "");
  return LOCAL_NAMES.has(name);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

async function putSettings(req: IncomingMessage, res: ServerResponse, file: string) {
  // Browsers can't send application/json cross-origin without a CORS preflight, which we never grant.
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return send(res, 415, { error: "expected application/json" });
  }
  let voice: unknown;
  try {
    voice = JSON.parse(await readBody(req))?.voice;
  } catch {
    return send(res, 400, { error: "body is not JSON" });
  }
  if (voice !== "on" && voice !== "off") {
    return send(res, 400, { error: 'voice must be "on" or "off"' });
  }
  await writeVoice(file, voice);
  send(res, 200, { voice: await readVoice(file) } satisfies Settings);
}

async function route(req: IncomingMessage, res: ServerResponse, options: EngineOptions) {
  if (!isLocalHost(req)) return send(res, 403, { error: "forbidden host" });
  const key = `${req.method} ${req.url}`;
  if (key === "GET /health") {
    const health: Health = { name: ENGINE_NAME, pid: process.pid, build: options.build };
    return send(res, 200, health);
  }
  if (key === "GET /settings") {
    return send(res, 200, { voice: await readVoice(options.settingsFile) } satisfies Settings);
  }
  if (key === "PUT /settings") return putSettings(req, res, options.settingsFile);
  send(res, 404, { error: "not found" });
}

/** Starts the engine on 127.0.0.1 only; resolves once it is listening. */
export async function startEngine(options: EngineOptions): Promise<Server> {
  const server = createServer((req, res) => {
    route(req, res, options).catch((error: Error) => send(res, 500, { error: error.message }));
  });
  server.listen(options.port, HOST);
  await once(server, "listening");
  return server;
}
