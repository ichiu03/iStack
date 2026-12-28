// The window's core on a fake engine: what it says when the engine can't answer, and
// the order of its tickets, on screen and under J and K.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BoardTicket, LOOKS, type TicketState, ticketCategory } from "../../engine/src/api.ts";
import { FakeAlfred } from "../../test-support/alfred-bridge-fake.ts";
import { pageLists, waits } from "../../test-support/page-lists.ts";
import type { IstackBridge } from "../src/bridge.ts";
import { startCore } from "../src/window/core.ts";
import { IDS, type Intent, type View } from "../src/window/view.ts";

const seen = vi.hoisted(() => ({ view: null as unknown, act: null as unknown }));
vi.mock("../src/looks/index.ts", () => {
  const render = (view: unknown, act: unknown) => void Object.assign(seen, { view, act });
  const look = { render };
  return { looks: { midnight: look, kitchen: look, arcade: look } };
});
vi.mock("../src/window/h.ts", () => ({ render: () => {} }));

const view = () => seen.view as View;
const settle = () => vi.advanceTimersByTimeAsync(0);
async function press(intent: Intent) {
  (seen.act as (intent: Intent) => void)(intent);
  await settle();
}

const REPO = "octo/demo";
const CHECK = "octo/demo#1";
const GONE = "the engine isn't answering. Quit and reopen iStack.";
/** What the main process hands the window when nothing listens on the engine's port. */
const UNANSWERED = new Error("Error invoking remote method 'x:y': TypeError: fetch failed");

let states: [number, TicketState][];
/** The finished ones that wait for the user, before anything else. */
let mine: number[];
let look: View["look"];
/** The bridge's calls that find no engine. */
let failing: Set<string>;
/** What those get. */
let answered: Error;
/** What has focus, by the selector the core asked for. */
let focused = "";

function ticketOf([number, state]: [number, TicketState]) {
  const review = { verdict: "ship", done: true, notes: [], head: "abc", round: 1 };
  const facts = { state, review, ci: null, reviews: "on" } as never;
  return {
    ...{ repo: REPO, number, title: `Ticket ${number}`, state, github: "open", start: null },
    ...{ category: ticketCategory(facts), pr: state === "in_review" ? 70 + number : null },
    ...{ updated_at: "", reason: "docs", model: "Opus 5.5", route: null, waiting: null },
    ...{ brief: { goal: "G", reasoning: "R", done: [{ id: "C1", text: "It works" }], text: null } },
    run: state === "in_review" ? { review, ci: null, attempt: {}, log_tail: [] } : null,
  };
}

/** Answers what the core asks at its start, and fails what `failing` names. */
const engine = () => {
  const answers: Record<string, unknown> = {
    ...{ getLook: { look }, getNames: { names: [] }, getAgents: [] },
    ...{ getAutoMerge: { auto_merge: "off", held: null }, catchUp: { report: null } },
    getCloud: { cloud: "off", limit: { minutes: 180, usd: 37.5 } },
    ...{ getSettings: { voice: "off" }, connection: { ok: true, url: "" }, sync: {}, log: "" },
  };
  const board = () => {
    const tickets = states.map(ticketOf);
    const lists = pageLists(tickets as unknown as BoardTicket[]);
    const theirs = lists.ready.filter(({ number }) => mine.includes(number));
    lists.waiting.unshift(...theirs.map((one) => waits(one)));
    lists.ready = lists.ready.filter((one) => !theirs.includes(one));
    return { tickets, ...lists, shipped: 0, choices: [], reviews: { state: "on", why: null } };
  };
  return new Proxy(new FakeAlfred(), {
    get: (alfred, name: string) => {
      if (failing.has(name)) return () => Promise.reject(answered);
      if (name === "board") return async () => board();
      if (name in answers) return async () => answers[name];
      return Reflect.get(alfred, name) ?? (async () => ({}));
    },
  });
};

