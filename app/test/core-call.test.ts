// What the window makes of the calls the engine reads: when it is open, what it says when that fails,
// and that no late answer of the engine undoes what the user did. On screen: e2e/call.spec.ts.
import { describe, expect, it } from "vitest";
import type { CallAnswer, CallsView } from "../../engine/src/api.ts";
import { callPart } from "../src/window/core-call.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60_000;

const calls = (answer: string | null = null, id = "one", at = NOW - 120_000): CallsView => ({
  intakes: [
    {
      ...{ id, name: "2026-12-24-theme", saved_at: new Date(at).toISOString() },
      jobs: [{ title: "Theme", note: null, questions: [{ text: "Which?", answer }] }],
      ...{ answered: [], drafts: [{ number: "01", title: "Add it", goal: null }] },
    },
  ],
  passed: [],
});

const refused = () =>
  Promise.reject(new Error('Engine answered 500: {"error":"your drafts can\'t be opened"}'));

function part(first: CallsView) {
  const engine = {
    read: async (): Promise<CallsView> => first,
    answer: async (_: CallAnswer): Promise<CallsView> => calls("All"),
  };
  const bridge = {
    calls: () => engine.read(),
    answerCall: (one: CallAnswer) => engine.answer(one),
  };
  const mine = callPart({ bridge, changed: () => {} });
  const question = () => mine.view(NOW)?.intakes[0]?.jobs[0]?.questions[0];
  const type = (text: string) => {
    const id = question()?.id ?? "";
    mine.handlers.typeCallAnswer({ do: "typeCallAnswer", id, text });
    return () => mine.handlers.sendCallAnswer({ do: "sendCallAnswer", id });
  };
  return { ...mine, engine, question, type };
}

describe("what the calls saved", () => {
  it("is nothing before anything is, and open once something fresh is there", async () => {
    const one = part(calls());
    expect(one.view(NOW)).toBeNull();
    await one.poll();
    expect(one.view(NOW)).toMatchObject({ open: true, summary: "1 open question, 1 draft" });
    expect(one.view(NOW)?.intakes[0]?.saved).toBe("Saved 2 minutes ago");
  });

  it("comes up folded when it was saved over a day ago, or when all was passed over", async () => {
    const old = part(calls(null, "one", NOW - DAY - 1));
    await old.poll();
    expect(old.view(NOW)?.open).toBe(false);
    old.handlers.foldCall();
    expect(old.view(NOW)?.open).toBe(true);
    const none = part({ intakes: [], passed: ["Passed over x: it is a link."] });
    await none.poll();
    expect(none.view(NOW)).toMatchObject({ open: false, summary: "Nothing to show" });
  });

  it("stays when the engine doesn't answer, and says why when it can't read it", async () => {
    const one = part(calls());
    await one.poll();
    one.engine.read = () => Promise.reject(new Error("fetch failed"));
    await one.poll();
    expect(one.view(NOW)).toMatchObject({ error: null, summary: "1 open question, 1 draft" });
    one.engine.read = refused;
    await one.poll();
    expect(one.view(NOW)).toMatchObject({ error: "your drafts can't be opened" });
    expect(one.view(NOW)?.intakes).toHaveLength(1);
  });

  it("isn't asked an answered question again by a read that started before the answer", async () => {
    const one = part(calls());
    await one.poll();
    const send = one.type("All");
    let late = (_: CallsView) => {};
    one.engine.read = () => new Promise((done) => (late = done));
    const reading = one.poll();
    await send();
    late(calls());
    await reading;
    expect(one.question()).toMatchObject({ answer: "All", typed: "" });
  });

  it("sends an answer once, however often it is pressed, and keeps it when that fails", async () => {
    const one = part(calls());
    await one.poll();
    const send = one.type("All");
    let sent = 0;
    one.engine.answer = () => {
      sent += 1;
      return refused();
    };
    await Promise.all([send(), send()]);
    expect(sent).toBe(1);
    expect(one.question()).toMatchObject({
      ...{ typed: "All", sending: false, problem: "Not saved: your drafts can't be opened" },
    });
  });

  it("says that answers wait when nothing else is left", async () => {
    const [intake] = calls().intakes;
    const left = { jobs: [], drafts: [], answered: [{ question: "Which?", answer: "All" }] };
    const one = part({ intakes: intake ? [{ ...intake, ...left }] : [], passed: [] });
    await one.poll();
    expect(one.view(NOW)).toMatchObject({ open: true, summary: "1 answer waiting" });
  });

  it("keeps each folder in its place while an answer is being typed, and then sorts them", async () => {
    const saves = (...ids: string[]): CallsView => ({
      ...{ intakes: ids.flatMap((id) => calls(null, id).intakes), passed: [] },
    });
    const one = part(saves("a", "b", "c"));
    const reads = async (...ids: string[]) => {
      one.engine.read = async () => saves(...ids);
      await one.poll();
      return one.view(NOW)?.intakes.map(({ id }) => id);
    };
    await one.poll();
    const send = one.type("Al");
    expect(await reads("new", "c", "b", "a")).toEqual(["a", "b", "c", "new"]);
    expect(await reads("newer", "new", "c", "b")).toEqual(["a", "b", "c", "new", "newer"]);
    expect(one.question()).toMatchObject({ typed: "Al" });
    one.engine.answer = async () => saves("newer", "new", "c", "b");
    await send();
    expect(one.view(NOW)?.intakes.map(({ id }) => id)).toEqual(["newer", "new", "c", "b"]);
  });

  it("says a dropped question can still be sent while its folder is there", async () => {
    const one = part(calls());
    await one.poll();
    one.type("Al");
    const [intake] = calls().intakes;
    one.engine.read = async () => ({
      intakes: intake ? [{ ...intake, jobs: [] }] : [],
      passed: [],
    });
    await one.poll();
    expect(one.question()?.problem).toMatch(/^Your call no longer asks this. Send it/);
  });

  it("keeps what is being typed when its whole folder is done with", async () => {
    const one = part(calls());
    await one.poll();
    one.type("Al");
    one.engine.read = async () => ({ intakes: [], passed: [] });
    await one.poll();
    expect(one.view(NOW)).toMatchObject({ open: true, summary: "1 answer not sent" });
    expect(one.question()).toMatchObject({
      ...{ text: "Which?", typed: "Al" },
      problem: "Your call is done with this. Say it on the call if it still counts.",
    });
    one.handlers.foldCall();
    expect(one.view(NOW)?.open).toBe(false);
    one.handlers.foldCall();
    expect(one.view(NOW)?.open).toBe(true);
    one.type("");
    expect(one.view(NOW)).toBeNull();
  });
});
