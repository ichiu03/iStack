// Helpers shared by the unit and e2e tests. Each test gets its own port and settings file, so
// the real ~/.istack is never touched.
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Health } from "../engine/src/api.ts";

// Below every OS's ephemeral range (Linux's starts at 32768, macOS's and Windows' at 49152), which
// is where the OS picks a port for anything that binds port 0.
const FIRST_PORT = 20_000;
const LAST_PORT = 32_767;

/**
 * A port nothing listens on, for an engine the test starts later. It comes from outside the
 * ephemeral range: between this check and the engine binding it, every Electron launch binds
 * port 0 twice (Playwright's --inspect=0 and --remote-debugging-port=0), and an ephemeral port
 * could go to one of those, which the app then reports as "not the iStack engine".
 */
export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = FIRST_PORT + Math.floor(Math.random() * (LAST_PORT - FIRST_PORT + 1));
    const probe = createServer();
    const free = await new Promise<boolean>((done) => {
      probe.once("error", () => done(false));
      probe.listen(port, "127.0.0.1", () => done(true));
    });
    if (free) {
      await new Promise((done) => probe.close(done));
      return port;
    }
  }
  throw new Error(`No free port between ${FIRST_PORT} and ${LAST_PORT}`);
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
