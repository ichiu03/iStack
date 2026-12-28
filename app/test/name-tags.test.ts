// Agents' name tags in the window: who a card and a page say is on a ticket, and the settings' list
// of names, by its intents, with an engine and a focus the test plays.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTag, BoardTicket } from "../../engine/src/api.ts";
import { cleanNames } from "../../engine/src/names.ts";
import { pageLists } from "../../test-support/page-lists.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { namesPart, namesView } from "../src/window/core-tags.ts";
import { buildView } from "../src/window/core-view.ts";

const shownIn = (state: State) => buildView(state, {} as never, 0);

describe("who is on a ticket", () => {
  const said = (agents: { builder?: AgentTag; reviewer?: AgentTag }) => {
    const brief = { goal: null, reasoning: null, done: [], text: null };
    const ticket = { state: "merged", category: "shipped", brief, ...agents } as unknown;
    const reviews = { state: "on" as const, why: null };
    const tickets = [ticket as BoardTicket];
    const board = { repo: "o/r", tickets, ...pageLists(tickets), shipped: 1, choices: [], reviews };
    const { groups, ticket: page } = shownIn({ ...firstState(), board });
    const agent = groups.flatMap((group) => group.cards)[0]?.agent;
    return { agent, page: page?.agents.map(({ role, label, name }) => [role, label, name]) };
  };
  const tag = (name: string, working = false): AgentTag => ({ name, working });

  it("is, on its card, only who is at work now", () => {
    expect(said({ builder: tag("Bob", true) }).agent).toBe("Bob");
    expect(said({ builder: tag("Bob"), reviewer: tag("Lucy", true) }).agent).toBe("Lucy");
    expect(said({ builder: tag("Bob"), reviewer: tag("Lucy") }).agent).toBeNull();
    expect(said({}).agent).toBeNull();
  });

  it("is, on its page, who built it, then who reviewed it, or is doing so", () => {
    expect(said({ builder: tag("Bob"), reviewer: tag("Lucy") }).page).toEqual([
      ["builder", "Built by", "Bob"],
      ["reviewer", "Reviewed by", "Lucy"],
    ]);
    expect(said({ builder: tag("Bob"), reviewer: tag("Lucy", true) }).page).toEqual([
      ["builder", "Built by", "Bob"],
      ["reviewer", "Being reviewed by", "Lucy"],
    ]);
    expect(said({ builder: tag("Bob", true) }).page).toEqual([
      ["builder", "Being built by", "Bob"],
    ]);
    expect(said({}).page).toEqual([]); // work from before agents had names
  });
});

describe("the list of names in the settings", () => {
  beforeEach(() => vi.stubGlobal("CSS", { escape: (text: string) => text }));
  afterEach(() => vi.unstubAllGlobals());

  /** The list as the window has it: `saves` are the lists sent, and `answer` plays the engine. */
  function list(...names: string[]) {
    const state = { ...firstState(), names: { names, starting: false } };
    const saves: string[][] = [];
    const engine = { answer: async (sent: string[]) => sent };
    const focused: string[] = [];
    const part = namesPart({
      ...{ state, changed: () => {}, focus: (selector) => void focused.push(selector) },
      async save(sent, keep) {
        saves.push(sent);
        keep({ names: await engine.answer(sent), starting: false });
      },
    });
    const view = () => shownIn(state).settings.names;
    return { state, part, view, saves, engine, focused };
  }

  it("keeps what is typed, and adds it only when there is something to add", async () => {
    const { part, view, saves, state } = list("Bob");
    expect(view()).toMatchObject({ list: ["Bob"], text: "", canAdd: false });
    part.typeName({ do: "typeName", text: "  " });
    expect(view()).toMatchObject({ text: "  ", canAdd: false });
    await part.addName();
    expect(saves).toEqual([]);
    part.typeName({ do: "typeName", text: "Zed" });
    expect(view().canAdd).toBe(true);
    await part.addName();
    expect(saves).toEqual([["Bob", "Zed"]]);
    expect(view()).toMatchObject({ list: ["Bob", "Zed"], text: "", error: null });
    state.names = null as never; // not read yet
    part.typeName({ do: "typeName", text: "Ann" });
    expect(view()).toMatchObject({ list: [], text: "Ann", canAdd: false });
  });

  it("adds nothing when what is typed holds no name, by the engine's own rule", async () => {
    const { part, view, saves } = list("Bob");
    const canAdd = (text: string) => {
      part.typeName({ do: "typeName", text });
      return view().canAdd;
    };
    for (const text of [",", " , ", "\u200b", "\u3164\u2800", "\u0007"]) {
      expect(canAdd(text), JSON.stringify(text)).toBe(false);
      await part.addName();
      expect(view()).toMatchObject({ text, error: null });
    }
    expect(saves).toEqual([]);
    // Every character up to U+FFFF, and the invisible ones above: tags and variation selectors.
    const differ: string[] = [];
    const state = { ...firstState(), names: { names: [], starting: false } };
    const agrees = (nameText: string) =>
      namesView({ ...state, nameText }).canAdd === cleanNames([nameText]).length > 0;
    for (let code = 0; code <= 0xe0fff; code = code === 0xffff ? 0xe0000 : code + 1) {
      if (!agrees(String.fromCodePoint(code))) differ.push(code.toString(16));
    }
    expect(differ).toEqual([]);
  });

  it("keeps a name that is there already, saying so until the user types on", async () => {
    const { part, view, engine } = list("Bob");
    engine.answer = async () => ["Bob"];
    part.typeName({ do: "typeName", text: "bob " });
    await part.addName();
    expect(view()).toMatchObject({ text: "bob ", error: "bob is on the list already" });
    part.typeName({ do: "typeName", text: "bobb" });
    expect(view().error).toBeNull();
  });

  it("keeps what was typed while an earlier name was being saved", async () => {
    const { part, view, engine } = list("Bob");
    engine.answer = async (sent) => {
      part.typeName({ do: "typeName", text: "An" });
      return sent;
    };
    part.typeName({ do: "typeName", text: "Zed" });
    await part.addName();
    expect(view()).toMatchObject({ list: ["Bob", "Zed"], text: "An" });
  });

  it("removes a name, moving focus to the next one, or to the field after the last", async () => {
    const { part, view, saves, focused } = list("Ann", "Ben", "Cy");
    const remove = (name: string) => part.removeName({ do: "removeName", name });
    await remove("Ben");
    expect(view().list).toEqual(["Ann", "Cy"]);
    await remove("Cy");
    await remove("Ann");
    await remove("Ann"); // gone already
    expect(saves).toEqual([["Ann", "Cy"], ["Ann"], []]);
    expect(focused).toEqual([
      '[data-testid="settings-name-remove"][data-id="Cy"]',
      '[data-testid="settings-name-remove"][data-id="Ann"]',
      '[data-testid="settings-name-input"]',
    ]);
  });

  it("puts the starting names back", async () => {
    const { part, view, saves, engine } = list("Zed");
    engine.answer = async () => ["Bob", "Ricky"];
    await part.startingNames();
    expect(saves).toEqual([[]]);
    expect(view().list).toEqual(["Bob", "Ricky"]);
  });
});
