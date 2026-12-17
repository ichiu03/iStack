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

async function engine() {
  const settingsFile = await tempSettingsFile();
  const dir = join(settingsFile, "..");
  server = await startEngine({
    port: 0,
    settingsFile,
    ledgerFile: join(dir, "ledger.jsonl"),
    registryFile: join(dir, "agents.yaml"),
    ticketsFile: join(dir, "conductor.db"),
    gh: prFakeGh(greenWorld),
    repo: PR_REPO,
    build: "test",
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("GET /evidence", () => {
  it("answers the done check on that PR of the engine's repo", async () => {
    const res = await fetch(`${await engine()}${ROUTES.evidence}?pr=5`);
    expect(res.status).toBe(200);
    const page = (await res.json()) as EvidencePage;
    expect(page).toMatchObject({
      repo: PR_REPO,
      pr: { number: 5, head: HEAD, link: `https://github.com/${PR_REPO}/pull/5` },
      done: true,
      flags: ["no review verdict yet"],
    });
  });

  it.each(["", "abc", "0", "-1", "1.5"])("answers 400 for pr=%j", async (pr) => {
    const res = await fetch(`${await engine()}${ROUTES.evidence}?pr=${pr}`);
    expect(res.status).toBe(400);
  });

  it("answers 500 with gh's error for a PR GitHub doesn't have", async () => {
    const res = await fetch(`${await engine()}${ROUTES.evidence}?pr=99`);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/Could not resolve/);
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
