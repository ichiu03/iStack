// The proxy that keeps the Claude login from a cloud run's agent (engine/src/conductor/cloud-proxy.ts),
// between a client here and a pretend API: what reaches the API, and what never does.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type LoginProxy, loginProxy, PLACEHOLDER } from "../src/conductor/cloud-proxy.ts";

const LOGIN = "made-up-login";
type Seen = Pick<IncomingMessage, "method" | "url" | "headers"> & { body: string };
let seen: Seen[];
let reply: (answer: ServerResponse) => void;
let proxy: LoginProxy;
let closeApi: () => void;

beforeEach(async () => {
  seen = [];
  reply = (answer) => answer.end("{}");
  const api = createServer(async (incoming, answer) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    const { method, url, headers } = incoming;
    seen.push({ method, url, headers, body });
    reply(answer);
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  closeApi = () => {
    api.close();
    api.closeAllConnections();
  };
  proxy = await loginProxy(LOGIN, `http://127.0.0.1:${(api.address() as AddressInfo).port}`);
});

afterEach(() => {
  proxy.close();
  closeApi();
});

const ask = (path: string, { headers = {}, ...init }: RequestInit = {}) =>
  fetch(`${proxy.url}${path}`, {
    method: "POST",
    body: '{"model":"x"}',
    redirect: "manual",
    headers: { authorization: `Bearer ${PLACEHOLDER}`, ...(headers as object) },
    ...init,
  });

it("signs a model request in with the login, and passes the rest on as it is", async () => {
  const headers = { "anthropic-beta": "oauth-1,other-2", "anthropic-version": "2023-06-01" };
  const extra = { "x-api-key": "theirs", "proxy-authorization": "theirs" };
  const answer = await ask("/v1/messages?beta=true", { headers: { ...headers, ...extra } });
  expect({ status: answer.status, text: await answer.text() }).toEqual({ status: 200, text: "{}" });
  expect(seen).toMatchObject([
    { method: "POST", url: "/v1/messages?beta=true", body: '{"model":"x"}', headers },
  ]);
  expect(seen[0]?.headers.authorization).toBe(`Bearer ${LOGIN}`);
  expect(JSON.stringify(seen[0]?.headers)).not.toContain("theirs");
});

it("passes on nothing but model requests", async () => {
  for (const path of ["/v1/files", "/api/oauth/profile", "/v1/messages/../files", "//other/x"])
    expect((await ask(path)).status).toBe(404);
  expect((await ask("/v1/messages", { method: "GET", body: null })).status).toBe(404);
  expect(seen).toEqual([]);
});

it("passes on nothing without the placeholder", async () => {
  for (const authorization of ["", "Bearer other", `Bearer ${LOGIN}`])
    expect((await ask("/v1/messages", { headers: { authorization } })).status).toBe(401);
  expect(seen).toEqual([]);
});

it("hands an answer over as it comes, and a redirect without following it", async () => {
  reply = (answer) => {
    answer.writeHead(200, { "content-type": "text/event-stream" });
    answer.write("first");
  };
  const reader = (await ask("/v1/messages")).body?.getReader();
  expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("first");
  await reader?.cancel();
  reply = (answer) => answer.writeHead(302, { location: `${proxy.url}/elsewhere` }).end();
  expect((await ask("/v1/messages")).status).toBe(302);
  expect(seen).toHaveLength(2);
});

it("says so when the API can't be reached, and is gone once closed", async () => {
  closeApi();
  expect((await ask("/v1/messages")).status).toBe(502);
  proxy.close();
  await expect(ask("/v1/messages")).rejects.toThrow("fetch failed");
});

it("never sends the login to another host", async () => {
  for (const api of [
    "https://example.com",
    "http://api.anthropic.com",
    "https://api.anthropic.com.example.com",
    "http://127.0.0.1.example.com",
    "http://localhost:1",
  ])
    await expect(loginProxy(LOGIN, api)).rejects.toThrow("neither Anthropic's nor this machine's");
});
