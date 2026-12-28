// The board shows each ticket as it stood at one moment: what happens in the store while a file is read
// for it is on the next board, whole, and never half of it on this one.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SEEDED_AT, seedRun } from "../../test-support/review-seed.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { readBoard } from "../src/conductor/board.ts";
import { routingInput } from "../src/conductor/route.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";

const REPO = "owner/repo";
const RUN = { repo: REPO, number: 7, attempt: 2 };
const WHY = "GitHub said no";

/** What happens while one of the board's files is read, by the file. */
const during = vi.hoisted(() => ({ log: () => {}, registry: () => {} }));
vi.mock("../src/lines.ts", async (real) => {
  const lines = await real<typeof import("../src/lines.ts")>();
  const tail = async (file: string) => {
    during.log();
    return lines.tail(file);
  };
  return { ...lines, tail };
});
vi.mock("../src/registry.ts", async (real) => {
  const registry = await real<typeof import("../src/registry.ts")>();
  const readRunLimits = async (file: string) => {
    during.registry();
    return registry.readRunLimits(file);
  };
  return { ...registry, readRunLimits };
});

let store: TicketStore;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-board-"));
  store = openStore(join(dir, "conductor.db"));
  seedRun(store, { ...RUN, title: "Say what it does" }, dir, { outcome: "failed" });
  const [first] = store.attempts(REPO, RUN.number);
  store.startAttempt({ ...(first as Attempt), attempt: RUN.attempt });
  store.startCloudRun(RUN);
});
afterEach(() => {
  during.log = during.registry = () => {};
  store.close();
  return rm(dir, { recursive: true, force: true });
});

/** GitHub won't run it: its run is dropped, and it waits to start on the Mac (#toMac in run.ts). */
const refuse = () =>
  store.transaction(() => {
    store.refuseCloud(RUN, WHY);
    store.dropRun(RUN);
    store.setState(REPO, RUN.number, "approved", SEEDED_AT);
  });
const shown = async () => {
  const input = await routingInput(REGISTRY, join(dir, "settings"), []);
  return (await readBoard(store, REPO, input, REGISTRY, SEEDED_AT)).tickets[0];
};

it("shows a run GitHub refuses while its log is read where it was, and on the next one gone", async () => {
  during.log = refuse;
  const was = await shown();
  expect(was).toMatchObject({ state: "running", run: { cloud: { state: "waiting" } } });
  expect(was).not.toHaveProperty("not_cloud");
  during.log = () => {};
  expect(await shown()).toMatchObject({ state: "approved", run: null, not_cloud: WHY });
});

it("shows what a ticket became while the registry was read, whole", async () => {
  during.registry = refuse;
  expect(await shown()).toMatchObject({ state: "approved", run: null, not_cloud: WHY });
});
