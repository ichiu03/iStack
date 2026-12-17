import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, fakeGh, issue, world } from "../../test-support/github-fake.ts";
import { ROUTES, type SyncResult } from "../src/api.ts";
import { openStore } from "../src/conductor/store.ts";
import type { Gh } from "../src/gh.ts";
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
    registryFile: join(REPO, ".istack", "agents.yaml"),
    ticketsFile,
    gh,
    build: "test-build",
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const sync = (base: string, contentType = "application/json") =>
  fetch(`${base}${ROUTES.conductorSync}`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: "{}",
  });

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

  it("answers 500 with gh's error when gh fails", async () => {
    const base = await engine(async () => {
      throw new Error("gh: not logged in");
    });
    const res = await sync(base);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "gh: not logged in" });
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
    const repo = JSON.stringify({ nameWithOwner: "owner/repo" });
    const script = `#!/bin/sh\n[ "$1" = repo ] && echo '${repo}' || cat "${join(dir, "list.json")}"\n`;
    await writeFile(join(bin, "gh"), script);
    await chmod(join(bin, "gh"), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ISTACK_DB: ticketsFile };
    const cli = join(REPO, "engine", "src", "conductor", "cli.ts");
    const run = () => promisify(execFile)(process.execPath, [cli, "sync"], { env });
    const { stdout } = await run();
    expect(stdout).toContain("1 added, 0 updated, 1 in the store");
    expect(stdout).toMatch(/owner\/repo#7 +new +open +docs +low +S +Fix the docs/);
    expect((await run()).stdout).toContain("0 added, 0 updated");
  });
});
