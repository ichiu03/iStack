// Helpers shared by the unit and e2e tests. Each test gets its own port and settings file, so
// the real ~/.istack is never touched.
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Health } from "../engine/src/api.ts";

export async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as { port: number };
  await new Promise((done) => probe.close(done));
  return port;
}

/** A settings file path in a fresh temp folder; the file itself doesn't exist yet. */
export async function tempSettingsFile(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "istack-test-")), "settings");
}

/** The engine's health on this port, or null when nothing answers. */
export async function engineHealth(port: number): Promise<Health | null> {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as Health;
  } catch {
    return null;
  }
}
