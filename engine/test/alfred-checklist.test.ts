// A question whose answers can all be true: the user ticks what applies. Over the engine's real routes
// with a fake claude: what he is asked to say, what the window gets, and what of the answer reaches him.
import { afterEach, describe, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  type ClaudeCall,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { type AlfredState, ROUTES } from "../src/api.ts";
import type { Schema } from "../src/review/result.ts";
import { writeVoice } from "../src/settings.ts";

let a: AlfredWorld;
afterEach(() => a.close());

const CHOICES = ["Inside a list", "Across lists", "In the archive"];
const tickAll = (over: object = {}, choices = CHOICES) => {
  const asked = question("Where should search work?", choices);
  const recommended = ["Across lists", "Inside a list"];
  return { ...asked, question: { ...asked.question, kind: "tick_all", recommended, ...over } };
};

/** What the user answered, as his next run was told it. */
async function told(call = 1): Promise<object | undefined> {
  const stdin = (await a.claudeCalls())[call]?.stdin ?? "";
  const list = /oldest first \(JSON\):\n(\[[\s\S]*?\n\])/.exec(stdin)?.[1] ?? "[]";
  return (JSON.parse(list) as object[]).at(-1);
}

const flag = (call: ClaudeCall | undefined, name: string) =>
  call?.args[call.args.indexOf(name) + 1] ?? "";
const questionOf = (call: ClaudeCall | undefined) =>
  (JSON.parse(flag(call, "--json-schema")) as Schema).properties?.question;

/** Asked that question, ready to be answered. */
async function asked(answer: object = tickAll()) {
  a = await alfredWorld([{ answer }, { answer: drafts("Search") }]);
  const state = await a.say("make search work");
  const about = { request: state.request, question: state.question?.id };
  const reply = async (body: object) => {
    const got = await a.call(ROUTES.alfredSend, { ...about, ...body });
    await a.alfred.idle();
    return { ...got, state: (await a.state()) as AlfredState };
  };
  return { state, about, reply };
}

describe("what he asks", () => {
  it("the window hears that all may be true, and which he recommends, in the question's order", async () => {
    const { state } = await asked();
    expect(state).toMatchObject({
      phase: "asking",
      question: {
        ...{ text: "Where should search work?", choices: CHOICES, kind: "tick_all" },
        recommended: ["Inside a list", "Across lists"],
      },
    });
  });

  it("one that takes a single choice says so, and marks none", async () => {
    const { state } = await asked(tickAll({ kind: "pick_one" }));
    expect(state.question).toEqual({
      ...{ id: expect.any(String), text: "Where should search work?" },
      ...{ choices: CHOICES, kind: "pick_one" },
    });
  });

  it("when the user types he must say which kind it is; tick-all is his default", async () => {
    await asked();
    const [call] = await a.claudeCalls();
    expect(questionOf(call)?.required).toEqual(["text", "choices", "kind", "recommended"]);
    const prompt = flag(call, "--append-system-prompt").replace(/\s+/g, " ");
    expect(prompt).toContain('"tick_all" is your default');
    expect(prompt).toContain('"pick_one" is only for choices that exclude each other');
  });

  it("a recommendation that isn't one of the choices goes back to him, and is left out in the end", async () => {
    a = await alfredWorld([{ answer: tickAll({ recommended: ["Everywhere", "Across lists"] }) }]);
    const state = await a.say("make search work");
    expect((await a.claudeCalls())[1]?.stdin).toContain('"recommended" must repeat choices');
    expect(state.question).toMatchObject({ kind: "tick_all", recommended: ["Across lists"] });
  });

  it("on a call nothing changes: no choices, no kind, and he isn't asked for one", async () => {
    a = await alfredWorld([{ answer: tickAll() }]);
    await writeVoice(a.file("settings"), "on");
    const { question: spoken } = await a.say("make search work");
    expect(spoken).toEqual({
      ...{ id: expect.any(String), text: "Where should search work?", choices: [] },
    });
    const [call] = await a.claudeCalls();
    expect(Object.keys(questionOf(call)?.properties ?? {})).toEqual(["text", "choices"]);
    expect(flag(call, "--append-system-prompt")).not.toContain("tick_all");
  });
});

describe("what the user answers", () => {
  it("every tick reaches him, in the question's order, with the words typed beside them, as one answer", async () => {
    const { reply } = await asked();
    const { status, state } = await reply({
      ...{ text: "and make it fast", ticked: ["In the archive", "Inside a list"] },
    });
    expect(status).toBe(200);
    const [ticked, unticked] = [["Inside a list", "In the archive"], ["Across lists"]];
    expect(state.messages.filter(({ from }) => from === "user")).toMatchObject([
      { text: "make search work" },
      { text: "and make it fast", ticked, unticked },
    ]);
    expect(await told()).toEqual({ from: "user", text: "and make it fast", ticked, unticked });
    expect(await a.claudeCalls()).toHaveLength(2);
    expect(state.phase).toBe("drafted");
  });

  it("ticks alone are an answer, and so are words with none ticked", async () => {
    const one = await asked();
    expect((await one.reply({ text: "", ticked: ["Across lists"] })).status).toBe(200);
    expect(await told()).toMatchObject({ text: "", ticked: ["Across lists"] });
    await a.close();
    const other = await asked();
    expect((await other.reply({ text: "Nowhere yet", ticked: [] })).status).toBe(200);
    expect(await told()).toMatchObject({ text: "Nowhere yet", ticked: [], unticked: CHOICES });
  });

  it.each<[string, object, string]>([
    ["nothing at all", { text: "", ticked: [] }, "text is missing"],
    ["a choice he didn't offer", { text: "x", ticked: ["Everywhere"] }, "isn't one of the choices"],
    ["something else than a list", { text: "x", ticked: "Across lists" }, "ticked must be a list"],
    ["ticks for no question", { text: "x", ticked: ["Across lists"], question: null }, "question"],
  ])("%s is refused, and the question still stands", async (_what, body, why) => {
    const { reply, about } = await asked();
    const got = await reply(body);
    expect(got.status).toBe(400);
    expect(JSON.stringify(got.body)).toContain(why);
    expect(got.state).toMatchObject({ phase: "asking", question: { id: about.question } });
  });

  it("ticks for a question that takes one choice are refused", async () => {
    const { reply } = await asked(question("Which?"));
    const got = await reply({ text: "", ticked: ["Yes"] });
    expect(got).toMatchObject({ status: 400, state: { phase: "asking" } });
  });

  it("sent twice it counts once, and one for a question that has changed is refused", async () => {
    a = await alfredWorld([
      { answer: tickAll() },
      { answer: tickAll({}, ["On phones", "Across lists"]) },
    ]);
    const { request, question: first } = await a.say("make search work");
    const answer = { text: "", ticked: ["Across lists"], request, question: first?.id };
    const both = await Promise.all([
      a.call(ROUTES.alfredSend, answer),
      a.call(ROUTES.alfredSend, answer),
    ]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    await a.alfred.idle();
    expect(await a.call(ROUTES.alfredSend, answer)).toMatchObject({
      ...{ status: 409, body: { error: "Alfred has moved on from that question" } },
    });
    const { phase, messages } = await a.state();
    expect(phase).toBe("asking");
    expect(messages.filter(({ from }) => from === "user")).toHaveLength(2);
  });
});

it("a conversation saved before there were kinds still opens, and takes its one choice", async () => {
  a = await alfredWorld([{ answer: question("Which?") }, { answer: drafts("One") }]);
  await a.say("a thing");
  const { id, text, choices } = a.store((store) => {
    const saved = store.alfredRequest(REPO);
    if (!saved?.question) throw new Error("nothing was saved");
    const { id, text, choices } = saved.question;
    const messages = saved.messages.map(({ from, text, at }) => ({ from, text, at }));
    store.putAlfredRequest({ ...saved, question: { id, text, choices }, messages }, "2026-12-01");
    return { id, text, choices };
  });
  const opened = await a.state();
  expect(opened).toMatchObject({ phase: "asking", question: { id, text, choices } });
  const { request } = opened;
  const { status } = await a.call(ROUTES.alfredSend, { text: "Yes", request, question: id });
  expect(status).toBe(200);
  await a.alfred.idle();
  expect(await a.state()).toMatchObject({ phase: "drafted" });
  expect(await told()).toEqual({ from: "user", text: "Yes" });
});
