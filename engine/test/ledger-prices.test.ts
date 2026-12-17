import { describe, expect, it } from "vitest";
import { costUsd, loadPrices, parsePrices } from "../src/ledger/prices.ts";

const TABLE = `# a comment
source: https://example.com/pricing
checked: 2026-12-16
models:
  model-a:
    input: 4
    output: 20
    cache_write_5m: 5
    cache_write_1h: 8
    cache_read: 0.2 # per million
`;

describe("price table", () => {
  it("parses the source, the date checked and each model's prices", () => {
    expect(parsePrices(TABLE)).toEqual({
      source: "https://example.com/pricing",
      checked: "2026-12-16",
      models: {
        "model-a": { input: 4, output: 20, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.2 },
      },
    });
  });

  it("loads the repo's table, which carries its source and the date it was checked", async () => {
    const table = await loadPrices();
    expect(table.source).toMatch(/^https:\/\/[a-z.]*(anthropic|claude)\.com\//);
    expect(table.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(table.models["claude-opus-5-5"]).toBeDefined();
  });

  it("prices 5-minute and 1-hour cache writes separately", () => {
    const table = parsePrices(TABLE);
    const tokens = {
      input: 1_000_000,
      output: 1_000_000,
      cache_read: 1_000_000,
      cache_write_5m: 1_000_000,
      cache_write_1h: 2_000_000,
    };
    expect(costUsd(table, { "model-a": tokens })).toBeCloseTo(4 + 20 + 0.2 + 5 + 16, 9);
  });

  it("fails and names a model missing from the table, never guessing", () => {
    const table = parsePrices(TABLE);
    const tokens = { input: 1, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };
    expect(() => costUsd(table, { "model-z": tokens })).toThrow(/model-z/);
  });

  it("rejects a table it can't read, naming the line", () => {
    expect(() => parsePrices(`${TABLE}  model-b\n`)).toThrow(/line 11/);
    expect(() => parsePrices(TABLE.replace("    output: 20\n", ""))).toThrow(
      /model-a.*missing output/,
    );
  });
});
