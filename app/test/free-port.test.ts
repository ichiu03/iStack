// freePort hands a test a port that the engine binds later. Until then, anything that asks the OS
// for port 0 must not get it: every Electron launch does, twice (Playwright's --inspect=0 and
// --remote-debugging-port=0), and the app then calls the holder "not the iStack engine".
import { createServer, type Server } from "node:net";
import { expect, it } from "vitest";
import { freePort } from "../../test-support/helpers.ts";

const listen = (port: number) =>
  new Promise<Server>((done, fail) => {
    const server = createServer().once("error", fail);
    server.listen(port, "127.0.0.1", () => done(server));
  });

const portOf = (server: Server) => (server.address() as { port: number }).port;

// macOS hands port-0 ports out in turn, so a lap of its 16,384 reaches every one; Linux draws at
// random from about 7,000 (the half of its range kept for SO_REUSEADDR sockets like these), so
// 100,000 draws miss one given port about once in a million runs.
const DRAWS = 100_000;
const BATCH = 100;

it("no port-0 listener gets the port freePort handed out", { timeout: 60_000 }, async () => {
  const port = await freePort();
  const taken: number[] = [];
  for (let drawn = 0; drawn < DRAWS && taken.length === 0; drawn += BATCH) {
    const batch = await Promise.all(Array.from({ length: BATCH }, () => listen(0)));
    taken.push(...batch.map(portOf).filter((got) => got === port));
    await Promise.all(batch.map((server) => new Promise((done) => server.close(done))));
  }
  expect(taken).toEqual([]);
});
