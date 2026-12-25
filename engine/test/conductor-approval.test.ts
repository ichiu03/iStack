// The approval queue and the user's decisions on it: approve, reassign, change effort, send back.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, type FakeWorld, fakeGh, issue, world } from "../../test-support/github-fake.ts";
import { NOBODYS, nobodysRegistry } from "../../test-support/nobodys-rule.ts";
import { type ApprovalQueue, ROUTES, type RoutedTicket, type RouteResult } from "../src/api.ts";
import { routeTickets, routingInput } from "../src/conductor/route.ts";
import { MIGRATIONS, openStore } from "../src/conductor/store.ts";
import { startEngine } from "../src/server.ts";

const DOCS = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];
const OPUS = "claude-opus-5-6";
const REGISTRY = join(import.meta.dirname, "..", "..", ".istack", "agents.yaml");
const FABLE = "claude-fable-5-2";

let dir: string;
let base: string;
let server: Server;
/** What the fake GitHub shows; a test changes it between syncs. */
let github: FakeWorld;

afterEach(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-test-"));
  github = world(issue(7, DOCS), issue(8, NOBODYS));
  server = await startEngine({
    port: 0,
    settingsFile: join(dir, "settings"),
    ledgerFile: join(dir, "ledger.jsonl"),
    // The repo's own rules but for one: claude-code is the one agent with an adapter, with two models.
    registryFile: await nobodysRegistry(REGISTRY, dir),
    ticketsFile: join(dir, "conductor.db"),
    gh: fakeGh(() => github),
    repo: FAKE_REPO,
    build: "test-build",
  });
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
});

