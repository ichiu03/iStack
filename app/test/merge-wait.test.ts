// What a finished ticket's own page says of why iStack hasn't merged it (`merge_wait` in
// engine/src/api.ts), only while merging by itself is on.
import { expect, it } from "vitest";
import type { AutoMergeSetting, BoardTicket } from "../../engine/src/api.ts";
import { stand } from "../src/window/core-stand.ts";
import { firstState } from "../src/window/core-state.ts";

const WAIT =
  "it changes ci.yml, which is high risk though its ticket says low, so it waits for you";

function because(merge_wait: string | null, autoMerge: AutoMergeSetting | null, notes: string[]) {
  const review = { verdict: "ship", head: "a", adapter: "claude", done: true, notes };
  const run = { review, review_wait: null, merge_wait, ci: null, log_tail: [], attempt: {} };
  const ticket = { number: 7, state: "in_review", category: "ready", pr: 107, run };
  const state = { ...firstState(), autoMerge };
  return stand(ticket as unknown as BoardTicket, state, 0).because;
}

it("a finished ticket says why it wasn't merged, after what to look at", () => {
  const on = { auto_merge: "on", held: null } as const;
  expect(because(WAIT, on, [])).toBe(`Not merged: ${WAIT}.`);
  expect(because(WAIT, on, ["C1 is unproven"])).toBe(
    `Look at: C1 is unproven. Not merged: ${WAIT}.`,
  );
  expect(because(null, on, [])).toBeNull();
  for (const off of [null, { auto_merge: "off", held: null }, { ...on, held: "Paused." }] as const)
    expect(because(WAIT, off, ["C1 is unproven"])).toBe("Look at: C1 is unproven");
});
