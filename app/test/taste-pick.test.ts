// Picking another answer to a question of taste: it goes to the engine once, for the ticket on show, and
// brings up Alfred's draft when the work had merged.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TastePick } from "../../engine/src/api.ts";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";
import { TASTE } from "../../test-support/taste-file.ts";

const { drawing } = vi.hoisted(() => ({ drawing: () => import("../../test-support/drawn.ts") }));
vi.mock("../src/looks/index.ts", async () => (await drawing()).drawn);
vi.mock("../src/window/h.ts", async () => (await drawing()).nothingDrawn);

let shown: Awaited<ReturnType<typeof coreWindow>>;
/** Every pick the engine was given. */
let given: [number, TastePick][];
/** What it does with one: starts the change, has it drafted, or refuses it for this reason. */
let does: "starts" | "drafts" | string;
beforeEach(async () => {
  given = [];
  does = "starts";
  shown = await coreWindow(7, 8);
  const { engine } = shown;
  for (const number of [7, 8]) engine.tickets.set(number, "in_review");
  const plain = engine.board.bind(engine);
  engine.board = async () => {
    const board = await plain();
    const taste = [{ ...TASTE, attempt: 1, place: 0, current: 0 }];
    return { ...board, tickets: board.tickets.map((one) => ({ ...one, taste })) };
  };
  const pickTaste = async ({ number }: { number: number }, pick: TastePick) => {
    given.push([number, pick]);
    if (does === "starts") {
      engine.tickets.set(number, "approved");
      return { start: {} };
    }
    if (does !== "drafts") throw new Error(`Engine answered 409: {"error":"${does}"}`);
    engine.state = { ...engine.state, request: "new", phase: "drafted", version: "d1" };
    return { alfred: engine.state };
  };
  Object.assign(engine, { pickTaste });
  await wait(1_000);
  await shown.select(7);
});
afterEach(closeCore);

test("goes to the engine once, for the ticket on show", async () => {
  await shown.press({ do: "pickTaste", option: "1/0/2" }, { do: "pickTaste", option: "1/0/2" });
  expect(given).toEqual([[7, { attempt: 1, place: 0, choice: 2 }]]);
  expect(shown.view().panel).toBeNull();
});

test("is nothing for the answer that stands, or one that isn't there", async () => {
  await shown.press({ do: "pickTaste", option: "1/0/0" }, { do: "pickTaste", option: "3/0/1" });
  expect(given).toEqual([]);
});

test("says why when the engine refuses it", async () => {
  does = "finish or cancel that one first";
  await shown.press({ do: "pickTaste", option: "1/0/1" });
  expect(shown.view().notice?.text).toBe("Couldn't change #7: finish or cancel that one first");
});

test("brings up Alfred's draft for work that has merged", async () => {
  does = "drafts";
  await shown.press({ do: "pickTaste", option: "1/0/1" });
  expect(shown.view().panel).toBe("alfred");
});
