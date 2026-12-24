import { describe, expect, it } from "vitest";
import { attemptRow } from "../../test-support/ledger-fixtures.ts";
import type { LedgerLine } from "../src/ledger/ledger.ts";
import { results } from "../src/ledger/report.ts";

const NOW = new Date("2026-12-24T05:00:00.000Z");
const DAY = 86_400_000;

/** What the last 7 days, and the 7 before them, shipped for one run that ended `ago` ms before now. */
function shipped(ago: number) {
  const ended_at = new Date(NOW.getTime() - ago).toISOString();
  const { current, previous } = results([attemptRow({ ended_at }) as LedgerLine], "7d", NOW);
  return [current.shipped, previous?.shipped];
}

describe("the report's window", () => {
  it("counts a run that ended in the very millisecond it is asked for", () => {
    expect(shipped(0)).toEqual([1, 0]);
  });

  it("counts a run on the line between two windows once, in the older one", () => {
    expect(shipped(7 * DAY - 1)).toEqual([1, 0]);
    expect(shipped(7 * DAY)).toEqual([0, 1]);
    expect(shipped(14 * DAY)).toEqual([0, 0]);
  });
});
