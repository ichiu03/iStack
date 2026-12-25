// The lock with one port of its own (`only` in engine/src/try/lock.ts), as another repo's web app gets it, on
// a Mac, where alone it exists: that port opens and answers, and no other does. On many ports, since a rule
// can hold on one and not on the next: a port allowed after a denial of all did.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { freePort } from "../../test-support/helpers.ts";
import { type LockPlaces, lockProfile } from "../src/try/lock.ts";

const run = promisify(execFile);

/** Behind a lock: opens its own port on each address, reaches it, and then tries what isn't its own. */
const TRIES = `
const { connect, createServer } = require("node:net");
const [own, another, room] = process.argv.slice(1).map((word) => +word || word);
const came = (made, good) => new Promise((done) =>
  made.once(good, () => done([made, "ok"])).once("error", (error) => done([null, error.code])));
const opens = async (host, port) => {
  const [server, said] = await came(createServer().listen(port, host), "listening");
  if (server) await new Promise((done) => server.close(done));
  return said;
};
const reaches = async (...to) => {
  const [socket, said] = await came(connect(...to), "connect");
  socket?.destroy();
  return said;
};
(async () => {
  const mine = [];
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) mine.push(await opens(host, own));
  const server = createServer().listen(own, "127.0.0.1");
  await came(server, "listening");
  mine.push(await reaches(own, "127.0.0.1"));
  server.close();
  const file = createServer().listen(room + "/socket");
  mine.push((await came(file, "listening"))[1], await reaches(room + "/socket"));
  file.close();
  const others = [await opens("127.0.0.1", 0), await opens("::", own + 1), await reaches(another, "127.0.0.1")];
  console.log(JSON.stringify({ mine, others }));
})();`;

it.runIf(process.platform === "darwin")(
  "lets an app open and reach its own port, whichever it is, and no other",
  { timeout: 120_000 },
  async () => {
    const other = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
    await once(other, "listening");
    const another = (other.address() as { port: number }).port;
    const room = await mkdtemp(join(await realpath(homedir()), "lock-port-"));
    const places: LockPlaces = { env: process.env, own: [room] };
    const tried = async (port: number, more: Partial<LockPlaces>) => {
      const words = [process.execPath, "-e", TRIES, `${port}`, `${another}`, room];
      const profile = lockProfile({ ...places, ...more });
      const { stdout } = await run("/usr/bin/sandbox-exec", ["-p", profile, ...words]);
      return JSON.parse(stdout) as { mine: string[]; others: string[] };
    };
    const ok = (count: number) => Array.from({ length: count }, () => "ok");
    // So a refusal below means something.
    expect(await tried(await freePort(), { local: true })).toEqual({ mine: ok(7), others: ok(3) });
    for (const port of [25_636, ...(await Promise.all(Array.from({ length: 30 }, freePort)))])
      expect([port, await tried(port, { local: true, only: port })]).toEqual([
        port,
        { mine: ok(7), others: ["EPERM", "EPERM", "EPERM"] },
      ]);
    other.close();
    await rm(room, { recursive: true });
  },
);
