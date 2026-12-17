import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type FakeIssue,
  type FakeWorld,
  fakeGh,
  issue,
  world,
} from "../../test-support/github-fake.ts";
import { openStore, storePath, type TicketStore } from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";

const T0 = new Date("2026-12-16T10:00:00.000Z");
const T1 = new Date("2026-12-16T11:00:00.000Z");
const T2 = new Date("2026-12-16T12:00:00.000Z");
const TRIAGE = ["status:triage", "type:feature", "risk:medium", "size:M"];

let file: string;
let store: TicketStore;
let github: FakeWorld;
const sync = (now: Date, gh = fakeGh(() => github)) => syncTickets(store, gh, now);

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), "istack-test-")), "conductor.db");
  store = openStore(file);
  github = world(issue(4, TRIAGE));
});
afterEach(() => store.close());

describe("storePath", () => {
  it("is ISTACK_DB when set, else conductor.db in ~/.istack", () => {
    expect(storePath({ ISTACK_DB: "/x/t.db" })).toBe("/x/t.db");
    expect(storePath({})).toBe(join(homedir(), ".istack", "conductor.db"));
  });
});

describe("syncTickets", () => {
  it("adds open triage issues with their labels, in state new", async () => {
    github = world(issue(4, TRIAGE, { title: "Add a thing" }), issue(5, ["status:triage"]));
    const result = await sync(T0);
    expect(result.added).toEqual([4, 5]);
    expect(result.updated).toEqual([]);
    expect(store.tickets()).toEqual([
      {
        number: 4,
        title: "Add a thing",
        type: "feature",
        risk: "medium",
        size: "M",
        state: "new",
        github: "open",
        filed_at: "2026-12-01T00:00:00Z",
        created_at: T0.toISOString(),
        updated_at: T0.toISOString(),
      },
      expect.objectContaining({ number: 5, type: null, risk: null, size: null, state: "new" }),
    ]);
  });

  it("changes nothing on a second sync, not even timestamps", async () => {
    await sync(T0);
    const before = store.tickets();
    const again = await sync(T1);
    expect(again).toEqual({ added: [], updated: [], tickets: before });
  });

  it("updates a changed title or label and its updated_at, keeping created_at", async () => {
    await sync(T0);
    github = world(issue(4, [...TRIAGE.slice(0, 2), "risk:high", "size:M"], { title: "New" }));
    const result = await sync(T1);
    expect(result.updated).toEqual([4]);
    expect(store.ticket(4)).toMatchObject({
      title: "New",
      risk: "high",
      created_at: T0.toISOString(),
      updated_at: T1.toISOString(),
    });
  });

  it("marks a closed issue closed and keeps its row", async () => {
    await sync(T0);
    github.set(4, { ...(github.get(4) as FakeIssue), state: "CLOSED" });
    const result = await sync(T1);
    expect(result.updated).toEqual([4]);
    expect(store.ticket(4)).toMatchObject({ github: "closed", state: "new" });
  });

  it("marks an issue that lost status:triage unlabelled and keeps its row", async () => {
    await sync(T0);
    github.set(4, issue(4, TRIAGE.slice(1)));
    await sync(T1);
    expect(store.ticket(4)).toMatchObject({ github: "unlabelled", type: "feature" });
  });

  it("marks a reopened or relabelled issue open again", async () => {
    await sync(T0);
    github.set(4, issue(4, TRIAGE.slice(1)));
    await sync(T1);
    github.set(4, issue(4, TRIAGE));
    await sync(T2);
    expect(store.ticket(4)).toMatchObject({ github: "open", updated_at: T2.toISOString() });
  });

  it("asks GitHub about a gone ticket once, not on every later sync", async () => {
    await sync(T0);
    github.set(4, { ...(github.get(4) as FakeIssue), state: "CLOSED" });
    await sync(T1);
    const calls: string[][] = [];
    await sync(
      T2,
      fakeGh(() => github, calls),
    );
    expect(calls.map((args) => args[1])).toEqual(["list"]);
  });

  it("leaves the store unchanged when gh fails", async () => {
    await sync(T0);
    const before = store.tickets();
    const broken = async () => {
      throw new Error("gh: not logged in");
    };
    await expect(sync(T1, broken)).rejects.toThrow("not logged in");
    expect(store.tickets()).toEqual(before);
  });

  it("refuses a list as long as its limit, rather than miss issues", async () => {
    github = world(...Array.from({ length: 1000 }, (_, i) => issue(i + 1, TRIAGE)));
    await expect(sync(T0)).rejects.toThrow("1000");
    expect(store.tickets()).toEqual([]);
  });
});

describe("ticket state", () => {
  it("moves along an allowed transition and stamps updated_at", async () => {
    await syncTickets(
      store,
      fakeGh(() => world(issue(4, TRIAGE))),
      T0,
    );
    expect(store.setState(4, "awaiting_approval", T1)).toMatchObject({
      state: "awaiting_approval",
      updated_at: T1.toISOString(),
    });
  });

  it("refuses a transition the state machine doesn't allow, changing nothing", async () => {
    await syncTickets(
      store,
      fakeGh(() => world(issue(4, TRIAGE))),
      T0,
    );
    expect(() => store.setState(4, "merged", T1)).toThrow("new → merged");
    expect(() => store.setState(9, "awaiting_approval", T1)).toThrow("no ticket #9");
    expect(store.ticket(4)?.state).toBe("new");
  });

  it("survives closing and reopening the store, and a sync that updates the ticket", async () => {
    await sync(T0);
    store.setState(4, "awaiting_approval", T1);
    store.close();
    store = openStore(file);
    github = world(issue(4, TRIAGE, { title: "Renamed" }));
    expect((await sync(T2)).updated).toEqual([4]);
    expect(store.ticket(4)).toMatchObject({
      title: "Renamed",
      state: "awaiting_approval",
      created_at: T0.toISOString(),
    });
  });

  it("refuses a store written by a newer schema", () => {
    store.close();
    const raw = new DatabaseSync(file);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    expect(() => openStore(file)).toThrow("schema version 99");
    store = openStore(":memory:");
  });
});

// A small seeded generator, so a failure names the seed that reproduces it. No dependency.
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
}

function randomWorld(next: () => number) {
  const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)];
  const issues: FakeIssue[] = [];
  // Every issue exists in every world, as on GitHub; only its labels, state and title vary.
  for (let number = 1; number <= 12; number++) {
    const labels = ["type:feature", "type:bugfix", "risk:low", "risk:high", "size:S", "size:M"]
      .filter(() => next() < 0.3)
      .concat(next() < 0.7 ? ["status:triage"] : []);
    const state = next() < 0.8 ? "OPEN" : "CLOSED";
    issues.push(issue(number, labels, { state, title: pick(["A", "B", "C"]) }));
  }
  return world(...issues);
}

describe("sync idempotency (property)", () => {
  it("syncing any list of issues twice equals syncing it once, and never deletes", async () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = random(seed);
      const local = openStore(":memory:");
      const before = randomWorld(next);
      const after = randomWorld(next);
      await syncTickets(
        local,
        fakeGh(() => before),
        T0,
      );
      const known = local.tickets().map((t) => t.number);
      const once = await syncTickets(
        local,
        fakeGh(() => after),
        T1,
      );
      const twice = await syncTickets(
        local,
        fakeGh(() => after),
        T2,
      );
      const context = `seed ${seed}`;
      expect(twice, context).toEqual({ added: [], updated: [], tickets: once.tickets });
      expect(
        once.tickets.map((t) => t.number),
        context,
      ).toEqual(expect.arrayContaining(known));
      local.close();
    }
  });
});
