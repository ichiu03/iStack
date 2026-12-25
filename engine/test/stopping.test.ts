// An engine told to stop (engine/src/main.ts) ends each connection with the answer it owes on it.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { Agent, type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it } from "vitest";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { engineEnv, runWorld } from "../../test-support/worker-fake.ts";
import { ROUTES } from "../src/api.ts";

let engine: ChildProcess | undefined;
const agent = new Agent({ keepAlive: true, maxSockets: 1 });
afterEach(() => {
  agent.destroy();
  engine?.kill("SIGKILL");
});

/** A real engine told to stop while it is busy: it has the start of a save and waits for the rest. */
async function stoppedWhileBusy() {
  const port = await freePort();
  const env = engineEnv(await runWorld(), port);
  const main = join(import.meta.dirname, "../src/main.ts");
  engine = spawn(process.execPath, [main], { env, stdio: ["ignore", "ignore", "pipe"] });
  const said = text(engine.stderr as Readable);
  const exited = once(engine, "exit");
  await expect.poll(async () => (await engineHealth(port))?.pid, { timeout: 15_000 }).toBeTruthy();

  const headers = { "content-type": "application/json", "transfer-encoding": "chunked" };
  const save = request({
    agent,
    port,
    host: "127.0.0.1",
    method: "PUT",
    path: ROUTES.look,
    headers,
  });
  save.write('{"look":');
  await engineHealth(port); // sent later on a connection of its own, so the save has arrived
  engine.kill("SIGTERM");
  await expect.poll(() => engineHealth(port), { timeout: 10_000 }).toBeNull();
  return { save, exited, said };
}

it("a connection that was busy when the engine was told to stop isn't served again", async () => {
  const { save, exited } = await stoppedWhileBusy();
  const answered = once(save, "response") as Promise<[IncomingMessage]>;
  save.end('"arcade"}');

  const [response] = await answered;
  expect(response.statusCode).toBe(200);
  expect(response.headers.connection).toBe("close");
  response.resume();
  expect((await exited)[0]).toBe(0);
}, 40_000);

it("a request that never gets its answer doesn't keep the engine from ending, and it says which it was", async () => {
  const { save, exited, said } = await stoppedWhileBusy();
  save.on("error", () => {}); // cut off as the engine goes
  expect((await exited)[0]).toBe(0);
  expect(await said).toContain(`waiting any longer for its answers (PUT ${ROUTES.look})`);
}, 60_000);
