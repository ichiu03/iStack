// The window's core on a fake engine: what it says when the engine can't answer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type TicketState, ticketCategory } from "../../engine/src/api.ts";
import { FakeAlfred } from "../../test-support/alfred-bridge-fake.ts";
import type { IstackBridge } from "../src/bridge.ts";
import { startCore } from "../src/window/core.ts";
import type { Intent, View } from "../src/window/view.ts";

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
let look: View["look"];
/** The bridge's calls that find no engine. */
let failing: Set<string>;
let keyed: (event: object) => void;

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
    ...{ getLook: { look }, getNames: { names: [] }, getEffort: { effort: "low" }, getAgents: [] },
    ...{ getAutoMerge: { auto_merge: "off", held: null }, catchUp: { report: null } },
    ...{ getSettings: { voice: "off" }, connection: { ok: true, url: "" }, sync: {}, log: "" },
  };
  const board = () => ({
    ...{ tickets: states.map(ticketOf), shipped: 0, choices: [] },
    reviews: { state: "on", why: null },
  });
  return new Proxy(new FakeAlfred(), {
    get: (alfred, name: string) => {
      if (failing.has(name)) return () => Promise.reject(UNANSWERED);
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
  look = "midnight";
  failing = new Set();
  const element = { matches: () => false, scrollIntoView: () => {}, focus: () => {} };
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("document", {
    ...{ documentElement: { dataset: {} }, body: {}, activeElement: null },
    querySelector: () => element,
    addEventListener: (name: string, heard: typeof keyed) => {
      if (name === "keydown") keyed = heard;
    },
  });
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
