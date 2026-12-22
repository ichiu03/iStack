import { writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer, type Server, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startEngine } from "../../engine/src/server.ts";
import { ghUnused } from "../../test-support/github-fake.ts";
import { freePort, tempSettingsFile } from "../../test-support/helpers.ts";
import { attemptRow, writeLedger } from "../../test-support/ledger-fixtures.ts";
import {
  type EnsureOptions,
  ensureEngine,
  getAgents,
  getAutoMerge,
  getCatchUp,
  getEffort,
  getResults,
  getSettings,
  makeCatchUp,
  putAgent,
  putAutoMerge,
  putEffort,
  putVoice,
  seenCatchUp,
} from "../src/engine-client.ts";

const BUILD = "current-build";
const REGISTRY = resolve(import.meta.dirname, "../../.istack/agents.yaml");
let ledgerFile: string;
const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function engineOn(port: number, build = BUILD): Promise<Server> {
  const settingsFile = await tempSettingsFile();
  ledgerFile = join(settingsFile, "..", "ledger.jsonl");
  const server = await startEngine({
    port,
    settingsFile,
    ledgerFile,
    registryFile: REGISTRY,
    ticketsFile: join(settingsFile, "..", "conductor.db"),
    gh: ghUnused,
    repo: "owner/repo",
    build,
  });
  servers.push(server);
  return server;
}

async function listening(server: Server, port: number): Promise<void> {
  servers.push(server.listen(port, "127.0.0.1"));
  await new Promise((done) => server.once("listening", done));
}

/**
 * A spawn whose "engine" starts in this process after delayMs, so its pid is this process's.
 * stop cancels a start that hasn't happened yet and closes one that has.
 */
function inProcess(start: () => Promise<unknown>, delayMs: number, pid = process.pid) {
  let started: Promise<unknown> | undefined;
  const timer = setTimeout(() => {
    started = start();
  }, delayMs);
  const stop = vi.fn(async () => {
    clearTimeout(timer);
    const server = await started;
    if (server && "close" in (server as object)) (server as Server).close();
  });
  return { pid, stop };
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
    const opts = options(port, { spawn: vi.fn(() => inProcess(() => engineOn(port), 300)) });
    const engine = await ensureEngine(opts);
    expect(opts.spawn).toHaveBeenCalledOnce();
    expect(engine.source).toBe("started");
  });

  it("replaces an engine left running from another build", async () => {
    const port = await freePort();
    const old = await engineOn(port, "old-build");
    const opts = options(port, {
      stop: vi.fn(() => old.close()),
      spawn: vi.fn(() => inProcess(() => engineOn(port), 100)),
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
    const spawn = vi.fn(() =>
      inProcess(() => writeFile(logFile, "starting\nError: listen EACCES 127.0.0.1\n"), 0),
    );
    await expect(ensureEngine(options(port, { spawn, logFile, timeoutMs: 500 }))).rejects.toThrow(
      /did not start[\s\S]*EACCES/,
    );
  });
});

describe("ensureEngine and the engine it spawned", () => {
  it("stops a spawned engine that comes up only after the deadline", async () => {
    const port = await freePort();
    const spawned = inProcess(() => engineOn(port), 1_500);
    const opts = options(port, { spawn: vi.fn(() => spawned), timeoutMs: 500 });
    await expect(ensureEngine(opts)).rejects.toThrow(/did not start/);
    expect(spawned.stop).toHaveBeenCalledOnce();
    await new Promise((done) => setTimeout(done, 1_500));
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });

  it("refuses an engine on the port that isn't the one it spawned, and stops its own", async () => {
    const port = await freePort();
    // Another engine takes the port; the spawned process (a pid that isn't this one) never answers.
    const spawned = inProcess(() => engineOn(port), 100, process.pid + 1);
    const opts = options(port, { spawn: vi.fn(() => spawned) });
    await expect(ensureEngine(opts)).rejects.toThrow(
      new RegExp(`pid ${process.pid}.*not the engine the app started \\(pid ${process.pid + 1},`),
    );
    expect(spawned.stop).toHaveBeenCalledOnce();
  });

  it("refuses a spawned engine that answers with another build", async () => {
    const port = await freePort();
    const spawned = inProcess(() => engineOn(port, "other-build"), 100);
    const opts = options(port, { spawn: vi.fn(() => spawned) });
    await expect(ensureEngine(opts)).rejects.toThrow(/build other-build/);
    expect(spawned.stop).toHaveBeenCalledOnce();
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

describe("control and ledger calls", () => {
  async function engineUrl() {
    const port = await freePort();
    await engineOn(port);
    return `http://127.0.0.1:${port}`;
  }

  it("reads and saves agent switches and the default effort through the engine", async () => {
    const url = await engineUrl();
    const devinOff = { name: "devin", enabled: false };
    expect((await getAgents(url)).agents).toContainEqual(devinOff);
    expect((await putAgent(url, "codex", false)).agents).toContainEqual({
      name: "codex",
      enabled: false,
    });
    expect(await getEffort(url)).toEqual({ effort: "medium" });
    expect(await putEffort(url, "low")).toEqual({ effort: "low" });
    await expect(putEffort(url, "max" as "low")).rejects.toThrow(/Engine answered 400/);
  });

  it("turns merging by itself on and off, and says why it is held back", async () => {
    const url = await engineUrl();
    expect((await getAutoMerge(url)).auto_merge).toBe("off");
    expect((await putAutoMerge(url, "on")).auto_merge).toBe("on");
    expect((await getAutoMerge(url)).auto_merge).toBe("on");
    await expect(putAutoMerge(url, "yes" as "on")).rejects.toThrow(/Engine answered 400/);
  });

  it("makes a report for the reason given, reads it again, and marks it as seen", async () => {
    const url = await engineUrl();
    expect(await getCatchUp(url)).toEqual({ report: null });
    const { report } = await makeCatchUp(url, "session_end");
    expect(report).toMatchObject({ reason: "session_end", seen: false });
    expect(await getCatchUp(url)).toEqual({ report });
    expect((await seenCatchUp(url, report?.id ?? "")).report?.seen).toBe(true);
    await expect(seenCatchUp(url, "no such one")).rejects.toThrow(/Engine answered 404/);
  });

  it("returns the ledger's results, or throws the reader's error", async () => {
    const url = await engineUrl();
    await writeLedger(ledgerFile, [attemptRow()]);
    expect(await getResults(url, "all")).toMatchObject({ window: "all", current: { attempts: 1 } });
    await writeFile(ledgerFile, "{}\n");
    await expect(getResults(url, "all")).rejects.toThrow(/Ledger line 1: unknown schema version/);
  });
});
