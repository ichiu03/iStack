// A busy app (a loaded machine, a cold start) can stall its event loop while a probe is in flight.
// When the loop wakes, a plain timer fires before the engine's answer, already waiting on the
// socket, is read; the probe must not then call a live engine "not the iStack engine".
import { createServer, type Server } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { ENGINE_NAME, type Health } from "../../engine/src/api.ts";
import { freePort } from "../../test-support/helpers.ts";
import { ensureEngine } from "../src/engine-client.ts";

let server: Server | undefined;
afterEach(() => server?.close());

/** Blocks the event loop, as a busy main process does. */
function stall(ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // busy
  }
}

it("a stall longer than the probe timeout doesn't make a live engine look foreign", async () => {
  const port = await freePort();
  const health: Health = { name: ENGINE_NAME, pid: process.pid, build: "current" };
  server = createServer((_req, res) => res.end(JSON.stringify(health)));
  await new Promise<void>((done) => server?.listen(port, "127.0.0.1", done));

  const options = { port, build: "current", spawn: vi.fn(), stop: vi.fn(), probeTimeoutMs: 200 };
  const connecting = ensureEngine(options); // its first probe is now in flight
  stall(1_000);
  await expect(connecting).resolves.toMatchObject({ source: "existing", pid: process.pid });
  expect(options.spawn).not.toHaveBeenCalled();
});
