import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO, fakeGh, issue, world } from "../../test-support/github-fake.ts";
import { NOBODYS, nobodysRegistry } from "../../test-support/nobodys-rule.ts";
import { ROUTES, type RoutedTicket, type RouteResult, type SyncResult } from "../src/api.ts";
import { openStore } from "../src/conductor/store.ts";
import type { Gh } from "../src/gh.ts";
import { readRepo } from "../src/registry.ts";
import { startEngine } from "../src/server.ts";

const TRIAGE = ["status:triage", "type:docs", "risk:low", "size:S"];
const REPO = join(import.meta.dirname, "..", "..");

let dir: string;
let ticketsFile: string;
let servers: Server[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-test-"));
  ticketsFile = join(dir, "conductor.db");
  servers = [];
});
afterEach(async () => {
  for (const server of servers) await new Promise((done) => server.close(done));
});

async function engine(gh: Gh = fakeGh(() => world(issue(7, TRIAGE)))) {
  const server = await startEngine({
    port: 0,
    settingsFile: join(dir, "settings"),
    ledgerFile: join(dir, "ledger.jsonl"),
    registryFile: await nobodysRegistry(join(REPO, ".istack", "agents.yaml"), dir),
    ticketsFile,
    gh,
    repo: FAKE_REPO,
    build: "test-build",
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (url: string, body: object = {}, contentType = "application/json") =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": contentType },
    body: JSON.stringify(body),
  });
const sync = (base: string, contentType = "application/json") =>
  post(`${base}${ROUTES.conductorSync}`, {}, contentType);
const route = async (base: string) =>
  (await (await post(`${base}${ROUTES.conductorRoute}`)).json()) as RouteResult;

describe(`POST ${ROUTES.conductorSync}`, () => {
  it("syncs triage issues into the store and answers what it did", async () => {
    const res = await sync(await engine());
    expect(res.status).toBe(200);
    const body = (await res.json()) as SyncResult;
    expect(body.added).toEqual([7]);
    expect(body.tickets).toEqual([
      expect.objectContaining({
        repo: FAKE_REPO,
        number: 7,
        type: "docs",
        risk: "low",
        size: "S",
        state: "new",
      }),
    ]);
  });

  it("needs application/json, like every write", async () => {
    expect((await sync(await engine(), "text/plain")).status).toBe(415);
  });

  it("keeps a ticket's state across an engine restart", async () => {
    const first = await engine();
    await sync(first);
    const store = openStore(ticketsFile);
    store.setState(FAKE_REPO, 7, "awaiting_approval", new Date());
    store.close();
    await new Promise((done) => servers[0].close(done));
    servers = [];
    const body = (await (await sync(await engine())).json()) as SyncResult;
    expect(body).toMatchObject({ added: [], updated: [] });
    expect(body.tickets[0]).toMatchObject({ number: 7, state: "awaiting_approval" });
  });

  const command = "Command failed: gh issue list --label status:triage -R owner/repo\n";
  const signIn =
    "GitHub isn't signed in on this Mac. Run gh auth login in a terminal, then try again.";
  it.each([
    [
      "not signed in",
      `${command}To get started with GitHub CLI, please run: gh auth login`,
      signIn,
    ],
    ["logged out", "gh: not logged in", signIn],
    ["a login that ended", `${command}HTTP 401: Bad credentials`, signIn],
    ["no gh", "spawn gh ENOENT", "The GitHub tool gh isn't installed on this Mac."],
    [
      "no network",
      `${command}error connecting to api.github.com`,
      "GitHub couldn't be reached. Try again.",
    ],
  ])(
    "answers 500 in plain words when gh fails, and logs what it said: %s",
    async (_what, said, error) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const base = await engine(async () => {
        throw new Error(said);
      });
      const res = await sync(base);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error });
      expect(log.mock.calls.join()).toContain(said.split("\n").at(-1));
      log.mockRestore();
    },
  );

  it("doesn't blame GitHub for the engine's own error", async () => {
    await writeFile(ticketsFile, "not a database, but long enough to be read as one".repeat(20));
    const res = await sync(await engine());
    expect(res.status).toBe(500);
    expect((await res.json()).error).not.toContain("GitHub");
  });
});

