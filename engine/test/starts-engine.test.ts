// C8 in real engines (engine/src/main.ts): an approval that starts the work outlives the engine it
// was given to, the next one starts it, and two engines on one store start it once.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { issue, world, writeWorld } from "../../test-support/github-fake.ts";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import * as fake from "../../test-support/worker-fake.ts";
import { UNDO_MS } from "../src/api.ts";
import { approve, waitingOn } from "../src/conductor/approval.ts";
import { routeTickets, routingInput } from "../src/conductor/route.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";
import { readRepo } from "../src/registry.ts";

let w: fake.RunWorld;
const engines: ChildProcess[] = [];

afterEach(async () => {
  for (const engine of engines.splice(0)) engine.kill("SIGKILL");
  for (const pid of await w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
});

/** An engine of its own on the world's store; resolves once it answers. */
async function engineOn(port: number): Promise<ChildProcess> {
  const main = join(import.meta.dirname, "..", "src", "main.ts");
  const engine = spawn(process.execPath, [main], { env: fake.engineEnv(w, port), stdio: "ignore" });
  engines.push(engine);
  const health = expect.poll(() => engineHealth(port), { timeout: 15_000 });
  await health.toMatchObject({ pid: engine.pid });
  return engine;
}

it("a new engine starts what was approved under the last one, once, beside another", async () => {
  w = await fake.runWorld();
  const repo = await readRepo(fake.REGISTRY);
  const issues = [7, 8].map((number) => issue(number, fake.DOCS_TICKET));
  const worldFile = join(w.dir, "world.json");
  await writeWorld(worldFile, ...issues);
  await fake.fakeRunGhBin(w.bin, worldFile, w.prsFile, repo);
  await w.plan({ 7: ["slow"], 8: ["slow"] });
  const input = await routingInput(fake.REGISTRY, join(w.dir, "settings"));
  const inStore = <T>(work: (store: TicketStore) => T) =>
    storeAt(join(w.dir, "conductor.db"), work);
  /** Approves a ticket to start, as an engine would have at `at`. */
  const approveAt = (number: number, at: Date) =>
    inStore((store) => {
      const ticket = store.routedTicket(repo, number);
      if (!ticket) throw new Error(`no ticket #${number}`);
      const { version } = waitingOn(store, ticket, input);
      approve(store, { repo, number }, version, input, at, true);
    });
  const gh = fake.fakeRunGh(() => world(...issues), w.prsFile, [], repo);
  const store = openStore(join(w.dir, "conductor.db"));
  await syncTickets(store, gh, repo, new Date());
  routeTickets(store, repo, input, new Date());
  store.close();
  approveAt(7, new Date(Date.now() - UNDO_MS));
  approveAt(8, new Date(Date.now() + 3_600_000)); // its undo time isn't up in this test

  const runs = () => inStore((store) => store.attempts(repo, 7).map((one) => one.outcome));
  await Promise.all([engineOn(await freePort()), engineOn(await freePort())]);
  await expect.poll(runs, { timeout: 15_000 }).toEqual(["running"]);
  await expect.poll(async () => (await w.pids()).length, { timeout: 15_000 }).toBe(2);
  expect(runs()).toEqual(["running"]);
  const waiting = inStore((store) => store.ticket(repo, 8)?.state);
  expect(waiting).toBe("approved");

  // A clean stop cancels no start that hasn't gone yet.
  const [first] = engines as [ChildProcess];
  const exited = new Promise((done) => first.once("exit", done));
  first.kill("SIGTERM");
  await exited;
  expect(inStore((store) => store.start(repo, 8))).toBeDefined();
}, 60_000);
