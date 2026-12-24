// A ticket's decision log in the window's core: what the ticket says of it, and when it is read.
import { afterEach, expect, it, vi } from "vitest";
import type { RunDecisions, TicketDecisions, TicketKey } from "../../engine/src/api.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";
import { IDS } from "../src/window/view.ts";

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
vi.mock("../src/window/h.ts", async () => {
  const { nothingDrawn } = await import("../../test-support/drawn.ts");
  return nothingDrawn;
});
afterEach(closeCore);

const KEPT = { kept: true, note: null };
const RUNS: RunDecisions[] = [
  { attempt: 2, rows: [], note: "The run left none." },
  {
    ...{ attempt: 1, note: "1 line of it can't be read, so not every decision is here." },
    rows: [
      {
        ...{ ts: "2026-12-21", phase: "build", decision: "Read it once", why: "Twice races" },
        ...{ evidence: "", result: "" },
      },
    ],
  },
];

/** A window on #10 and #11, whose board says `said` of #10's logs and whose engine has `read` them. */
async function withLogs(
  said: TicketDecisions | undefined,
  read: (key: TicketKey) => Promise<RunDecisions[]> = async () => RUNS,
) {
  const w = await coreWindow(10, 11);
  const board = w.engine.board.bind(w.engine);
  const decisions = vi.fn(read);
  Object.assign(w.engine, {
    decisions,
    async board() {
      const { tickets, ...rest } = await board();
      const more = (number: number) => (number === 10 && said ? { decisions: said } : {});
      return { ...rest, tickets: tickets.map((one) => ({ ...one, ...more(one.number) })) };
    },
  });
  await w.select(10);
  await wait(2_000);
  return { ...w, decisions };
}

it.each([
  [undefined, null],
  [KEPT, { kept: true, text: "Decision log" }],
  [
    { kept: false, note: "The run left none." },
    { kept: false, text: "No decision log. The run left none." },
  ],
])("a ticket with %j says so", async (said, shown) => {
  const w = await withLogs(said);
  expect(w.view().ticket?.decisions).toEqual(shown);
  expect(w.decisions).not.toHaveBeenCalled(); // only once it is opened
});

it("its button opens every run's log, and has the focus back once it is closed", async () => {
  const w = await withLogs(KEPT);
  await w.press({ do: "openDecisions" });
  expect(w.view()).toMatchObject({ panel: "decisions", ticket: { id: idOf(10) } });
  expect(w.decisions.mock.calls[0]?.[0].number).toBe(10);
  const facts = [
    { label: "Why", text: "Twice races" },
    { label: "Evidence", text: "None given." },
  ];
  expect(w.view().decisions).toEqual({
    ...{ title: "#10 decision log", waiting: null, error: null },
    runs: [
      { id: "2", label: "Run 2", note: "No decision log. The run left none.", rows: [] },
      {
        ...{ id: "1", label: "Run 1", note: RUNS[1]?.note },
        rows: [{ id: "0", decision: "Read it once", tag: "2026-12-21, build", facts }],
      },
    ],
  });
  await w.press({ do: "panel", panel: null });
  expect(w.view().decisions).toBeNull();
  expect(w.has(IDS.openDecisions)).toBe(true);
});

it("follows to the ticket that takes the place of the one on show", async () => {
  const eleven: RunDecisions[] = [{ attempt: 1, rows: [], note: "Of #11." }];
  const w = await withLogs(KEPT, async ({ number }) => {
    if (number === 11) await new Promise((done) => setTimeout(done, 5_000));
    return { 11: eleven, 12: [] }[number] ?? RUNS;
  });
  await w.press({ do: "openDecisions" });
  w.engine.tickets.delete(10); // closed on GitHub
  await wait(4_000);
  const waiting = { title: "#11 decision log", waiting: "Loading…", error: null, runs: [] };
  expect(w.view().decisions).toEqual(waiting);
  await wait(5_000);
  const runs = [{ id: "1", label: "Run 1", note: "No decision log. Of #11.", rows: [] }];
  expect(w.view().decisions).toEqual({ ...waiting, waiting: null, runs });
  w.engine.tickets.set(12, "awaiting_approval"); // which has never run
  w.engine.tickets.delete(11);
  await wait(4_000);
  const never = "No run has left a decision log yet.";
  expect(w.view().decisions).toEqual({
    ...{ title: "#12 decision log", waiting: never, error: null, runs: [] },
  });
  w.engine.tickets.delete(12);
  await wait(4_000);
  const none = { title: "Decision log", waiting: null, error: null, runs: [] };
  expect(w.view().decisions).toEqual(none);
});

it("one that can't be read says so, and one that comes late never shows on another ticket", async () => {
  const w = await withLogs(KEPT, async ({ number }) => {
    if (number === 10) await new Promise((done) => setTimeout(done, 500));
    if (number === 10) return RUNS;
    throw new Error("gone");
  });
  await w.press({ do: "openDecisions" });
  expect(w.view().decisions).toMatchObject({ waiting: "Loading…", runs: [] });
  await w.select(11);
  await wait(1_000);
  const { title, error, runs } = w.view().decisions ?? {};
  expect([title, runs]).toEqual(["#11 decision log", []]);
  expect(error).toMatch(/^Couldn't read the decision log: /);
});
