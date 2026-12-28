// How long what GitHub showed of a pull request counts, and when GitHub is asked again.
import { expect, it } from "vitest";
import type { BoardTicket } from "../src/api.ts";
import { LiveReads } from "../src/conductor/live-reads.ts";
import type { Readiness } from "../src/conductor/merges.ts";

const START = Date.parse("2026-12-24T12:00:00Z");
const MINUTE = 60_000;
const at = (minutes: number) => new Date(START + minutes * MINUTE);

const ticket = (number: number, head = "a") =>
  ({
    ...{ number, state: "in_review", category: "ready", pr: number + 100 },
    run: { review: { verdict: "ship", head }, ci: null },
  }) as unknown as BoardTicket;
const read = (label = false) => ({ label }) as unknown as Readiness;
const numbers = (tickets: BoardTicket[]) => tickets.map(({ number }) => number);

it("counts only while the ticket stands as it did when GitHub was asked", () => {
  const reads = new LiveReads();
  reads.keep([ticket(1)], new Map([[1, read()]]), at(0));
  expect([...reads.live([ticket(1)]).keys()]).toEqual([1]);
  expect([...reads.live([ticket(1, "b")]).keys()]).toEqual([]);
  expect([...reads.unasked([ticket(1), ticket(1, "b")])]).toEqual([1]);
});

it("is asked for again after a check of GitHub, five at a time and the oldest first", () => {
  const reads = new LiveReads();
  const all = [1, 2, 3, 4, 5, 6, 7].map((n) => ticket(n));
  for (const [i, one] of all.entries())
    reads.keep([one], new Map([[one.number, read()]]), at((7 - i) / 60));
  expect(reads.due(all, at(1))).toEqual([]);
  reads.checked();
  expect(numbers(reads.due(all, at(1)))).toEqual([3, 4, 5, 6, 7]);
  expect(reads.live(all).size).toBe(7); // what is known counts until the answer comes
});

it("is asked for sooner while the label is waited for, less often the more wait for it", () => {
  const reads = new LiveReads();
  const all = [1, 2, 3, 4, 5, 6].map((n) => ticket(n));
  const label = new Map(all.map(({ number }) => [number, read(number > 1)]));
  reads.keep(all, label, at(0));
  expect(numbers(reads.due(all, at(2)))).toEqual([]);
  expect(numbers(reads.due(all, at(3)))).toEqual([2, 3, 4, 5, 6]);
  expect(numbers(reads.due(all.slice(0, 2), at(1.5)))).toEqual([2]); // the others are gone
});