async function open() {
  const root = { addEventListener: () => {} };
  startCore(root as unknown as Element, engine() as unknown as IstackBridge);
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  states = [[1, "awaiting_approval"]];
  mine = [];
  look = "midnight";
  failing = new Set();
  answered = UNANSWERED;
  const none = { matches: () => false, closest: () => null, scrollIntoView: () => {} };
  const querySelector = (selector: string) => ({
    ...none,
    focus() {
      focused = selector;
    },
  });
  const page = { documentElement: { dataset: {} }, body: {}, activeElement: null, querySelector };
  vi.stubGlobal("document", Object.assign(new EventTarget(), none, page));
  vi.stubGlobal("Element", class {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("when the engine doesn't answer, the window says so in words", () => {
  it("about a check of GitHub", async () => {
    failing.add("sync");
    await open();
    expect(view().notice?.text).toBe(`Couldn't check GitHub: ${GONE}`);
  });

  it("about a yes to a ticket", async () => {
    await open();
    failing.add("sendBack");
    await press({ do: "ticket", action: "sendBack" });
    expect(view().notice?.text).toBe(`Couldn't send back #1: ${GONE}`);
  });

  it.each([
    "octo/demo#1 is needs_user; only an awaiting_approval ticket can be decided",
    "octo/demo#1 is running; only a needs_user ticket goes back to new",
  ])("about one that has moved on, with none of the engine's names for that: %s", async (said) => {
    await open();
    failing.add("sendBack");
    const body = JSON.stringify({ error: `ticket ${said}` });
    answered = new Error(`Error invoking remote method 'x:y': Error: Engine answered 409: ${body}`);
    await press({ do: "ticket", action: "sendBack" });
    expect(view().notice?.text).toBe(
      "Couldn't send back #1: it has moved on since you last saw it. Look again.",
    );
  });

  it("about a finished ticket's proof", async () => {
    states = [[1, "in_review"]];
    failing.add("evidence");
    await open();
    expect(view().ticket?.id).toBe(CHECK);
    expect(view().notice?.text).toBe(`Couldn't read the proof of #1: ${GONE}`);
  });

  it("about the results", async () => {
    await open();
    failing.add("results");
    await press({ do: "panel", panel: "results" });
    expect(view().results.empty).toBe(`Couldn't read them: ${GONE}`);
  });
});

describe("the order of the tickets", () => {
  const MIXED: typeof states = [
    [1, "awaiting_approval"],
    [2, "awaiting_approval"],
    [3, "approved"],
    [4, "in_review"],
    [5, "in_review"],
  ];
  const shown = () => view().groups.flatMap(({ cards }) => cards.map((card) => card.number));
  /** The tickets that J, pressed from the top, goes through. */
  async function walked() {
    const [top] = view().groups.flatMap(({ cards }) => cards);
    await press({ do: "select", ticket: top?.id ?? "" });
    const seen = [view().ticket?.number];
    for (const _ of MIXED.slice(1)) {
      document.dispatchEvent(Object.assign(new Event("keydown"), { key: "j" }));
      await settle();
      seen.push(view().ticket?.number);
    }
    return seen;
  }

  it.each(LOOKS)(
    "is what needs the user, who works on what, then finished work, in %s",
    async (one) => {
      states = [...MIXED].reverse();
      look = one;
      await open();
      expect(view().groups.map(({ label }) => label)).toEqual([
        ...["Needs you", "Working", "Ready to try", "Shipped"],
      ]);
      expect(shown()).toEqual(["#2", "#1", "#3", "#5", "#4"]); // each part as the engine lists it
      expect(view().ticket?.number).toBe("#2"); // what is most urgent opens by itself
      expect(await walked()).toEqual(shown());
    },
  );

  it("goes to a group's first ticket from its heading", async () => {
    states = MIXED;
    await open();
    await press({ do: "openGroup", category: "ready" });
    expect(view().ticket?.number).toBe("#4");
    expect(focused).toContain(IDS.card);
    await press({ do: "openGroup", category: "shipped" }); // nothing there
    expect(view().ticket?.number).toBe("#4");
  });

  it("goes by where a ticket is shown, not by its category", async () => {
    states = MIXED;
    mine = [4]; // finished, and the user's to merge
    await open();
    await press({ do: "openGroup", category: "needs_yes" });
    expect(view().ticket?.number).toBe("#4");
    await press({ do: "openGroup", category: "ready" });
    expect(view().ticket?.number).toBe("#5");
  });
});
