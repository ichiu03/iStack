// What the window makes of the drafts that agents' reports led to: what it offers for each, what the
// user has going on with one, and that no press or typed word of theirs is lost or counts twice.
// On screen: e2e/agent-drafts.spec.ts.
import { describe, expect, it } from "vitest";
import {
  type AgentDraft,
  type AgentDraftEdit,
  type AgentDrafts,
  type CallsView,
  LOOKS,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { callPart } from "../src/window/core-call.ts";
import { problemsPart } from "../src/window/core-problems.ts";
import { type DraftAction, IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60_000;
const at = (ago: number) => new Date(NOW - ago).toISOString();

const draft = (over: Partial<AgentDraft> = {}): AgentDraft => ({
  ...{ id: "a", from: { number: 7, title: "Issue 7" }, changes: 7, state: "ready" },
  ...{ title: "Fix the start page", body: "### Goal\nIt says how.", what: "It names the page." },
  ...{ facts: ["Type: docs"], said: "The page is gone.", also: [], note: null, version: "v1" },
  ...{ at: at(60_000), ...over },
});
const spotted = (over: Partial<AgentDraft> = {}) =>
  draft({ id: "b", changes: null, title: "Search is slow", ...over });
const RAW: Partial<AgentDraft> = {
  ...{ state: "raw", body: null, version: null, what: null, facts: [] },
};

function part(...first: AgentDraft[]) {
  const answer = (...drafts: AgentDraft[]): AgentDrafts => ({ drafts, already: [] });
  const engine = { now: answer(...first), read: null as Promise<AgentDrafts> | null };
  const sent: string[] = [];
  const clock = { now: NOW };
  /** What the engine answers each press with: a refusal, or the drafts there are then. */
  const does = { next: async (): Promise<AgentDrafts> => engine.now };
  const press = (name: string) => (body: object) => {
    sent.push(`${name} ${Object.values(body).join(" ")}`);
    return does.next();
  };
  const focused: string[] = [];
  const mine = problemsPart({
    bridge: {
      drafts: () => engine.read ?? Promise.resolve(engine.now),
      ...{ draftFile: press("file"), draftDrop: press("drop"), draftRetry: press("retry") },
      draftEdit: press("edit") as (edit: AgentDraftEdit) => Promise<AgentDrafts>,
    },
    ...{ changed: () => {}, focus: (one) => focused.push(one), now: () => clock.now },
  });
  const shown = () => mine.view((number) => (number === 7 ? "octo/demo#7" : null)).reported;
  return {
    ...{ ...mine, engine, sent, clock, does, focused, answer, shown },
    act: (action: DraftAction, id = "a") => mine.handlers.draft({ do: "draft", id, action }),
    type: (field: "title" | "body", text: string) =>
      mine.handlers.typeDraft({ do: "typeDraft", id: "a", field, text }),
    async read(...drafts: AgentDraft[]) {
      engine.now = answer(...drafts);
      await mine.poll();
    },
  };
}

const offered = (one: ReturnType<typeof part>) =>
  one.shown()[0]?.buttons.map(({ action, label }) => `${action}: ${label}`);

describe("a draft an agent's report led to", () => {
  it("says what it is, whose words are whose, and what the user can do", async () => {
    const one = part(draft({ also: [{ number: 8, said: "Gone here too." }] }), spotted());
    await one.poll();
    const [wrong, other] = one.shown();
    expect(wrong).toMatchObject({
      ...{
        kind: "Corrects #7: its agent says it can't be done as it is",
        from: { number: "#7", ticket: "octo/demo#7" },
      },
      said: [
        { who: "The agent on #7, in its own words", text: "The page is gone." },
        { who: "The agent on #8, in its own words", text: "Gone here too." },
      ],
    });
    expect(offered(one)).toEqual(["file: File it and start", "change: Change it", "drop: Drop it"]);
    expect(other).toMatchObject({
      kind: "A new ticket, from the agent on #7",
      buttons: [{ label: "File it" }, {}, {}],
    });
  });

  it("offers no yes while there is only what the agent said", async () => {
    const one = part(draft(RAW));
    await one.poll();
    expect(one.shown()[0]?.kind).toBe("#7: its agent says it can't be done as it is");
    expect(offered(one)).toEqual(["retry: Have Alfred try again", "drop: Drop it"]);
    await one.act("file");
    await one.act("change");
    expect(one.sent).toEqual([]);
    expect(one.shown()[0]?.typing).toBeNull();
    await one.read(draft({ ...RAW, state: "waiting" }));
    expect(offered(one)).toEqual(["drop: Drop it"]);
  });

  it("is filed by one yes, to the version on show, however often it is pressed", async () => {
    const one = part(draft());
    await one.poll();
    one.engine.now = one.answer(draft({ state: "filing", version: null }));
    await Promise.all([one.act("file"), one.act("file")]);
    expect(one.sent).toEqual(["file a v1"]);
    expect(one.shown()[0]).toMatchObject({ busy: true, buttons: [] });
  });

  it("takes no yes in the second after it changed, which was meant for the words before", async () => {
    const one = part(draft());
    await one.poll();
    await one.read(draft({ body: "### Goal\nOther words.", version: "v2" }));
    await one.act("file");
    expect(one.sent).toEqual([]);
    expect(one.shown()[0]?.problem).toBe("It just changed. Read it, then press again.");
    one.clock.now += 1_000;
    await one.act("file");
    expect(one.sent).toEqual(["file a v2"]);
  });

  it("is dropped only when the user says so twice", async () => {
    const one = part(draft());
    await one.poll();
    await one.act("drop");
    expect(offered(one)).toEqual(["drop: Drop it for good", "leave: Keep it"]);
    await one.act("leave");
    expect(offered(one)).toHaveLength(3);
    await one.act("drop");
    one.engine.now = one.answer();
    await one.act("drop");
    expect(one.sent).toEqual(["drop a"]);
    expect(one.shown()).toEqual([]);
  });
});

describe("changing one", () => {
  it("starts from its text, and sends what was typed with the version it was typed over", async () => {
    const one = part(draft());
    await one.poll();
    await one.act("change");
    expect(one.focused).toEqual([`[data-testid="${IDS.reportedTitle}"][data-id="a"]`]);
    one.type("title", "Mine");
    expect(one.shown()[0]).toMatchObject({
      ...{ title: "Fix the start page", typing: { title: "Mine", body: "### Goal\nIt says how." } },
      buttons: [{ action: "save" }, { action: "leave" }],
    });
    one.engine.now = one.answer(draft({ title: "Mine", version: "v2" }));
    await one.act("save");
    expect(one.sent).toEqual(["edit a Mine ### Goal\nIt says how. v1"]);
    expect(one.shown()[0]).toMatchObject({ title: "Mine", typing: null });
    await one.act("file"); // their own change is no news to them
    expect(one.sent[1]).toBe("file a v2");
  });

  it("keeps the words when it is refused, and says why", async () => {
    const one = part(draft());
    await one.poll();
    await one.act("change");
    one.type("body", "Mine");
    const why = "this draft changed since you saw it: read it again";
    one.does.next = () => Promise.reject(new Error(`Engine answered 409: {"error":"${why}"}`));
    await one.read(draft({ version: "v2" }));
    await one.act("save");
    expect(one.shown()[0]).toMatchObject({
      ...{ problem: `Not done: ${why}`, typing: { body: "Mine" }, busy: false },
    });
    // Having been told, a second save is over what it has become.
    await one.act("save");
    expect(one.sent[1]).toMatch(/ v2$/);
  });

  it("keeps the words when the draft goes meanwhile, until the user lets them go", async () => {
    const one = part(draft());
    await one.poll();
    await one.act("change");
    one.type("body", "Mine");
    await one.read();
    expect(one.shown()[0]).toMatchObject({
      ...{ typing: { body: "Mine" }, problem: expect.stringContaining("still here to copy") },
      buttons: [{ action: "leave" }],
    });
    await one.act("leave");
    expect(one.shown()).toEqual([]);
  });
});

describe("reading them", () => {
  it("keeps the last ones while the engine doesn't answer, and drops an answer overtaken", async () => {
    const one = part(draft());
    await one.poll();
    one.engine.read = Promise.reject(new Error("fetch failed"));
    await one.poll();
    expect(one.shown()).toHaveLength(1);
    let late = (_: AgentDrafts) => {};
    one.engine.read = new Promise((done) => (late = done));
    const reading = one.poll();
    await one.act("drop");
    one.engine.now = one.answer();
    await one.act("drop");
    late(one.answer(draft()));
    await reading;
    expect(one.shown()).toEqual([]);
  });

  it("leads there from the ticket whose agent reported it, for as long as it waits", async () => {
    const one = part(spotted(), draft());
    await one.poll();
    expect(one.on(7)).toBe("See Alfred's corrected ticket");
    expect(one.on(8)).toBeNull();
    await one.read(spotted({ from: { number: 8, title: "" } }), draft(RAW));
    expect(one.on(7)).toBe("See the problem its agent reported");
    one.handlers.showDrafts({ do: "showDrafts", number: 8 });
    expect(one.shown().map(({ open }) => open)).toEqual([true, false]);
    await one.read(spotted(), spotted({ id: "c" }));
    expect(one.on(7)).toBe("See the 2 problems its agent reported");
    await one.read(spotted({ state: "filed" }));
    expect(one.on(7)).toBeNull();
  });
});

describe("in the card of what the calls saved", () => {
  async function card(calls: CallsView, ...drafts: AgentDraft[]) {
    const one = part(...drafts);
    const bridge = { calls: async () => calls, answerCall: async () => calls };
    const all = callPart({ bridge, problems: one, changed: () => {} });
    await Promise.all([one.poll(), all.poll()]);
    return { ...all, one, view: () => all.view(NOW, (number) => `octo/demo#${number}`) };
  }
  const NO_CALL: CallsView = { intakes: [], passed: [] };

  it("they show without a call, under a name that fits, and nothing does without them", async () => {
    expect((await card(NO_CALL)).view()).toBeNull();
    const { view } = await card(NO_CALL, draft(), spotted());
    expect(view()).toMatchObject({ name: "From your agents", summary: "2 problems", open: true });
    const questions = [{ text: "Which?", answer: null }];
    const intake = {
      ...{ id: "one", name: "2026-12-24-theme", saved_at: at(0), answered: [], drafts: [] },
      jobs: [{ title: "Theme", note: null, questions }],
    };
    expect((await card({ intakes: [intake], passed: [] }, draft())).view()).toMatchObject({
      ...{ name: "Your call", summary: "1 open question, 1 problem from agents" },
    });
  });

  it("old ones wait folded, and a new one unfolds what the user folded away", async () => {
    const { view, handlers, unfold, one } = await card(NO_CALL, draft({ at: at(DAY + 1) }));
    expect(view()?.open).toBe(false);
    await one.read(draft(), spotted());
    expect(view()?.open).toBe(true);
    handlers.foldCall();
    expect(view()?.open).toBe(false);
    await one.read(draft(), spotted(), spotted({ id: "c" }));
    expect(view()?.open).toBe(true);
    handlers.foldCall();
    view();
    unfold();
    expect(view()?.open).toBe(true);
  });

  it.each(LOOKS)("%s draws every part of one, and the way there on its ticket", async (look) => {
    const { view, one } = await card(NO_CALL, draft({ note: "Not filed: GitHub is away." }));
    one.handlers.showDrafts({ do: "showDrafts", number: 7 });
    const waiting = lookViews(look).waiting;
    if (!waiting?.ticket) throw new Error("no view");
    const ticket = { ...waiting.ticket, reported: one.on(7) };
    const drawn = () => drawView({ ...waiting, ticket, call: view() });
    const says = (id: string) => drawn().by(id).map(words).join();
    expect(says(IDS.reportedFold)).toContain("Fix the start page");
    expect(says(IDS.reportedNote)).toBe("Not filed: GitHub is away.");
    expect(says(IDS.reportedWhat)).toBe("It names the page.");
    expect(says(IDS.reportedFacts)).toBe("Type: docs");
    expect(says(IDS.reportedBody)).toBe("### Goal\nIt says how.");
    expect(says(IDS.reportedSaid)).toBe("The agent on #7, in its own wordsThe page is gone.");
    const { by, press } = drawn();
    expect(press(by(IDS.reportedAction)[0])).toEqual([{ do: "draft", id: "a", action: "file" }]);
    expect(press(by(IDS.reportedFrom)[0])).toEqual([{ do: "select", ticket: "octo/demo#7" }]);
    expect(press(by(IDS.openDrafts)[0])).toEqual([{ do: "showDrafts", number: 12 }]);
    await one.act("change");
    for (const id of [IDS.reportedTitle, IDS.reportedText]) expect(drawn().by(id)).toHaveLength(1);
  });
});
