// An attempt that has just ended is in the current window, whatever the clock did since.
import { expect, it } from "vitest";
import { attemptRow } from "../../test-support/ledger-fixtures.ts";
import { results } from "../src/ledger/report.ts";

const NOW = new Date("2026-12-20T00:00:00.000Z");
const WEEK_MS = 7 * 86_400_000;

/** What a 7-day report asked for at NOW counts of one attempt that ended `ms` after NOW. */
function counted(ms: number) {
  const ended_at = new Date(NOW.getTime() + ms).toISOString();
  const { current, previous } = results([attemptRow({ ended_at })], "7d", NOW);
  return { current: current.attempts, previous: previous?.attempts };
}

it.each([
  ["in the same millisecond", 0],
  ["just before the clock was set back", 40],
])("counts an attempt that ended %s", (_when, ms) => {
  expect(counted(ms)).toEqual({ current: 1, previous: 0 });
});

it("counts an attempt in one window only, at the edge between the two", () => {
  expect(counted(-WEEK_MS)).toEqual({ current: 1, previous: 0 });
  expect(counted(-WEEK_MS - 1)).toEqual({ current: 0, previous: 1 });
});
