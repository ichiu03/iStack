import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startEngine } from "../../engine/src/server.ts";
import { ensureEngine, getSettings, putVoice } from "../src/engine-client.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

async function engineOn(port: number): Promise<void> {
  const settingsFile = join(await mkdtemp(join(tmpdir(), "istack-client-")), "settings");
  servers.push(await startEngine({ port, settingsFile }));
}

describe("ensureEngine", () => {
  it("reuses an engine that is already running and spawns nothing", async () => {
    const port = await freePort();
    await engineOn(port);
    const spawn = vi.fn();
    const engine = await ensureEngine({ port, spawn });
    expect(spawn).not.toHaveBeenCalled();
    expect(engine).toEqual({
      url: `http://127.0.0.1:${port}`,
      pid: process.pid,
      source: "existing",
    });
  });

  it("spawns the engine when none is running and waits until it answers", async () => {
    const port = await freePort();
    const spawn = vi.fn(() => setTimeout(() => engineOn(port), 300));
    const engine = await ensureEngine({ port, spawn });
    expect(spawn).toHaveBeenCalledOnce();
    expect(engine.source).toBe("started");
  });

  it("refuses a port held by something that isn't the engine", async () => {
    const port = await freePort();
    const other = createServer((_req, res) => res.end("hello")).listen(port, "127.0.0.1");
    servers.push(other);
    await new Promise((done) => other.once("listening", done));
    const spawn = vi.fn();
    await expect(ensureEngine({ port, spawn })).rejects.toThrow(/not the iStack engine/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("gives up when a spawned engine never answers", async () => {
    const port = await freePort();
    await expect(ensureEngine({ port, spawn: () => {}, timeoutMs: 500 })).rejects.toThrow(
      /did not start/,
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
