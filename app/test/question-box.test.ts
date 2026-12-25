// Answering an agent's question: what is typed stays with its question, goes to the engine once, for the
// ticket on show, and is kept when the engine refuses it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";

const { nothing } = vi.hoisted(() => ({ nothing: import("../../test-support/drawn.ts") }));
vi.mock("../src/looks/index.ts", () => nothing.then(({ drawn }) => drawn));
vi.mock("../src/window/h.ts", () => nothing.then(({ nothingDrawn }) => nothingDrawn));

/** Every answer the engine was given. */
let given: unknown[][];
let refuse: string | null;
let shown: Awaited<ReturnType<typeof coreWindow>>;
beforeEach(async () => {
  [given, refuse] = [[], null];
  shown = await coreWindow(7, 8);
  const { engine } = shown;
  const plain = engine.board.bind(engine);
  const one = (place: number) => ({
    ...{ attempt: 1, place, question: "Who?", options: ["You", "Me"], why: "All", waits: [] },
  });
  engine.board = async () => {
    const board = await plain();
    const questions = [one(0), one(1)];
    return { ...board, tickets: board.tickets.map((ticket) => ({ ...ticket, questions })) };
  };
  Object.assign(engine, {
    async answerQuestion({ number }: { number: number }, answer: object) {
      if (refuse) throw new Error(`Engine answered 409: {"error":"${refuse}"}`);
      given.push([number, answer]);
      return {};
    },
  });
  await wait(1_000);
  await shown.select(7);
});
afterEach(closeCore);

const boxes = () => shown.view().ticket?.questions?.questions.map(({ form }) => form?.text);
const type = (question: string, text: string) => shown.press({ do: "typeAnswer", question, text });

test("sends one of its answers, or leaves it to its agent", async () => {
  await shown.press({ do: "answerAgent", question: "1-1", said: { choice: 1 } });
  await wait(1_000);
  await shown.press({ do: "answerAgent", question: "1-0", said: { decide: true } });
  await wait(1_000);
  await shown.press({ do: "answerAgent", question: "9-9", said: { choice: 0 } });
  expect(given).toEqual([
    [7, { attempt: 1, place: 1, choice: 1 }],
    [7, { attempt: 1, place: 0, decide: true }],
  ]);
});

test("takes no second answer from a double click, as another question is there by then", async () => {
  await shown.press({ do: "answerAgent", question: "1-0", said: { choice: 0 } });
  await shown.press({ do: "answerAgent", question: "1-1", said: { choice: 0 } });
  expect(given).toHaveLength(1);
});

test("takes none that was meant for the ticket that was on show until now", async () => {
  shown.engine.tickets.delete(7);
  for (let i = 0; i < 100 && shown.view().ticket?.number !== "#8"; i++) await wait(100);
  expect(shown.view().ticket?.number).toBe("#8");
  const press = () => shown.press({ do: "answerAgent", question: "1-0", said: { choice: 0 } });
  await press();
  expect(given).toEqual([]);
  await wait(1_000);
  await press();
  expect(given).toEqual([[8, { attempt: 1, place: 0, choice: 0 }]]);
});

test("keeps what is typed with its question, and sends that once", async () => {
  await type("1-0", " Only members. ");
  expect(boxes()).toEqual([" Only members. ", ""]);
  await shown.press({ do: "answerAgent", question: "1-1", said: "typed" });
  await shown.select(8);
  expect(boxes()).toEqual(["", ""]);
  await shown.select(7);
  const send = { do: "answerAgent", question: "1-0", said: "typed" } as const;
  await shown.press(send, send);
  expect(given).toEqual([[7, { attempt: 1, place: 0, text: "Only members." }]]);
  expect(boxes()).toEqual(["", ""]);
});

test("says why when the engine refuses it, and keeps the text", async () => {
  refuse = "you answered that already";
  await type("1-0", "Me");
  await shown.press({ do: "answerAgent", question: "1-0", said: "typed" });
  expect(shown.view().notice?.text).toBe("Couldn't answer #7: you answered that already");
  expect(boxes()).toEqual(["Me", ""]);
});