const post = (path: string, body: object = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Sync then route, as the app's Sync button does. */
async function syncAndRoute(): Promise<RouteResult> {
  expect((await post(ROUTES.conductorSync)).status).toBe(200);
  return (await (await post(ROUTES.conductorRoute)).json()) as RouteResult;
}

const queue = async () =>
  (await (await fetch(`${base}${ROUTES.conductorQueue}`)).json()) as ApprovalQueue;

/** One decision on ticket `number`, answered with its status and body. */
async function decide(path: string, number: unknown, extra: object = {}) {
  const res = await post(path, { repo: FAKE_REPO, number, ...extra });
  return { status: res.status, body: (await res.json()) as RoutedTicket & { error?: string } };
}

/** The route version the queue shows for waiting ticket `number`. */
const versionOf = async (number: number) =>
  (await queue()).awaiting_approval.find((t) => t.number === number)?.version;

/** Approves ticket `number` as the user saw it in the queue just now. */
const approve = async (number: number) =>
  decide(ROUTES.conductorApprove, number, { version: await versionOf(number) });

/** Ticket `number` with its route, as the queue shows it, without routing anything. */
async function ticket(number: number): Promise<RoutedTicket> {
  const { awaiting_approval, approved, needs_user } = await queue();
  const all = [...awaiting_approval, ...approved, ...needs_user];
  return all.find((t) => t.number === number) as RoutedTicket;
}

describe(`GET ${ROUTES.conductorQueue}`, () => {
  it("lists waiting, approved and needs_user tickets, and the agents a ticket may go to", async () => {
    expect(await queue()).toEqual({
      repo: FAKE_REPO,
      awaiting_approval: [],
      approved: [],
      needs_user: [],
      choices: [
        { agent: "claude-code", model: "default", id: OPUS },
        { agent: "claude-code", model: "hard_design", id: FABLE },
      ],
    });
    await syncAndRoute();
    const shown = await queue();
    expect(shown.awaiting_approval.map((t) => t.number)).toEqual([7]);
    expect(shown.awaiting_approval[0]).toMatchObject({
      title: "Issue 7",
      route: { agent: "claude-code", model: OPUS, effort: "medium", minutes: null, usd: null },
    });
    expect(shown.needs_user.map((t) => t.number)).toEqual([8]);
    expect(shown.needs_user[0]?.route?.reason).toMatch(/→ no agent available$/);
  });

  it("offers only agents that are on and have an adapter", async () => {
    await writeFile(join(dir, "settings"), "agent.claude-code=off\n");
    expect((await queue()).choices).toEqual([]);
  });
});

describe(`POST ${ROUTES.conductorApprove}`, () => {
  it("moves a waiting ticket to approved, keeping its route, and only once", async () => {
    await syncAndRoute();
    const before = await ticket(7);
    const approved = await approve(7);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ number: 7, state: "approved", route: before.route });
    const again = await decide(ROUTES.conductorApprove, 7, { version: "any" });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe(
      `ticket ${FAKE_REPO}#7 is approved; only an awaiting_approval ticket can be decided`,
    );
    expect((await syncAndRoute()).tickets.find((t) => t.number === 7)?.state).toBe("approved");
  });

  it("refuses a ticket whose issue closed since the queue was read", async () => {
    await syncAndRoute();
    github = world({ ...issue(7, DOCS), state: "CLOSED" }, issue(8, NOBODYS));
    const version = await versionOf(7);
    expect((await post(ROUTES.conductorSync)).status).toBe(200); // no route pass: a stale queue
    const refused = await decide(ROUTES.conductorApprove, 7, { version });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(`ticket ${FAKE_REPO}#7's issue is closed; sync to withdraw it`);
    expect((await ticket(7)).state).toBe("awaiting_approval");
  });

  it("answers 404 for an unknown ticket and 400 for a bad body", async () => {
    await syncAndRoute();
    const version = await versionOf(7);
    expect((await decide(ROUTES.conductorApprove, 9, { version })).status).toBe(404);
    expect((await decide(ROUTES.conductorApprove, "7", { version })).status).toBe(400);
    expect((await decide(ROUTES.conductorApprove, 8, { version })).status).toBe(409);
    const unversioned = await decide(ROUTES.conductorApprove, 7);
    expect(unversioned.status).toBe(400);
    expect(unversioned.body.error).toBe("version must be the route version the queue showed");
    expect((await ticket(7)).state).toBe("awaiting_approval");
  });

  it("refuses a route that changed since the user saw it, and approves the one they see now", async () => {
    await syncAndRoute();
    const seen = await versionOf(7);
    expect(seen).toMatch(/^[0-9a-f]{16}$/);
    await decide(ROUTES.conductorEffort, 7, { effort: "high" });
    const refused = await decide(ROUTES.conductorApprove, 7, { version: seen });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      `ticket ${FAKE_REPO}#7's route changed since you saw it; look again before approving`,
    );
    expect((await ticket(7)).state).toBe("awaiting_approval");
    expect(await versionOf(7)).not.toBe(seen);
    expect((await approve(7)).body.state).toBe("approved");
  });

  it("refuses a ticket whose agent can no longer take work", async () => {
    await syncAndRoute();
    const version = await versionOf(7);
    await writeFile(join(dir, "settings"), "agent.claude-code=off\n");
    const refused = await decide(ROUTES.conductorApprove, 7, { version });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(
      `ticket ${FAKE_REPO}#7's agent can't take work: claude-code is switched off in settings; reassign it`,
    );
    expect((await ticket(7)).state).toBe("awaiting_approval");
  });
});

describe(`POST ${ROUTES.conductorUnapprove}`, () => {
  it("moves an approved ticket back to waiting, keeping its route", async () => {
    await syncAndRoute();
    const { route } = await ticket(7);
    await approve(7);
    const res = await decide(ROUTES.conductorUnapprove, 7);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: "awaiting_approval", route });
    const again = await decide(ROUTES.conductorUnapprove, 7);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe(
      `ticket ${FAKE_REPO}#7 is awaiting_approval; only an approved ticket can be un-approved`,
    );
    expect((await approve(7)).body.state).toBe("approved");
  });
});

describe("every decision route", () => {
  it("refuses a ticket of another repo than the engine's", async () => {
    await syncAndRoute();
    for (const path of [
      ROUTES.conductorApprove,
      ROUTES.conductorUnapprove,
      ROUTES.conductorReassign,
      ROUTES.conductorEffort,
      ROUTES.conductorSendBack,
      ROUTES.conductorRequeue,
    ]) {
      const res = await post(path, { repo: "other/repo", number: 7 });
      expect(res.status, path).toBe(400);
      expect(await res.json()).toEqual({
        error: `this engine works on ${FAKE_REPO}, not other/repo`,
      });
    }
  });
});

