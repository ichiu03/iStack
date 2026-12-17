import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { dryRun, writeRun } from "../../test-support/bench-fixtures.ts";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { foldResults, keyOf, readResults } from "../src/bench/results.ts";
import { pickSample, SAMPLE_CASES, startReview } from "../src/bench/review.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function review(clock = { ms: Date.parse("2026-12-17T12:00:00Z") }) {
  const { results, golden } = await writeRun(await tempDir(), dryRun());
  const options = {
    results,
    golden,
    seed: 11,
    arms: ["istack", "control"] as ["istack", "control"],
    port: 0,
    now: () => new Date(clock.ms),
  };
  const started = await startReview(options);
  servers.push(started.server);
  return { ...started, results, clock, options };
}

const post = (url: string, body: object, type = "application/json") =>
  fetch(`${url}verdict`, {
    method: "POST",
    headers: { "content-type": type },
    body: JSON.stringify(body),
  });

describe("blinded review page", () => {
  it("samples 6 cases × 2 arms, one resolved attempt each, in seeded random order", () => {
    const attempts = dryRun();
    const sample = pickSample(attempts, ["istack", "control"], 11);
    expect(sample).toHaveLength(SAMPLE_CASES * 2);
    expect(sample.every((a) => a.resolved)).toBe(true);
    const cases = new Set(sample.map((a) => a.case));
    expect(cases.size).toBe(SAMPLE_CASES);
    for (const id of cases) {
      expect(
        sample
          .filter((a) => a.case === id)
          .map((a) => a.arm)
          .sort(),
      ).toEqual(["control", "istack"]);
    }
    expect(pickSample(attempts, ["istack", "control"], 11)).toEqual(sample);
    expect(pickSample(attempts, ["istack", "control"], 12).map(keyOf)).not.toEqual(
      sample.map(keyOf),
    );
    // The order alone doesn't reveal the arm: across seeds, each position gets either arm.
    for (const position of [0, 1]) {
      const arms = new Set(
        [1, 2, 3, 4, 5, 6, 7, 8].map(
          (seed) => pickSample(attempts, ["istack", "control"], seed)[position]?.arm,
        ),
      );
      expect(arms.size).toBe(2);
    }
  });

  it("shows the ticket and diff without the arm, and records the minutes from open to verdict", async () => {
    const { url, results, clock, total } = await review();
    expect(total).toBe(12);
    const page = await (await fetch(url)).text();
    expect(page).toContain("Bench review");
    const response = await fetch(`${url}next`);
    const raw = await response.text();
    const item = JSON.parse(raw);
    expect(Object.keys(item).sort()).toEqual(["diff", "position", "ticket", "total"]);
    expect(item).toMatchObject({ position: 1, total: 12 });
    expect(item.ticket).toContain("Synthetic case");
    expect(raw).not.toMatch(/istack|control|shadow/);
    clock.ms += 3.5 * 60_000;
    expect((await post(url, { position: 1, verdict: "fix" })).status).toBe(200);
    const reviewed = foldResults(await readResults(results)).filter(
      (a) => a.review_minutes !== null,
    );
    expect(reviewed).toHaveLength(1);
    expect(reviewed[0]).toMatchObject({ review_minutes: 3.5, user_verdict: "fix", resolved: true });
    expect((await (await fetch(`${url}next`)).json()).position).toBe(2);
  });

  it("refuses a second verdict, an unopened review, a bad verdict, a non-JSON post and a foreign host", async () => {
    const { url } = await review();
    expect((await post(url, { position: 1, verdict: "ship" })).status).toBe(409);
    await fetch(`${url}next`);
    expect((await post(url, { position: 1, verdict: "maybe" })).status).toBe(400);
    expect((await post(url, { position: 99, verdict: "ship" })).status).toBe(400);
    expect((await post(url, { position: 1, verdict: "ship" }, "text/plain")).status).toBe(415);
    expect((await post(url, { position: 1, verdict: "ship" })).status).toBe(200);
    expect((await post(url, { position: 1, verdict: "ship" })).status).toBe(409);
    const port = new URL(url).port;
    const { request } = await import("node:http");
    const status = await new Promise<number>((done) => {
      request({ host: "127.0.0.1", port, path: "/next", headers: { host: "evil.test" } }, (res) =>
        done(res.statusCode ?? 0),
      ).end();
    });
    expect(status).toBe(403);
  });

  it("resumes where the user left off after a restart, with the same sample", async () => {
    const first = await review();
    await fetch(`${first.url}next`);
    await post(first.url, { position: 1, verdict: "ship" });
    first.server.close();
    const again = await startReview(first.options);
    servers.push(again.server);
    expect(again).toMatchObject({ total: 12, remaining: 11 });
    expect((await (await fetch(`${again.url}next`)).json()).position).toBe(2);
  });
});
