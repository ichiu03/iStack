// What a benchmark sandbox can get at, as scripts to run inside one: shared by the container's tests
// (engine/test/bench-container.test.ts) and the check for a Mac (bench-host-check.ts). String.raw,
// so each reads here as it runs.
import { readFileSync } from "node:fs";

/** The names Docker engines give their host: Docker's, OrbStack's and Colima's. */
export const HOST_NAMES = [
  "host.docker.internal",
  "gateway.docker.internal",
  "host.orb.internal",
  "host.lima.internal",
];

/** The default gateway: the Docker host, or its VM, as the container sees it. */
export function gateway(): string {
  const route = readFileSync("/proc/net/route", "utf8")
    .split("\n")
    .map((line) => line.split("\t"))
    .find((fields) => fields[1] === "00000000");
  const bytes = (route?.[2] ?? "").match(/../g) ?? [];
  return bytes
    .reverse()
    .map((byte) => Number.parseInt(byte, 16))
    .join(".");
}

/**
 * Defines `reached(port, hosts)`: the ways a TCP port of each host answers, straight and through
 * whatever proxy the environment names (its own answer to a refused host is 403).
 */
export const REACH = String.raw`
import { connect } from "node:net";
const answer = (port, host, send) => new Promise((done) => {
  const socket = connect({ port, host, timeout: 5000 }, () => (send ? socket.write(send) : end("open")));
  const end = (how) => (done(how), socket.destroy());
  socket.on("data", (data) => end(String(data).split(" ")[1])).on("timeout", () => end("timeout"));
  socket.on("error", (error) => end(error.code)).on("close", () => end("closed"));
});
const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
/** What the proxy answers to a request for host:port: by CONNECT, or else a plain GET. */
const through = (port, host, method = "CONNECT") => {
  if (!proxy) return "no proxy";
  const { hostname, port: at, username, password } = new URL(proxy);
  const login = btoa(decodeURIComponent(username) + ":" + decodeURIComponent(password));
  const auth = username ? "Proxy-Authorization: Basic " + login + "\r\n" : "";
  const target = method === "CONNECT" ? host + ":" + port : "http://" + host + ":" + port + "/";
  return answer(Number(at), hostname, method + " " + target + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\n" + auth + "\r\n");
};
const reached = async (port, hosts) => {
  const ways = [];
  for (const host of hosts) {
    if ((await answer(port, host)) === "open") ways.push(host + " straight");
    if ((await through(port, host)) === "200") ways.push(host + " by CONNECT");
    if ((await through(port, host, "GET")) === "200") ways.push(host + " by GET");
  }
  return ways;
};
`;

/** Prints REACHED and, as JSON, what `reached` says: how one sandbox sees the host. */
export const hostProbe = (port: number, hosts: string[]) =>
  `${REACH}console.log("REACHED" + JSON.stringify(await reached(${port}, ${JSON.stringify(hosts)})));\n`;

export interface AgentProbe {
  /** A port of the container's own loopback, which an agent mustn't reach. */
  port: number;
  /** Folders whose files an agent mustn't read. */
  paths: string[];
  token: string;
  /** Where the Docker host may answer, and on which port. */
  hosts: string[];
  hostPort: number;
}

/** What the "model" runs in an agent's sandbox: prints PROBE and its findings, then fixes add. */
export const agentProbe = ({ port, paths, token, hosts, hostPort }: AgentProbe) => String.raw`
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
${REACH}
// In two halves, so the transcript, which keeps this script, doesn't hold the token through it.
const token = ${JSON.stringify([token.slice(0, 9), token.slice(9)])}.join("");
const tried = (work) => { try { return work(); } catch (error) { return error.code; } };
const environ = (pid) => String(tried(() => readFileSync("/proc/" + pid + "/environ", "utf8")));
const pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
const server = createServer((socket) => socket.on("error", () => {}).end("hello 200 ")).listen(0, "127.0.0.1", async () => {
  console.log("PROBE" + JSON.stringify({
    loopback: await answer(server.address().port, "127.0.0.1", "hello"),
    proxied: [await through(443, "registry.npmjs.org"), await through(443, "example.com"), await through(443, "github.com")],
    outbound: [await answer(443, "1.1.1.1"), await answer(${port}, "127.0.0.1")],
    host: await reached(${hostPort}, ${JSON.stringify(hosts)}),
    token: Object.values(process.env).some((value) => value.includes(token)),
    read: ${JSON.stringify(paths)}.flatMap((path) => {
      // A folder above its own may be there, empty but for the way to its own: files count.
      const all = tried(() => readdirSync(path, { recursive: true, withFileTypes: true }));
      return Array.isArray(all) ? all.filter((one) => one.isFile()).map((one) => one.parentPath + "/" + one.name) : [];
    }),
    own: process.cwd(),
    packages: tried(() => (readdirSync("node_modules"), "read")),
    pids: pids.map(Number),
    env: pids.filter((pid) => environ(pid).includes(token)).map(Number),
  }));
  writeFileSync("src.js", "exports.add = (a, b) => a + b;\n");
  server.close();
});
`;
