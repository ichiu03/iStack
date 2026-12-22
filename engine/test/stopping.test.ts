// An engine told to stop (engine/src/main.ts) ends each connection with the answer it owes on it.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { Agent, type IncomingMessage, request } from "node:http";
import { join } from "node:path";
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

it("a connection that was busy when the engine was told to stop isn't served again", async () => {
  const port = await freePort();
  const env = engineEnv(await runWorld(), port);
  const main = join(import.meta.dirname, "../src/main.ts");
  engine = spawn(process.execPath, [main], { env, stdio: "ignore" });
  const exited = once(engine, "exit");
  await expect.poll(async () => (await engineHealth(port))?.pid, { timeout: 15_000 }).toBeTruthy();

  // Busy: the engine has the start of a save and waits for the rest.
  const headers = { "content-type": "application/json", "transfer-encoding": "chunked" };
  const save = request({
    agent,
    port,
    host: "127.0.0.1",
    method: "PUT",
    path: ROUTES.look,
    headers,
  });
  const answered = once(save, "response") as Promise<[IncomingMessage]>;
  save.write('{"look":');
  await engineHealth(port); // sent later on a connection of its own, so the save has arrived
  engine.kill("SIGTERM");
  await expect.poll(() => engineHealth(port), { timeout: 10_000 }).toBeNull();
  save.end('"arcade"}');

  const [response] = await answered;
  expect(response.statusCode).toBe(200);
  expect(response.headers.connection).toBe("close");
  response.resume();
  expect((await exited)[0]).toBe(0);
}, 40_000);
