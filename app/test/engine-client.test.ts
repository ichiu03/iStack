import { writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startEngine } from "../../engine/src/server.ts";
import { freePort, tempSettingsFile } from "../../test-support/helpers.ts";
import { type EnsureOptions, ensureEngine, getSettings, putVoice } from "../src/engine-client.ts";

const BUILD = "current-build";
const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function engineOn(port: number, build = BUILD): Promise<Server> {
  const server = await startEngine({ port, settingsFile: await tempSettingsFile(), build });
  servers.push(server);
  return server;
}

async function listening(server: Server, port: number): Promise<void> {
  servers.push(server.listen(port, "127.0.0.1"));
  await new Promise((done) => server.once("listening", done));
}

const options = (port: number, more: Partial<EnsureOptions> = {}): EnsureOptions => ({
  port,
  build: BUILD,
  spawn: vi.fn(),
  stop: vi.fn(),
  ...more,
});

describe("ensureEngine", () => {
  it("reuses a running engine of the same build and spawns nothing", async () => {
    const port = await freePort();
    await engineOn(port);
    const opts = options(port);
    const engine = await ensureEngine(opts);
    expect(opts.spawn).not.toHaveBeenCalled();
    expect(opts.stop).not.toHaveBeenCalled();
    expect(engine).toEqual({
      url: `http://127.0.0.1:${port}`,
      pid: process.pid,
      source: "existing",
    });
  });

  it("spawns the engine when none is running and waits until it answers", async () => {
    const port = await freePort();
    const opts = options(port, { spawn: vi.fn(() => setTimeout(() => engineOn(port), 300)) });
    const engine = await ensureEngine(opts);
    expect(opts.spawn).toHaveBeenCalledOnce();
    expect(engine.source).toBe("started");
  });

  it("replaces an engine left running from another build", async () => {
    const port = await freePort();
    const old = await engineOn(port, "old-build");
    const opts = options(port, {
      stop: vi.fn(() => old.close()),
      spawn: vi.fn(() => setTimeout(() => engineOn(port), 100)),
    });
    const engine = await ensureEngine(opts);
    expect(opts.stop).toHaveBeenCalledWith(process.pid);
    expect(opts.spawn).toHaveBeenCalledOnce();
    expect(engine.source).toBe("replaced");
  });

  it("refuses a port held by something that isn't the engine", async () => {
    const port = await freePort();
    await listening(
      createHttpServer((_req, res) => res.end("hello")),
      port,
    );
    const opts = options(port);
    await expect(ensureEngine(opts)).rejects.toThrow(/not the iStack engine/);
    expect(opts.spawn).not.toHaveBeenCalled();
  });

  it("gives up quickly on a port that accepts connections but never answers", async () => {
    const port = await freePort();
    await listening(
      createTcpServer((socket) => sockets.push(socket)),
      port,
    );
    const opts = options(port, { probeTimeoutMs: 200 });
    await expect(ensureEngine(opts)).rejects.toThrow(/not the iStack engine/);
    expect(opts.spawn).not.toHaveBeenCalled();
  });

  it("gives up when a spawned engine never answers, quoting the engine's log", async () => {
    const port = await freePort();
    const logFile = await tempSettingsFile();
    const spawn = vi.fn(() => writeFile(logFile, "starting\nError: listen EACCES 127.0.0.1\n"));
    await expect(ensureEngine(options(port, { spawn, logFile, timeoutMs: 500 }))).rejects.toThrow(
      /did not start[\s\S]*EACCES/,
    );
  });
});

describe("settings calls", () => {
  it("reads and saves voice mode through the engine", async () => {
    const port = await freePort();
    await engineOn(port);
    const url = `http://127.0.0.1:${port}`;
    expect(await getSettings(url)).toEqual({ voice: "unset" });
    expect(await putVoice(url, "on")).toEqual({ voice: "on" });
    expect(await getSettings(url)).toEqual({ voice: "on" });
  });
});
