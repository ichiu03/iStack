import { mkdtemp, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type FakeIssue,
  type FakeWorld,
  fakeGh,
  issue,
  FAKE_REPO as R,
  world,
} from "../../test-support/github-fake.ts";
import { TICKET_STATES, type TicketState } from "../src/api.ts";
import {
  openStore,
  storePath,
  type TicketFacts,
  type TicketStore,
  TRANSITIONS,
} from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";

const T0 = new Date("2026-12-16T10:00:00.000Z");
const T1 = new Date("2026-12-16T11:00:00.000Z");
const T2 = new Date("2026-12-16T12:00:00.000Z");
const TRIAGE = ["status:triage", "type:feature", "risk:medium", "size:M"];

let file: string;
let store: TicketStore;
let github: FakeWorld;
const sync = (now: Date, gh = fakeGh(() => github)) => syncTickets(store, gh, R, now);
const FACTS: TicketFacts = {
  repo: R,
  number: 5,
  title: "Elsewhere",
  type: null,
  risk: null,
  size: null,
  complexity: null,
  github: "open",
  filed_at: "2026-12-01T00:00:00Z",
};

/** The allowed moves that take a new ticket to `state`, found breadth-first. */
function pathTo(state: TicketState): TicketState[] {
  const paths = new Map<TicketState, TicketState[]>([["new", []]]);
  const queue: TicketState[] = ["new"];
  for (let from = queue.shift(); from; from = queue.shift()) {
    for (const to of TRANSITIONS[from].filter((next) => !paths.has(next))) {
      paths.set(to, [...(paths.get(from) ?? []), to]);
      queue.push(to);
    }
  }
  const path = paths.get(state);
  if (!path) throw new Error(`${state} can't be reached from new`);
  return path;
}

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
        repo: R,
        number: 4,
        title: "Add a thing",
        type: "feature",
        risk: "medium",
        size: "M",
        complexity: null,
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
    expect(again).toEqual({ repo: R, added: [], updated: [], tickets: before });
  });

  it("updates a changed title or label and its updated_at, keeping created_at", async () => {
    await sync(T0);
    github = world(issue(4, [...TRIAGE.slice(0, 2), "risk:high", "size:M"], { title: "New" }));
    const result = await sync(T1);
    expect(result.updated).toEqual([4]);
    expect(store.ticket(R, 4)).toMatchObject({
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
    expect(store.ticket(R, 4)).toMatchObject({ github: "closed", state: "new" });
  });

  it("marks an issue that lost status:triage unlabelled and keeps its row", async () => {
    await sync(T0);
    github.set(4, issue(4, TRIAGE.slice(1)));
    await sync(T1);
    expect(store.ticket(R, 4)).toMatchObject({ github: "unlabelled", type: "feature" });
  });

  it("marks a reopened or relabelled issue open again", async () => {
    await sync(T0);
    github.set(4, issue(4, TRIAGE.slice(1)));
    await sync(T1);
    github.set(4, issue(4, TRIAGE));
    await sync(T2);
    expect(store.ticket(R, 4)).toMatchObject({ github: "open", updated_at: T2.toISOString() });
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
    expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual(["issue list"]);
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

  it("marks a deleted issue gone, keeps its row, and carries on", async () => {
    github = world(issue(4, TRIAGE), issue(5, TRIAGE));
    await sync(T0);
    github = world(issue(5, TRIAGE.slice(1)), issue(6, TRIAGE));
    const result = await sync(T1);
    expect(result).toMatchObject({ added: [6], updated: [4, 5] });
    expect(store.ticket(R, 4)).toMatchObject({ github: "gone", title: "Issue 4", type: "feature" });
    expect(store.ticket(R, 5)?.github).toBe("unlabelled");
  });

  it("leaves another repo's tickets alone", async () => {
    store.upsert({ ...FACTS, repo: "other/repo", number: 4 }, T0);
    github = world();
    await sync(T1);
    expect(store.ticket("other/repo", 4)).toMatchObject({ github: "open", title: "Elsewhere" });
  });

  it("writes nothing from a sync that fails partway through its writes", async () => {
    await sync(T0);
    const before = store.tickets();
    const noTitle = null as unknown as string;
    github = world(issue(4, TRIAGE, { title: "Changed" }), issue(5, TRIAGE, { title: noTitle }));
    await expect(sync(T1)).rejects.toThrow(/NOT NULL/);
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
      R,
      T0,
    );
    expect(store.setState(R, 4, "awaiting_approval", T1)).toMatchObject({
      state: "awaiting_approval",
      updated_at: T1.toISOString(),
    });
  });

  it("refuses a transition the state machine doesn't allow, changing nothing", async () => {
    await syncTickets(
      store,
      fakeGh(() => world(issue(4, TRIAGE))),
      R,
      T0,
    );
    expect(() => store.setState(R, 4, "merged", T1)).toThrow("new → merged");
    expect(() => store.setState(R, 9, "awaiting_approval", T1)).toThrow(`no ticket ${R}#9`);
    expect(store.ticket(R, 4)?.state).toBe("new");
  });

  it("survives closing and reopening the store, and a sync that updates the ticket", async () => {
    await sync(T0);
    store.setState(R, 4, "awaiting_approval", T1);
    store.close();
    store = openStore(file);
    github = world(issue(4, TRIAGE, { title: "Renamed" }));
    expect((await sync(T2)).updated).toEqual([4]);
    expect(store.ticket(R, 4)).toMatchObject({
      title: "Renamed",
      state: "awaiting_approval",
      created_at: T0.toISOString(),
    });
  });

  const refused = TICKET_STATES.flatMap((from) =>
    TICKET_STATES.filter((to) => !TRANSITIONS[from].includes(to)).map((to) => [from, to]),
  );
  it.each(refused)("refuses %s → %s, changing nothing", (from, to) => {
    store.upsert({ ...FACTS, number: 4 }, T0);
    for (const step of pathTo(from)) store.setState(R, 4, step, T1);
    const before = store.ticket(R, 4);
    expect(() => store.setState(R, 4, to, T2)).toThrow(`${from} → ${to}`);
    expect(store.ticket(R, 4)).toEqual({ ...before, state: from });
  });

  it("lands all of a transaction or none of it", () => {
    store.upsert({ ...FACTS, number: 4 }, T0);
    const before = store.tickets();
    const noTitle = null as unknown as string;
    const partway = () =>
      store.transaction(() => {
        store.upsert({ ...FACTS, number: 4, title: "Changed" }, T1);
        store.upsert({ ...FACTS, number: 6 }, T1);
        store.upsert({ ...FACTS, number: 7, title: noTitle }, T1);
      });
    expect(partway).toThrow(/NOT NULL/);
    expect(store.tickets()).toEqual(before);
  });

  it("keeps the store and its WAL files private to the user (0600)", async () => {
    store.upsert({ ...FACTS, number: 4 }, T0);
    for (const one of [file, `${file}-wal`, `${file}-shm`]) {
      expect((await stat(one)).mode & 0o777, one).toBe(0o600);
    }
  });

  it("refuses a store written by a newer schema", () => {
    store.close();
    const raw = new DatabaseSync(file);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    expect(() => openStore(file)).toThrow("schema version 99");
    // Leaving WAL needs every other connection closed: the refused open left none behind.
    const check = new DatabaseSync(file, { timeout: 0 });
    expect(() => check.exec("PRAGMA journal_mode = DELETE")).not.toThrow();
    check.close();
    store = openStore(":memory:");
  });
});

// A small seeded generator, so a failure names the walk (seed) that reproduces it. No dependency.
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
  // An issue may be missing from a world: never filed, or deleted since.
  for (let number = 1; number <= 12; number++) {
    if (next() < 0.2) continue;
    const labels = ["type:feature", "type:bugfix", "risk:low", "risk:high", "size:S", "size:M"]
      .filter(() => next() < 0.3)
      .concat(next() < 0.7 ? ["status:triage"] : []);
    const state = next() < 0.8 ? "OPEN" : "CLOSED";
    issues.push(issue(number, labels, { state, title: pick(["A", "B", "C"]) }));
  }
  return world(...issues);
}

