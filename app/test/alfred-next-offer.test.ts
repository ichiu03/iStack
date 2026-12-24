// Once the user's tickets are filed the engine may at once ask them about something else, such as the
// log's ticket: the window still opens what they filed, and shows them the question.
import { afterEach, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, idOf, REPO, wait } from "../../test-support/core-window.ts";

const drawn = vi.hoisted(() => () => import("../../test-support/drawn.ts"));
vi.mock("../src/window/h.ts", async () => (await drawn()).nothingDrawn);
vi.mock("../src/looks/index.ts", async () => (await drawn()).drawn);

/** A window whose tickets are filed as #20, or #10 changed, with the engine's next request in their place. */
async function offered(revises: number | null) {
  const w = await coreWindow(10, 11);
  await w.select(11);
  w.engine.replies = [{ drafts: [draft("Fast search", { number: revises })] }];
  await w.say("Make search fast");
  await w.step();
  await wait(1_000);
  await w.press({ do: "file" });
  const number = revises ?? 20;
  if (!revises) w.engine.tickets.set(20, "new");
  const { request } = w.engine.state;
  w.engine.state = {
    ...{ ...w.engine.state, phase: "drafted", request: "next", version: "next", filed: [] },
    ...{ drafts: [draft("Log a mistake")] },
    messages: [{ from: "alfred", text: `Filed #${number}.`, at: "2026-12-22T12:00:00Z" }],
    after: {
      ...{ request: request ?? "", filed: [number] },
      revises: revises ? { repo: REPO, number: revises } : null,
    },
  };
  await wait(2_000);
  return w;
}

afterEach(closeCore);

test.each([
  ["filed", null, 20],
  ["changed", 10, 10],
])(
  "the ticket just %s is on show, with the next question beside it",
  async (_, revises, number) => {
    const w = await offered(revises);
    expect(w.view().ticket?.id).toBe(idOf(number));
    expect(w.view().panel).toBe("alfred");
    expect(w.view().alfred.drafts.map(({ title }) => title)).toEqual(["Log a mistake"]);
  },
);

test("it is opened once: the user can turn to another while the question stands", async () => {
  const w = await offered(null);
  expect(w.view().ticket?.id).toBe(idOf(20));
  await w.select(11);
  await wait(5_000);
  expect(w.view().ticket?.id).toBe(idOf(11));
});