describe("pnpm conductor sync", () => {
  it("syncs through the gh on PATH into ISTACK_DB and prints the tickets", async () => {
    const bin = join(dir, "bin");
    const list = JSON.stringify([
      { ...issue(7, []), labels: TRIAGE.map((name) => ({ name })), title: "Fix the docs" },
    ]);
    await writeFile(join(dir, "list.json"), list);
    await mkdir(bin);
    const script = `#!/bin/sh\ncat "${join(dir, "list.json")}"\n`;
    await writeFile(join(bin, "gh"), script);
    await chmod(join(bin, "gh"), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ISTACK_DB: ticketsFile };
    const cli = join(REPO, "engine", "src", "conductor", "cli.ts");
    const run = () => promisify(execFile)(process.execPath, [cli, "sync"], { env });
    const { stdout } = await run();
    expect(stdout).toContain("1 added, 0 updated, 1 in the store");
    const configured = await readRepo(join(REPO, ".istack", "agents.yaml"));
    expect(stdout).toContain(`${configured}#7`);
    expect(stdout).toMatch(/#7 +new +open +docs +low +S +Fix the docs/);
    expect((await run()).stdout).toContain("0 added, 0 updated");
  });
});

describe(`POST ${ROUTES.conductorRoute}`, () => {
  it("routes synced tickets and answers them with their routes", async () => {
    const base = await engine(fakeGh(() => world(issue(7, TRIAGE), issue(8, NOBODYS))));
    await sync(base);
    const body = await route(base);
    expect(body).toMatchObject({ repo: FAKE_REPO, routed: [7], needs_user: [8], withdrawn: [] });
    expect(body.tickets[0]).toMatchObject({
      number: 7,
      state: "awaiting_approval",
      route: { agent: "claude-code", effort: "medium", minutes: null, usd: null },
    });
    expect(body.tickets[0]?.route?.reason).toMatch(
      /^any ticket → claude-code\/default \(rule default\)/,
    );
    expect(body.tickets[1]).toMatchObject({ state: "needs_user", route: { agent: null } });
  });

  it("obeys the user's agent switches from the settings file, and not its default effort", async () => {
    await writeFile(join(dir, "settings"), "agent.claude-code=off\neffort=high\n");
    const base = await engine(fakeGh(() => world(issue(7, ["status:triage", "size:M"]))));
    await sync(base);
    const [off] = (await route(base)).tickets;
    expect(off).toMatchObject({ state: "needs_user", route: { agent: null } });
    expect(off?.route?.reason).toContain("claude-code is switched off in settings");
    await writeFile(join(dir, "settings"), "effort=high\n");
    await post(`${base}${ROUTES.conductorRequeue}`, { repo: FAKE_REPO, number: 7 });
    const [on] = (await route(base)).tickets;
    expect(on).toMatchObject({ route: { agent: "claude-code", effort: "medium" } });
  });

  it("keeps stored routes across an engine restart", async () => {
    const first = await engine();
    await sync(first);
    const routed = (await route(first)).tickets;
    expect(routed[0]).toMatchObject({
      state: "awaiting_approval",
      route: { agent: "claude-code" },
    });
    await new Promise((done) => servers[0].close(done));
    servers = [];
    expect(await route(await engine())).toEqual({
      repo: FAKE_REPO,
      routed: [],
      needs_user: [],
      withdrawn: [],
      tickets: routed,
    });
  });
});

describe(`POST ${ROUTES.conductorRequeue}`, () => {
  it("sends a needs_user ticket back to new, and refuses any other", async () => {
    const base = await engine(fakeGh(() => world(issue(7, TRIAGE), issue(8, NOBODYS))));
    await sync(base);
    await route(base);
    const requeue = (number: unknown) =>
      post(`${base}${ROUTES.conductorRequeue}`, { repo: FAKE_REPO, number });
    const res = await requeue(8);
    expect(res.status).toBe(200);
    expect((await res.json()) as RoutedTicket).toMatchObject({
      number: 8,
      state: "new",
      route: null,
    });
    const refused = await requeue(7);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: `ticket ${FAKE_REPO}#7 is awaiting_approval; only a needs_user ticket goes back to new`,
    });
    expect((await requeue(9)).status).toBe(404);
    expect((await requeue("8")).status).toBe(400);
  });
});

describe("pnpm conductor route", () => {
  it("routes the store's new tickets and prints each route", async () => {
    const repo = await readRepo(join(REPO, ".istack", "agents.yaml"));
    const store = openStore(ticketsFile);
    store.upsert(
      {
        repo,
        number: 7,
        title: "Fix the docs",
        type: "docs",
        risk: "low",
        size: "S",
        complexity: null,
        github: "open",
        filed_at: "2026-12-01T00:00:00Z",
      },
      new Date(),
    );
    store.close();
    const env = { ...process.env, ISTACK_DB: ticketsFile, ISTACK_SETTINGS: join(dir, "settings") };
    const cli = join(REPO, "engine", "src", "conductor", "cli.ts");
    const run = () => promisify(execFile)(process.execPath, [cli, "route"], { env });
    const { stdout } = await run();
    expect(stdout).toContain("Routed: 1 to approval, 0 to you, 0 withdrawn.");
    expect(stdout).toMatch(/#7 +awaiting_approval +claude-code +medium +Fix the docs/);
    expect(stdout).toContain("any ticket → claude-code/default (rule default)");
    expect((await run()).stdout).toContain("Routed: 0 to approval, 0 to you, 0 withdrawn.");
  });
});
