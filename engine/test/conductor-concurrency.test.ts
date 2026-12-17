import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { openStore } from "../src/conductor/store.ts";

const STORE = join(import.meta.dirname, "..", "src", "conductor", "store.ts");
const OPEN = `import { openStore } from ${JSON.stringify(STORE)}; openStore(process.argv[1]).close();`;

const openInChild = (file: string) =>
  promisify(execFile)(process.execPath, ["--input-type=module", "-e", OPEN, file]);

describe("opening a fresh store from several processes at once", () => {
  it("never fails, and leaves one migrated store", async () => {
    for (let round = 0; round < 5; round++) {
      const file = join(await mkdtemp(join(tmpdir(), "istack-test-")), "conductor.db");
      const opens = await Promise.allSettled(Array.from({ length: 8 }, () => openInChild(file)));
      const errors = opens.flatMap((one) =>
        one.status === "rejected" ? [String(one.reason)] : [],
      );
      expect(errors, `round ${round}`).toEqual([]);
      const store = openStore(file);
      expect(store.tickets()).toEqual([]);
      store.close();
    }
  }, 60_000);
});

// Holds a write lock on a store still in the default journal mode for a moment, then lets go. Its
// COMMIT must wait out the opener's brief read of the file, or under load it fails as locked.
const HOLD = `import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1], { timeout: 10_000 });
db.exec("BEGIN IMMEDIATE");
console.log("locked");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
db.exec("COMMIT");`;

describe("switching a fresh store to WAL", () => {
  // SQLite fails this switch at once, without waiting, while another connection is writing.
  it("waits out another process's write lock instead of failing", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "istack-test-")), "conductor.db");
    const holder = spawn(process.execPath, ["--input-type=module", "-e", HOLD, file]);
    await once(holder.stdout, "data");
    const exited = once(holder, "exit");
    expect(() => openStore(file).close()).not.toThrow();
    expect((await exited)[0]).toBe(0);
  });
});