describe("a write whose body is JSON but not an object", () => {
  it("answers 400 rather than leaving the request open", async () => {
    for (const body of ["0", "false", '"approve"', "[]"]) {
      for (const [method, path] of [
        ["POST", ROUTES.conductorApprove],
        ["PUT", ROUTES.settings],
      ]) {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(2000),
        });
        expect(res.status, `${method} ${path} ${body}`).toBe(400);
        expect(await res.json()).toEqual({ error: "body must be a JSON object" });
      }
    }
  });
});

describe(`POST ${ROUTES.conductorReassign}`, () => {
  it("changes the agent and model, and the reason says the user chose it", async () => {
    await syncAndRoute();
    const before = await ticket(7);
    const same = await decide(ROUTES.conductorReassign, 7, {
      agent: "claude-code",
      model: "default",
    });
    expect(same.status).toBe(200);
    expect(same.body.route).toEqual(before.route); // its current pick: nothing changes
    const res = await decide(ROUTES.conductorReassign, 7, {
      agent: "claude-code",
      model: "hard_design",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      state: "awaiting_approval",
      route: { agent: "claude-code", model: FABLE, effort: "medium", minutes: null, usd: null },
    });
    expect(res.body.route?.reason).toBe(
      `${before.route?.reason}; reassigned by the user to claude-code/hard_design`,
    );
    // A route pass with the same labels keeps the user's choice.
    await syncAndRoute();
    expect((await ticket(7)).route).toEqual(res.body.route);
  });

  it("refuses an agent that is off or has no adapter, and an unknown model", async () => {
    await syncAndRoute();
    const before = await ticket(7);
    for (const [agent, model, why] of [
      ["codex", "default", "codex is off in the registry"],
      ["devin", "default", "devin is off in the registry"],
      ["nobody", "default", 'no agent "nobody" in .istack/agents.yaml'],
      ["claude-code", "huge", 'claude-code has no model "huge"'],
    ]) {
      const res = await decide(ROUTES.conductorReassign, 7, { agent, model });
      expect(res.status, agent).toBe(400);
      expect(res.body.error).toBe(`can't reassign to ${agent}/${model}: ${why}`);
    }
    expect((await ticket(7)).route).toEqual(before.route);
  });
});

describe(`POST ${ROUTES.conductorEffort}`, () => {
  it("sets low, medium or high, never higher, and notes it in the reason", async () => {
    await syncAndRoute();
    const before = await ticket(7);
    const res = await decide(ROUTES.conductorEffort, 7, { effort: "high" });
    expect(res.status).toBe(200);
    expect(res.body.route).toMatchObject({ effort: "high", model: OPUS, minutes: null });
    expect(res.body.route?.reason).toBe(`${before.route?.reason}; effort high, set by the user`);
    for (const effort of ["max", "xhigh", undefined]) {
      expect((await decide(ROUTES.conductorEffort, 7, { effort })).status).toBe(400);
    }
    expect((await ticket(7)).route?.effort).toBe("high");
  });
});

describe(`POST ${ROUTES.conductorSendBack}`, () => {
  it("sends a waiting ticket to the user with why, and requeue brings it back", async () => {
    await syncAndRoute();
    const before = await ticket(7);
    const res = await decide(ROUTES.conductorSendBack, 7);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: "needs_user", route: { agent: null, effort: null } });
    expect(res.body.route?.reason).toBe(`sent back by the user; it was: ${before.route?.reason}`);
    expect((await decide(ROUTES.conductorSendBack, 7)).status).toBe(409);
    expect((await decide(ROUTES.conductorRequeue, 7)).body.state).toBe("new");
    expect((await syncAndRoute()).routed).toEqual([7]); // routed again by the next pass
  });
});

// Moves ticket 7 to needs_user inside a write transaction held for a moment, as another process
// (`pnpm conductor`, a second engine) could, then commits.
const MOVE = `import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[1]);
db.exec("BEGIN IMMEDIATE");
db.exec("UPDATE tickets SET state = 'needs_user' WHERE number = 7");
console.log("locked");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
db.exec("COMMIT");`;

