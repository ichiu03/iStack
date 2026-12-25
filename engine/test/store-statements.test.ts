// The ticket store is opened for each look and each write, so what an opening costs is most of what an engine
// that looks often does (engine/src/conductor/lazy-statements.ts). SQLite reading a statement is that cost.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { inStore } from "../src/conductor/store.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const NOW = new Date("2026-12-25T12:00:00Z");
const TICKET = {
  ...{ repo: FAKE_REPO, number: 7, title: "One", github: "open" as const },
  ...{ type: null, risk: null, size: null, complexity: null, filed_at: NOW.toISOString() },
};

it("reads all its statements once, and from then on only those it uses", async () => {
  const file = join(await tempDir(), "conductor.db");
  const { mock } = vi.spyOn(DatabaseSync.prototype, "prepare");
  const readBy = <T>(work: Parameters<typeof inStore<T>>[1]) => {
    const before = mock.calls.length;
    return { came: inStore(file, work), read: mock.calls.length - before };
  };
  const first = readBy((store) => store.upsert(TICKET, NOW));
  expect(first).toMatchObject({ came: "added" });
  const again = readBy((store) => [store.ticket(FAKE_REPO, 7), store.ticket(FAKE_REPO, 8)]);
  expect(again.came).toMatchObject([{ number: 7, title: "One", state: "new" }, undefined]);
  expect(again.read).toBeLessThan(5);
  // So the first is where a statement that doesn't fit the tables is found, and not some later work.
  expect(first.read).toBeGreaterThan(100);
  const other = join(await tempDir(), "conductor.db");
  inStore(other, () => {});
  const db = new DatabaseSync(other);
  db.exec("ALTER TABLE routes RENAME COLUMN reason TO because");
  const copy = `${other}.copy`;
  db.exec(`VACUUM INTO '${copy}'`);
  db.close();
  expect(() => inStore(copy, () => {})).toThrow("no column named reason");
});
