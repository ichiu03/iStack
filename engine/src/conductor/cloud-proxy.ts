// Keeps the Claude login away from a cloud run's agent (cloud-job.ts). The job's script holds the
// login; Claude Code, which runs as another user, gets a placeholder and this proxy's address
// (`ANTHROPIC_BASE_URL`). The proxy passes on model requests only, to one host only, with the real
// login in place of the placeholder. So nothing the agent's user can read ever holds the login;
// what that user can still do is ask the model, while the run lasts.
//
// Supported by Claude Code: with only the base URL set, a plan login stays the active one, and a
// gateway must pass on `Authorization` and `anthropic-beta` as they are
// (https://code.claude.com/docs/en/llm-gateway, "Subscriptions and gateways"); a proxy that adds
// the login is the pattern https://code.claude.com/docs/en/agent-sdk/secure-deployment recommends.
import { createServer, type IncomingHttpHeaders, request as plain } from "node:http";
import { request as secure } from "node:https";
import type { AddressInfo } from "node:net";

const ANTHROPIC = "https://api.anthropic.com";
/** What Claude Code signs in with instead: no secret, and shaped like none. */
export const PLACEHOLDER = "istack-cloud-placeholder";

/** What Claude Code can't work without. The rest of the API (files, account) isn't for an agent. */
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"];

/** About one connection, not the request, or set again here. */
const DROPPED = [
  "authorization",
  "connection",
  "host",
  "keep-alive",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-api-key",
];

/** In an answer, what says whose the login is (`anthropic-organization-id`) or could sign one in. */
const WHOSE = /cookie|organi[sz]ation|account|workspace|user|email/;
/** Far more than Claude Code opens. Each takes two of the job's open files, which it needs itself. */
const CONNECTIONS = 64;

const kept = (headers: IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !DROPPED.includes(name)));
const keptOfAnswer = (headers: IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(kept(headers)).filter(([name]) => !WHOSE.test(name)));

/**
 * Where requests go: Anthropic, or, for a test, a pretend API on this machine. Nothing else, so no
 * setting can send the login to another host.
 */
function upstream(api = ANTHROPIC): URL {
  const url = new URL(api);
  if (url.origin !== ANTHROPIC && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) {
    throw new Error("the model's address is neither Anthropic's nor this machine's");
  }
  return url;
}

export interface LoginProxy {
  url: string;
  close(): void;
}

/** Starts the proxy on a free port of 127.0.0.1, signing requests in with `login`. */
export async function loginProxy(login: string, api?: string): Promise<LoginProxy> {
  const to = upstream(api);
  const send = to.protocol === "https:" ? secure : plain;
  const server = createServer((incoming, answer) => {
    const refuse = (status: number) => answer.writeHead(status).end();
    const [path = ""] = (incoming.url ?? "").split("?");
    if (incoming.method !== "POST" || !PATHS.includes(path)) return refuse(404);
    if (incoming.headers.authorization !== `Bearer ${PLACEHOLDER}`) return refuse(401);
    const headers = { ...kept(incoming.headers), authorization: `Bearer ${login}` };
    const options = { method: "POST", path: incoming.url, headers };
    try {
      const outgoing = send(to, options, (reply) => {
        answer.writeHead(reply.statusCode ?? 502, keptOfAnswer(reply.headers));
        reply.pipe(answer);
        reply.once("error", () => answer.destroy());
      });
      outgoing.once("error", () => (answer.headersSent ? answer.destroy() : refuse(502)));
      answer.once("close", () => outgoing.destroy()); // the agent gave up, or it is all sent
      return incoming.pipe(outgoing);
    } catch {
      return refuse(502); // a header Node won't send
    }
  });
  server.maxConnections = CONNECTIONS;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