// Each walk syncs one store through a run of random worlds, so most syncs start from a store with
// history: issues closed, reopened, relabelled or deleted since an earlier sync. 30 walks of 10
// steps check idempotency 300 times, as 300 fresh stores did, while building a tenth of the stores
// and running two syncs per check rather than three. That halved its work (about 0.13 s alone), but
// 600 real SQLite syncs still took 3.2-5.1 s with other agents' tests running (load average
// 50-110 on 8 cores), so it gets 20 s rather than Vitest's 5 s.
describe("sync idempotency (property)", { timeout: 20_000 }, () => {
  it("syncing any list of issues twice equals syncing it once, and never deletes", async () => {
    const hour = 3_600_000;
    for (let walk = 1; walk <= 30; walk++) {
      const next = random(walk);
      const local = openStore(":memory:");
      for (let step = 0; step < 10; step++) {
        const github = randomWorld(next);
        const known = local.tickets().map((t) => t.number);
        const at = (hours: number) => new Date(T0.getTime() + (2 * step + hours) * hour);
        const once = await syncTickets(
          local,
          fakeGh(() => github),
          R,
          at(0),
        );
        const twice = await syncTickets(
          local,
          fakeGh(() => github),
          R,
          at(1),
        );
        const context = `walk ${walk} step ${step}`;
        expect(twice, context).toEqual({ repo: R, added: [], updated: [], tickets: once.tickets });
        expect(
          once.tickets.map((t) => t.number),
          context,
        ).toEqual(expect.arrayContaining(known));
      }
      local.close();
    }
  });
});
