// What the daily limit counts of work that is going, and how long a run has been quiet.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveSpend } from "../src/conductor/live-spend.ts";
import { Hearing } from "../src/hearing.ts";
import { Totals } from "../src/ledger/claude-code.ts";
import { costSoFar, costUsd, loadPrices } from "../src/ledger/prices.ts";
import { meter } from "../src/review/meter.ts";

const prices = () => loadPrices(join(import.meta.dirname, "..", "..", ".istack", "prices.yaml"));
const MODEL = "claude-opus-5-5"; // $20 per million tokens written
const line = (value: object) => JSON.stringify(value);
const start = (id: string, model = MODEL) =>
  line({
    type: "stream_event",
    event: {
      type: "message_start",
      message: { id, model, usage: { input_tokens: 0, output_tokens: 1 } },
    },
  });
const delta = (output_tokens: number) =>
  line({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens } } });

describe("what one question to claude has cost so far", () => {
  it("grows with each message as it is written, and counts none twice", async () => {
    const heard: number[] = [];
    const count = meter((usd) => heard.push(usd), prices);
    const says = async (text: string, usd: number) => {
      count(text);
      await expect.poll(() => heard.at(-1) ?? 0).toBeCloseTo(usd, 3);
    };
    await says(start("m1"), 0);
    await says(delta(100_000), 2);
    const usage = { input_tokens: 0, output_tokens: 1 };
    count(line({ type: "assistant", message: { id: "m1", model: MODEL, content: [], usage } }));
    await says(start("m2"), 2);
    await says(delta(50_000), 3);
    count("not one of its events");
    count(line({ type: "result", total_cost_usd: 99 }));
    await says(delta(60_000), 3.2);
    // Each time it grew, and never else.
    expect(heard).toEqual([...new Set(heard)].toSorted((a, b) => a - b));
  });

  it.each([
    ["in fast mode", { speed: "fast" }],
    ["in the US alone", { inference_geo: "us" }],
  ])("counts what is asked %s at the dearest price, which has none of its own", async (_, how) => {
    const heard: number[] = [];
    const count = meter((usd) => heard.push(usd), prices);
    const usage = { input_tokens: 0, output_tokens: 1_000_000, ...how };
    count(
      line({
        type: "stream_event",
        event: { type: "message_start", message: { id: "m1", model: MODEL, usage } },
      }),
    );
    const dearest = Math.max(...Object.values((await prices()).models).map((one) => one.output));
    await expect.poll(() => heard.at(-1)).toBe(dearest);
    const message = { type: "assistant", message: { id: "m1", model: MODEL, usage } };
    expect(() => new Totals().add(message)).toThrow("doesn't cover"); // the ledger never guesses
  });

  it("counts a model with no price as the dearest there is, which the ledger never does", async () => {
    const table = await prices();
    const tokens = { input: 0, output: 1_000_000, cache_write_5m: 0, cache_write_1h: 0 };
    const used = { "claude-next": { ...tokens, cache_read: 0 } };
    const dearest = Math.max(...Object.values(table.models).map(({ output }) => output));
    expect(costSoFar(table, used)).toBe(dearest);
    expect(() => costUsd(table, used)).toThrow("claude-next");
  });
});

describe("what a run has used so far, by its transcript", () => {
  let dir = "";
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("goes on past a line that is too long to read, and past usage without a price", async () => {
    dir = await mkdtemp(join(tmpdir(), "istack-live-"));
    await mkdir(join(dir, "project"));
    const file = join(dir, "project", "s1.jsonl");
    const says = (id: string, how = {}) => {
      const usage = { input_tokens: 0, output_tokens: 1_000, ...how };
      return `${line({ type: "assistant", message: { id, model: MODEL, usage } })}\n`;
    };
    const live = new LiveSpend(dir, "s1");
    const written = () => live.totals.tokens.output;
    await writeFile(file, says("m1"));
    expect(await live.look()).toBe(true);
    expect(written()).toBe(1_000);

    await appendFile(file, "x".repeat(17 * 1024 * 1024)); // one line, still being written
    for (let n = 0; n < 3; n++) await live.look();
    await appendFile(file, `${"x".repeat(17 * 1024 * 1024)}\n${says("m2")}`);
    await appendFile(file, says("m3", { speed: "fast" }));
    for (let n = 0; n < 3; n++) await live.look();
    expect(written()).toBe(3_000);
    expect(await live.look()).toBe(false);
  });
});

describe("how long a run has been quiet", () => {
  afterEach(() => vi.useRealTimers());

  it("is since its last word, and leaves out the time this Mac slept", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const hearing = new Hearing();
    /** So many minutes, with a look every second as the engine takes them. */
    const awake = (minutes: number) => {
      let quiet = 0;
      for (let s = 0; s < minutes * 60; s++) {
        vi.setSystemTime(Date.now() + 1_000);
        quiet = hearing.quietMs();
      }
      return quiet / 60_000;
    };
    expect(awake(10)).toBeCloseTo(10, 1);
    vi.setSystemTime(Date.now() + 8 * 3_600_000); // the lid was shut
    expect(awake(5)).toBeCloseTo(15, 1);
    hearing.heard();
    expect(awake(3)).toBeCloseTo(3, 1);
  });
});
