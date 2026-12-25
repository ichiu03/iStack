// What the daily limit counts of work that is going, and how long a run has been quiet.
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hearing } from "../src/conductor/pause.ts";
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

  it("counts a model with no price as the dearest there is, which the ledger never does", async () => {
    const table = await prices();
    const tokens = { input: 0, output: 1_000_000, cache_write_5m: 0, cache_write_1h: 0 };
    const used = { "claude-next": { ...tokens, cache_read: 0 } };
    const dearest = Math.max(...Object.values(table.models).map(({ output }) => output));
    expect(costSoFar(table, used)).toBe(dearest);
    expect(() => costUsd(table, used)).toThrow("claude-next");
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
