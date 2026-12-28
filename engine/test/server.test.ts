import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { type IncomingMessage, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ghUnused } from "../../test-support/github-fake.ts";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { attemptRow, writeLedger } from "../../test-support/ledger-fixtures.ts";
import { ENGINE_NAME } from "../src/api.ts";
import { buildReport } from "../src/ledger/report.ts";
import { startEngine } from "../src/server.ts";

let base: string;
let settingsFile: string;
let ledgerFile: string;
let server: Server;

const REGISTRY = `version: 1
agents:
  alpha:
    enabled: true
    strengths: [feature, bugfix]
  beta:
    enabled: false   # registered but off
routing:
  - name: default
    agent: alpha
`;

beforeEach(async () => {
  settingsFile = await tempSettingsFile();
  ledgerFile = join(settingsFile, "..", "ledger.jsonl");
  const registryFile = join(settingsFile, "..", "agents.yaml");
  await writeFile(registryFile, REGISTRY);
  server = await startEngine({
    port: 0,
    settingsFile,
    ledgerFile,
    registryFile,
    ticketsFile: join(settingsFile, "..", "conductor.db"),
    gh: ghUnused,
    repo: "owner/repo",
    build: "test-build",
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => new Promise<void>((done) => server.close(() => done())));

const putVoice = (body: string, contentType = "application/json") =>
  fetch(`${base}/settings`, { method: "PUT", headers: { "content-type": contentType }, body });

describe("engine HTTP API", () => {
  it("listens on 127.0.0.1 only, never on other interfaces", () => {
    expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
  });

  it("identifies itself on /health with its pid and build", async () => {
    const res = await fetch(`${base}/health`);
    expect(await res.json()).toEqual({ name: ENGINE_NAME, pid: process.pid, build: "test-build" });
  });

  it("reports voice mode unset before anything is saved", async () => {
    expect(await (await fetch(`${base}/settings`)).json()).toEqual({ voice: "unset" });
  });

  it("saves voice mode to the settings file and returns the saved state", async () => {
    const res = await putVoice(JSON.stringify({ voice: "on" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ voice: "on" });
    expect(await readFile(settingsFile, "utf8")).toBe("voice=on\n");
    expect(await (await fetch(`${base}/settings`)).json()).toEqual({ voice: "on" });
  });

  it("rejects a voice value other than on or off", async () => {
    expect((await putVoice(JSON.stringify({ voice: "loud" }))).status).toBe(400);
    expect((await putVoice("not json")).status).toBe(400);
  });

  it("rejects writes that are not JSON, so web pages can't post to it", async () => {
    expect((await putVoice(JSON.stringify({ voice: "on" }), "text/plain")).status).toBe(415);
  });

  it("rejects requests addressed to another host name (DNS rebinding)", async () => {
    // fetch won't let us forge Host, so use a raw request.
    const req = request(`${base}/health`, { headers: { host: "evil.example" } }).end();
    const [res] = (await once(req, "response")) as [IncomingMessage];
    expect(res.statusCode).toBe(403);
  });

  it("answers 404 for unknown paths", async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});

const put = (path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const getJson = async (path: string) => (await fetch(`${base}${path}`)).json();
const settingsText = () => readFile(settingsFile, "utf8");

describe("agent switches", () => {
  it("lists each registry agent, on or off as the registry says when nothing is saved", async () => {
    expect(await getJson("/settings/agents")).toEqual({
      agents: [
        { name: "alpha", enabled: true },
        { name: "beta", enabled: false },
      ],
    });
  });

  it("a saved choice wins over the registry", async () => {
    await writeFile(settingsFile, "agent.alpha=off\nagent.beta=on\n");
    expect(await getJson("/settings/agents")).toEqual({
      agents: [
        { name: "alpha", enabled: false },
        { name: "beta", enabled: true },
      ],
    });
  });

  it("saves a switch as agent.<name>=on|off, keeping the other lines", async () => {
    await writeFile(settingsFile, "voice=on\nfuture=1\n");
    const res = await put("/settings/agents/alpha", { enabled: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      agents: [
        { name: "alpha", enabled: false },
        { name: "beta", enabled: false },
      ],
    });
    expect(await settingsText()).toBe("voice=on\nfuture=1\nagent.alpha=off\n");
    await put("/settings/agents/beta", { enabled: true });
    expect(await settingsText()).toBe("voice=on\nfuture=1\nagent.alpha=off\nagent.beta=on\n");
  });

  it("rejects an agent the registry doesn't have, or a value that isn't true or false", async () => {
    await writeFile(settingsFile, "voice=on\n");
    expect((await put("/settings/agents/gamma", { enabled: true })).status).toBe(404);
    expect((await put("/settings/agents/alpha", { enabled: "off" })).status).toBe(400);
    expect(await settingsText()).toBe("voice=on\n");
  });
});

describe("the usual effort an older version set", () => {
  it("is no longer read or written, and its line in the file stays as other settings change", async () => {
    await writeFile(settingsFile, "voice=off\neffort=high\n");
    expect((await fetch(`${base}/settings/effort`)).status).toBe(404);
    expect((await put("/settings/effort", { effort: "low" })).status).toBe(404);
    expect(await settingsText()).toBe("voice=off\neffort=high\n");
    expect(await getJson("/settings")).toEqual({ voice: "off" });
    expect((await put("/settings", { voice: "on" })).status).toBe(200);
    expect(await settingsText()).toBe("effort=high\nvoice=on\n");
  });
});

describe("the look", () => {
  it("is midnight when nothing is saved", async () => {
    expect(await getJson("/settings/look")).toEqual({ look: "midnight" });
  });

  it("saves a look as look=, keeping the other lines", async () => {
    await writeFile(settingsFile, "voice=off\nagent.beta=on\n");
    const res = await put("/settings/look", { look: "arcade" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ look: "arcade" });
    expect(await settingsText()).toBe("voice=off\nagent.beta=on\nlook=arcade\n");
    expect(await getJson("/settings/look")).toEqual({ look: "arcade" });
  });

  it("rejects any other value, and leaves the file unchanged", async () => {
    await writeFile(settingsFile, "look=kitchen\n");
    for (const look of ["neon", "ARCADE", "", null]) {
      expect((await put("/settings/look", { look })).status).toBe(400);
    }
    expect(await settingsText()).toBe("look=kitchen\n");
    expect(await getJson("/settings/look")).toEqual({ look: "kitchen" });
  });
});

describe("ledger report", () => {
  const rows = [
    attemptRow({ pr: 1, ticket: 1, agent: "codex", type: "docs", review_minutes: 4 }),
    attemptRow({ pr: 2, ticket: 2, usd: 3, review_minutes: 6 }),
  ];

  it("answers with the report code's own figures, not its text", async () => {
    await writeLedger(ledgerFile, rows);
    const body = await getJson("/ledger/report?window=all");
    const expected = buildReport(rows, "all", new Date());
    expect(body).toEqual({
      ...expected,
      heading: expect.stringMatching(/^Ledger report: all time/),
    });
    expect(body.attempts).toBe(2);
    expect(body.sections[1].rows).toEqual([
      ["claude-code", "1", "1", "6.0", "$3.00", "0.0% ok"],
      ["codex", "1", "1", "4.0", "$1.00", "0.0% ok"],
    ]);
  });

  it("counts no attempts when the ledger is missing or empty", async () => {
    expect((await getJson("/ledger/report?window=7d")).attempts).toBe(0);
    await writeFile(ledgerFile, "");
    expect((await getJson("/ledger/report?window=30d")).attempts).toBe(0);
  });

  it("passes on the reader's error, naming the line, for a malformed ledger", async () => {
    await writeFile(ledgerFile, `${JSON.stringify(rows[0])}\n{not json\n`);
    const res = await fetch(`${base}/ledger/report?window=all`);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/^Ledger line 2: not valid JSON/);
  });

  it("rejects a window other than 7d, 30d or all", async () => {
    expect((await fetch(`${base}/ledger/report?window=9d`)).status).toBe(400);
    expect((await fetch(`${base}/ledger/report`)).status).toBe(400);
  });
});
