// What the window makes of the rough versions Alfred makes: what it offers for each, where a press that
// came to nothing is told, and what the card, a ticket and the catch-up say of them.
// On screen: e2e/rough.spec.ts.
import { describe, expect, it } from "vitest";
import type { CallsView, CatchUp, RoughView, RoughWork } from "../../engine/src/api.ts";
import { callPart } from "../src/window/core-call.ts";
import { reportPanelView } from "../src/window/core-report-view.ts";
import { roughButtons, roughPart } from "../src/window/core-rough.ts";
import { firstState } from "../src/window/core-state.ts";
import type { RoughAction } from "../src/window/view.ts";

const AT = "2026-12-24T12:00:00Z";
const NOW = Date.parse(AT) + 60_000;
const work = (over: Partial<RoughWork> = {}): RoughWork => ({
  ...{ id: "rough-0000000a", kind: "sketch", title: "The list", state: "done", note: null, at: AT },
  ...{ says: "Take the wide one.", page: true, on_call: true, ...over },
});
const seen = (...rough: RoughWork[]): RoughView => ({ repo: "owner/repo", left: null, rough });
const NO_CALL: CallsView = { intakes: [], passed: [] };

async function part(...first: RoughWork[]) {
  const engine = { now: seen(...first), refuse: null as Error | null };
  const sent: string[] = [];
  const failed: string[] = [];
  const press = async (what: string) => {
    sent.push(what);
    if (engine.refuse) throw engine.refuse;
  };
  const mine = roughPart({
    bridge: {
      rough: async () => engine.now,
      roughSay: (says, id) => press(`${says} ${id}`).then(() => engine.now),
      roughOpen: (id) => press(`open ${id}`),
    },
    ...{ changed: () => {}, failed: (why) => failed.push(why) },
  });
  const bridge = { calls: async () => NO_CALL, answerCall: async () => NO_CALL };
  const calls = callPart({ bridge, rough: mine, changed: () => {} });
  await mine.poll();
  return {
    ...{ ...mine, engine, sent, failed, calls },
    card: () => calls.view(NOW),
    act: (action: RoughAction, id = "rough-0000000a") =>
      mine.handlers.rough({ do: "rough", id, action }),
  };
}

const offers = async (over: Partial<RoughWork>) => {
  const [one] = (await part(work(over))).view().made;
  return [one?.kind, one?.buttons.map(({ action, label }) => `${action}: ${label}`)];
};

describe("one that Alfred makes", () => {
  it("offers what can be done with it as it stands", async () => {
    expect(await offers({})).toEqual(["A rough version: done", ["open: Open it", "seen: Got it"]]);
    expect(await offers({ kind: "measure", page: false })).toEqual([
      "A measurement: done",
      ["seen: Got it"],
    ]);
    expect(await offers({ state: "building", says: null, page: false })).toEqual([
      "A rough version: Alfred is making it, and goes on after a call",
      ["stop: Stop it"],
    ]);
    expect(await offers({ state: "failed", says: null, page: false })).toEqual([
      "A rough version: it can't go on",
      ["again: Try again", "stop: Let it go"],
    ]);
  });

  it("shows in the card by itself, which comes back once it is over", async () => {
    const one = await part(work({ state: "building", says: null, page: false }));
    expect(one.card()).toMatchObject({ name: "From Alfred", summary: "1 being made", open: true });
    one.calls.handlers.foldCall();
    expect(one.card()?.open).toBe(false);
    one.engine.now = seen(work());
    await one.poll();
    expect(one.card()).toMatchObject({ summary: "1 made for you", open: true });
    one.engine.now = seen();
    await one.act("seen");
    expect(one.sent).toEqual(["seen rough-0000000a"]);
    expect(one.card()).toBeNull();
  });

  it("says why nothing came of a press, on it, or as a notice when it isn't on show", async () => {
    const one = await part(work());
    one.engine.refuse = new Error("it has no page to open");
    await one.act("open");
    expect(one.card()?.made?.[0]?.problem).toContain("Not done: ");
    expect(one.failed).toEqual([]);
    await one.act("open", "rough-0000000b"); // one a ticket names, long seen
    expect(one.failed).toHaveLength(1);
  });

  it("has a button of its own on the ticket that names it", () => {
    expect(roughButtons([{ id: "rough-0000000a", title: "The list" }])).toEqual([
      { id: "rough-0000000a", label: "Open the rough version: The list" },
    ]);
  });
});

it("is told of in what you missed, with its page, or why it can't go on", () => {
  const none = { waiting: [], merged: [], shipped: [], ready: [], stuck: [], sent_back: [] };
  const by = { plan: 0, money: 0, unknown: 0 };
  const about = { kind: "sketch", title: "The list", at: AT };
  const last = {
    ...{ id: "r", since: AT, made_at: AT, seen: false, empty: false, summary: "", stale: null },
    ...{ ...none, working: [], spent: { usd: 0, by, today_usd: 0, daily_limit_usd: null } },
    rough: [
      { ...about, id: "rough-0000000a", page: true, state: "done", says: "Take the wide one." },
      { ...about, id: "rough-0000000b", page: false, state: "failed", says: "This Mac slept." },
    ],
  } as unknown as CatchUp;
  const state = firstState();
  Object.assign(state.report, { last, read: true });
  const [group, ...others] = reportPanelView(state).report?.groups ?? [];
  expect(others).toEqual([]);
  expect(group?.label).toBe("Made to settle a question");
  expect(group?.entries.map(({ number, title, why }) => [number, title, why])).toEqual([
    ["A rough version:", "The list", "Take the wide one."],
    ["A rough version:", "The list", "It can't go on. This Mac slept."],
  ]);
  expect(group?.entries.flatMap(({ buttons }) => buttons.map(({ intent }) => intent))).toEqual([
    { do: "rough", id: "rough-0000000a", action: "open" },
    { do: "rough", id: "rough-0000000b", action: "again" },
  ]);
});

it("says in the card why what a call asked for isn't there, for as long as it isn't", async () => {
  const one = await part();
  expect(one.card()).toBeNull();
  const left = "What a call asked for waits until iStack is on its repo.";
  one.engine.now = { ...seen(), left };
  await one.poll();
  expect(one.card()?.passed).toEqual([left]);
  one.engine.now = seen();
  await one.poll();
  expect(one.card()).toBeNull();
});
