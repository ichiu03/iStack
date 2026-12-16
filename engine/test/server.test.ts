import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENGINE_NAME } from "../src/api.ts";
import { startEngine } from "../src/server.ts";

let base: string;
let settingsFile: string;
let close: () => Promise<void>;

beforeEach(async () => {
  settingsFile = join(await mkdtemp(join(tmpdir(), "istack-engine-")), "settings");
  const server = await startEngine({ port: 0, settingsFile });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((done) => server.close(() => done()));
});
afterEach(() => close());

const putVoice = (body: string, contentType = "application/json") =>
  fetch(`${base}/settings`, { method: "PUT", headers: { "content-type": contentType }, body });

describe("engine HTTP API", () => {
  it("identifies itself on /health with its pid", async () => {
    const res = await fetch(`${base}/health`);
    expect(await res.json()).toEqual({ name: ENGINE_NAME, pid: process.pid });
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