describe("a decision racing another process's state change", () => {
  for (const [path, extra] of [
    [ROUTES.conductorApprove, { version: "the one seen" }],
    [ROUTES.conductorReassign, { agent: "claude-code", model: "hard_design" }],
    [ROUTES.conductorEffort, { effort: "high" }],
  ] as const) {
    it(`${path} waits for it and refuses with 409, changing nothing`, async () => {
      await syncAndRoute();
      const before = await ticket(7);
      const seen = path === ROUTES.conductorApprove ? { version: await versionOf(7) } : {};
      const mover = spawn(process.execPath, [
        "--input-type=module",
        "-e",
        MOVE,
        join(dir, "conductor.db"),
      ]);
      await once(mover.stdout, "data");
      const exited = once(mover, "exit"); // before the request: it may exit while one is answered
      const res = await decide(path, 7, { ...extra, ...seen });
      expect(await exited).toEqual([0, null]);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(
        `ticket ${FAKE_REPO}#7 is needs_user; only an awaiting_approval ticket can be decided`,
      );
      expect(await ticket(7)).toMatchObject({ state: "needs_user", route: before.route });
    });
  }
});

describe("a route pass after a waiting ticket's labels changed", () => {
  it("routes it again instead of keeping the old budget and effort", async () => {
    await syncAndRoute();
    await decide(ROUTES.conductorEffort, 7, { effort: "high" });
    // Retitled only: the route stands.
    github = world({ ...issue(7, DOCS), title: "Renamed" }, issue(8, NOBODYS));
    expect((await syncAndRoute()).routed).toEqual([]);
    expect((await ticket(7)).route?.effort).toBe("high");

    github = world(
      issue(7, ["status:triage", "type:feature", "risk:medium", "complexity:medium", "size:M"]),
      issue(8, NOBODYS),
    );
    const result = await syncAndRoute();
    expect(result.routed).toEqual([7]);
    const rerouted = await ticket(7);
    expect(rerouted).toMatchObject({
      state: "awaiting_approval",
      route: { agent: "claude-code", effort: "medium", minutes: null, usd: null },
    });
    expect(rerouted.route?.reason).not.toContain("set by the user");
    expect((await syncAndRoute()).routed).toEqual([]); // and only once

    github = world(issue(7, NOBODYS), issue(8, NOBODYS));
    expect((await syncAndRoute()).needs_user).toEqual([7]);
    expect(await ticket(7)).toMatchObject({
      state: "needs_user",
      route: { agent: null, reason: expect.stringMatching(/→ no agent available$/) },
    });
  });
});

describe("a store from before migration 4", () => {
  it("routes a waiting ticket again once, since its route has no labels", async () => {
    const file = join(dir, "v3.db");
    const v3 = new DatabaseSync(file);
    for (const migration of MIGRATIONS.slice(0, 3)) v3.exec(migration);
    v3.exec(`INSERT INTO tickets (repo, number, title, type, risk, size, complexity, state,
      github, filed_at, created_at, updated_at) VALUES ('${FAKE_REPO}', 7, 'Old', 'docs', 'low',
      'S', 'low', 'awaiting_approval', 'open', '2026-12-01T00:00:00Z', '2026-12-16T00:00:00Z',
      '2026-12-16T00:00:00Z')`);
    v3.exec(`INSERT INTO routes VALUES ('${FAKE_REPO}', 7, 'claude-code', '${OPUS}', 'medium',
      120, 25, 'an old route', '2026-12-16T00:00:00Z')`);
    v3.exec("PRAGMA user_version = 3");
    v3.close();
    const input = await routingInput(REGISTRY, join(dir, "settings"));
    const store = openStore(file);
    try {
      const first = routeTickets(store, FAKE_REPO, input, new Date());
      expect(first.routed).toEqual([7]);
      expect(first.tickets[0]).toMatchObject({
        state: "awaiting_approval",
        route: { effort: "medium", minutes: null, usd: null },
      });
      expect(routeTickets(store, FAKE_REPO, input, new Date()).routed).toEqual([]);
    } finally {
      store.close();
    }
  });
});
