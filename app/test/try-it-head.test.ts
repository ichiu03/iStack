// "Try it" opens the version the ticket shows and no other: the window sends the commit whose proof is
// on show, and reads that proof again when the pull request turned out to have changed.
import { afterEach, expect, it, vi } from "vitest";
import type { TryState } from "../../engine/src/api.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";

vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);

const PAGE = { done: true, reasons: [], criteria: [], ticket: null };
const SEE = { kind: "app", steps: [], own: false, runs: [], checks: [], missing: null, risk: "R" };

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
afterEach(closeCore);

it("asks for the commit on show, and shows the newer one after it was refused", async () => {
  const w = await coreWindow(7);
  let trying: TryState | undefined;
  let head = "a".repeat(40);
  const asked: unknown[][] = [];
  const board = await w.engine.board();
  const run = { review: null, ci: { passed: true, head }, attempt: {} };
  const ready = { ...board.tickets[0], state: "in_review", category: "ready", pr: 70, run };
  Object.assign(w.engine, {
    board: async () => ({ ...board, tickets: [ready], ...(trying && { trying }) }),
    evidence: async () => ({ ...PAGE, pr: { title: "", changed: null, head }, see: SEE }),
    async tryStart(...args: unknown[]) {
      asked.push(args);
      trying = { pr: 70, phase: "failed", says: "This pull request changed since you looked." };
    },
  });
  await wait(20_000); // the board is read again
  await w.press({ do: "select", ticket: idOf(7) });
  const shown = head;
  head = "b".repeat(40); // an agent pushes
  await w.does("tryIt");
  expect(asked).toEqual([[70, shown]]);
  await wait(1_000);
  await w.does("tryIt");
  expect(asked[1]).toEqual([70, head]);
});
