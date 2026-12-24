// The box that says what to change in a plan: what is typed stays with its ticket, goes to the engine
// with the plan the user saw, and is kept when the engine refuses it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";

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
  const words = { changes: ["This."], breaks: ["That."], proof: ["So."] };
  engine.board = async () => {
    const board = await plain();
    const plan = { step: "waits", words, asked: null };
    const tickets = board.tickets.map((one) =>
      one.state === "awaiting_approval" ? { ...one, plan } : one,
    );
    return { ...board, tickets };
  };
  const changePlan = async (key: { number: number }, version: string, text: string) => {
    if (refuse) throw new Error(`Engine answered 409: {"error":"${refuse}"}`);
    asked.push([key.number, version, text]);
    engine.tickets.set(key.number, "approved");
  };
  Object.assign(engine, { changePlan });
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
