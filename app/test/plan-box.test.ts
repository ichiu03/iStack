// The box that says what to change in a plan: what is typed stays with its ticket, goes to the engine
// with the plan the user saw, and is kept when the engine refuses it. And "Keep it as it is", which answers
// for a pick that couldn't be made.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";
import { TASTE } from "../../test-support/taste-file.ts";

const { drawing } = vi.hoisted(() => ({ drawing: () => import("../../test-support/drawn.ts") }));
vi.mock("../src/looks/index.ts", async () => (await drawing()).drawn);
vi.mock("../src/window/h.ts", async () => (await drawing()).nothingDrawn);

type Shown = Awaited<ReturnType<typeof coreWindow>>;
let shown: Shown;
/** Every change asked for, as [ticket, version, text]. */
let asked: unknown[][];
let refuse: string | null;
beforeEach(async () => {
  asked = [];
  refuse = null;
  shown = await coreWindow(7, 8);
  const { engine } = shown;
  const plain = engine.board.bind(engine);
  const taste = [{ ...TASTE, attempt: 1, place: 0, current: 0, picked: 1, went: "missed" }];
  const words = { changes: ["This."], breaks: ["That."], proof: ["So."] };
  engine.board = async () => {
    const board = await plain();
    const plan = (state: string) =>
      state === "approved"
        ? { step: "plans", words, asked: "Keep a copy." }
        : { step: "waits", words, asked: null };
    const tickets = board.tickets.map((one) => ({
      ...one,
      ...(one.state === "in_review" ? { taste } : { plan: plan(one.state) }),
    }));
    return { ...board, tickets };
  };
  const changePlan = async (key: { number: number }, version: string, text: string) => {
    if (refuse) throw new Error(`Engine answered 409: {"error":"${refuse}"}`);
    asked.push([key.number, version, text]);
    engine.tickets.set(key.number, "approved");
  };
  const unapprove = async (key: { number: number }) => {
    engine.writes.push(`unapprove #${key.number}`);
    engine.tickets.set(key.number, "awaiting_approval");
  };
  Object.assign(engine, { changePlan, unapprove });
  await wait(1_000);
  await shown.select(7);
});
afterEach(closeCore);

const form = () => shown.view().ticket?.plan?.form;
const type = (text: string) => shown.press({ do: "typePlan", text });

test("sends what is typed, with the plan the user saw", async () => {
  await type("  Keep a copy. ");
  expect(form()).toEqual({ text: "  Keep a copy. ", busy: false, canSend: true });
  await shown.press({ do: "changePlan" }, { do: "changePlan" });
  expect(asked).toEqual([[7, "v", "Keep a copy."]]);
  shown.engine.tickets.set(7, "awaiting_approval");
  await wait(1_000);
  expect(form()?.text).toBe("");
});

test("has the text back once the change is undone, for the user to put right", async () => {
  await type("Keep a copy.");
  await shown.press({ do: "changePlan" });
  await shown.press({ do: "ticket", action: "undo" });
  expect(shown.engine.writes).toEqual(["unapprove #7"]);
  expect(form()).toEqual({ text: "Keep a copy.", busy: false, canSend: true });
});

test("lets a pick go that couldn't be made, and Alfred asks nothing, as he does after Send back", async () => {
  shown.engine.tickets.set(7, "in_review");
  await wait(1_000);
  await shown.press({ do: "ticket", action: "keep" });
  expect(shown.engine.writes).toEqual(["sendBack #7"]);
  expect(shown.view().panel).toBeNull();
});

test("sends nothing while nothing is typed", async () => {
  await type("   ");
  expect(form()?.canSend).toBe(false);
  await shown.press({ do: "changePlan" });
  expect(asked).toEqual([]);
});

test("keeps what is typed with its own ticket, and through a refresh", async () => {
  await type("Keep a copy.");
  await shown.select(8);
  expect(form()?.text).toBe("");
  await type("Do less.");
  await wait(3_000);
  expect(form()?.text).toBe("Do less.");
  await shown.select(7);
  expect(form()?.text).toBe("Keep a copy.");
});

test("keeps it when the engine refuses, and says why", async () => {
  refuse = "the plan changed since you saw it";
  await type("Keep a copy.");
  await shown.press({ do: "changePlan" });
  expect(shown.view().notice?.text).toContain("Couldn't change the plan of #7: the plan changed");
  expect(form()?.text).toBe("Keep a copy.");
});
