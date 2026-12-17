// Two dispatchers can never both start one ticket: the claim is one BEGIN IMMEDIATE check-and-set.
// Several processes claim the same approved ticket at once, round after round.
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { routeTickets, routingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";

const SRC = join(import.meta.dirname, "..", "src");
const REPO = "owner/repo";
const from = (path: string) => JSON.stringify(join(SRC, path));

// One dispatcher: claims ticket 7 and says whether it started a run.
const CLAIM = `import { claimRun } from ${from("conductor/dispatch.ts")};
import { routingInput } from ${from("conductor/route.ts")};
import { openStore } from ${from("conductor/store.ts")};
import { readRunLimits } from ${from("registry.ts")};
const [file, registry, settings] = process.argv.slice(1);
const store = openStore(file);
const [input, limits] = await Promise.all([routingInput(registry, settings), readRunLimits(registry)]);
try {
  const places = { checkout: "/nowhere", runsDir: "/nowhere" };
  const owner = { pid: process.pid, started: "now" };
  const run = { input, limits, places, owner, author: "owner", trusted: ["owner"] };
  const claim = claimRun(store, { repo: "${REPO}", number: 7 }, run, new Date());
  console.log("attempt" in claim ? "started" : "back");
} catch (error) {
  console.log(error.status === 409 ? "refused" : String(error));
}`;

async function approvedStore(dir: string) {
  const file = join(dir, "conductor.db");
  const settings = join(dir, "settings");
  const store = openStore(file);
  const labels = { type: "docs", risk: "low", size: "S", complexity: "low" };
  const facts = { repo: REPO, number: 7, title: "t", filed_at: "2026-12-01" };
  store.upsert({ ...facts, ...labels, github: "open" }, new Date());
  store.setBody(REPO, 7, "the body");
  routeTickets(store, REPO, await routingInput(REGISTRY, settings), new Date());
  store.approveBody(REPO, 7);
  store.setState(REPO, 7, "approved", new Date());
  store.close();
  return { file, settings };
}

/** Runs one dispatcher in its own process; answers what it said. */
const claimInChild = (file: string, settings: string) =>
  new Promise<string>((resolve, reject) => {
    const args = ["--input-type=module", "-e", CLAIM, file, REGISTRY, settings];
    execFile(process.execPath, args, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    );
  });

describe("claiming one approved ticket from several processes at once", () => {
  it("starts exactly one run, every round", async () => {
    for (let round = 0; round < 6; round++) {
      const dir = mkdtempSync(join(tmpdir(), "istack-test-"));
      const { file, settings } = await approvedStore(dir);
      const dispatchers = 2 + (round % 7);
      const claims = await Promise.all(
        Array.from({ length: dispatchers }, () => claimInChild(file, settings)),
      );
      const said = claims.sort();
      expect(said, `round ${round}`).toEqual([
        ...Array(dispatchers - 1).fill("refused"),
        "started",
      ]);
      const store = openStore(file);
      expect(store.attempts(REPO, 7)).toHaveLength(1);
      expect(store.ticket(REPO, 7)?.state).toBe("running");
      store.close();
    }
  }, 60_000);
});
