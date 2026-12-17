// The engine's evidence route and the done-check CLI, over the fake GitHub; and the verdict schema.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { greenWorld, HEAD, PR_REPO, prFakeGh } from "../../test-support/pr-fake.ts";
import { type EvidencePage, ROUTES } from "../src/api.ts";
import { parseVerdict } from "../src/review/verdict.ts";
import { startEngine } from "../src/server.ts";

let server: Server | undefined;

afterEach(() => server?.close());

async function engine(watch: (args: string[]) => void = () => {}) {
  const settingsFile = await tempSettingsFile();
  const dir = join(settingsFile, "..");
  server = await startEngine({
    port: 0,
    settingsFile,
    ledgerFile: join(dir, "ledger.jsonl"),
    registryFile: join(dir, "agents.yaml"),
    ticketsFile: join(dir, "conductor.db"),
    gh: (args) => {
      watch(args);
      return prFakeGh(greenWorld)(args);
    },
    repo: PR_REPO,
    build: "test",
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** POST /evidence with `pr` in a JSON body, the way the app asks. */
const ask = async (pr: unknown) =>
  fetch(`${await engine()}${ROUTES.evidence}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pr }),
  });

describe("POST /evidence", () => {
  it("answers the done check on that PR of the engine's repo", async () => {
    const res = await ask(5);
    expect(res.status).toBe(200);
    const page = (await res.json()) as EvidencePage;
    expect(page).toMatchObject({
      repo: PR_REPO,
      pr: { number: 5, head: HEAD, link: `https://github.com/${PR_REPO}/pull/5` },
      done: false,
      gatesPass: true,
      reasons: ["no review verdict yet"],
    });
  });

  it.each<unknown>(["5", "abc", 0, -1, 1.5, null])("answers 400 for pr=%j", async (pr) => {
    const res = await ask(pr);
    expect(res.status).toBe(400);
  });

  it("answers 500 with gh's error for a PR GitHub doesn't have", async () => {
    const res = await ask(99);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/Could not resolve/);
  });

  // The check runs gh with the user's login, so a web page must not be able to start one: an
  // <img> or link sends a GET, and a cross-site form can only send form or text bodies; a JSON
  // body from another origin needs a CORS preflight, which the engine never grants.
  it.each<[string, RequestInit, number]>([
    ["a GET, as an <img> or link sends", { method: "GET" }, 404],
    [
      "a POST with a form body, as a cross-site form sends",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "pr=5",
      },
      415,
    ],
    [
      "a POST with a text body",
      { method: "POST", headers: { "content-type": "text/plain" }, body: '{"pr":5}' },
      415,
    ],
  ])("refuses %s, and never runs gh", async (_name, init, code) => {
    const calls: string[][] = [];
    const url = await engine((args) => calls.push(args));
    const res = await fetch(`${url}${ROUTES.evidence}?pr=5`, init);
    expect(res.status).toBe(code);
    expect(calls).toEqual([]);
  });
});

describe("the verdict schema", () => {
  const valid = {
    verdict: "ship",
    findings: [
      { file: "a.ts", line: 3, severity: "minor", title: "t", body: "b", category: "naming" },
    ],
    criteria: [{ id: "C1", status: "met", proof: "a.test.ts", why: "ok" }],
    summary: "fine",
    reviewedHead: HEAD,
    adapter: "claude",
    model: "m",
    costUsd: 0.5,
    minutes: 3,
  };

  it("accepts a ReviewResult as the plan defines it", () => {
    expect(parseVerdict(valid)).toEqual(valid);
  });

  it("accepts a finding about no one file, the engine's inDiff, and null cost fields", () => {
    const finding = { ...valid.findings[0], file: null, line: null, inDiff: false };
    const result = { ...valid, findings: [finding], model: null, costUsd: null, minutes: null };
    expect(parseVerdict(result)).toEqual(result);
  });

  it.each<[string, unknown, RegExp]>([
    ["not an object", [], /verdict is not an object/],
    ["an unknown verdict", { ...valid, verdict: "lgtm" }, /verdict\.verdict/],
    ["a short head", { ...valid, reviewedHead: "abc123" }, /verdict\.reviewedHead/],
    ["no findings list", { ...valid, findings: undefined }, /findings is not a list/],
    ...["", "a//b", "./a", "a/../b", ".."].map((file): [string, unknown, RegExp] => [
      `the finding path ${JSON.stringify(file)}`,
      { ...valid, findings: [{ ...valid.findings[0], file }] },
      /findings\[0\]\.file/,
    ]),
    [
      "a bad severity",
      { ...valid, findings: [{ ...valid.findings[0], severity: "P1" }] },
      /findings\[0\]\.severity/,
    ],
    [
      "a bad criterion id",
      { ...valid, criteria: [{ ...valid.criteria[0], id: "1" }] },
      /criteria\[0\]\.id/,
    ],
    [
      "a bad criterion status",
      { ...valid, criteria: [{ ...valid.criteria[0], status: "ok" }] },
      /criteria\[0\]\.status/,
    ],
  ])("refuses %s, naming the field", (_name, value, why) => {
    expect(parseVerdict(value)).toMatch(why);
  });
});
