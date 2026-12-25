// The window's core with no page: its bridge is a small engine over FakeAlfred, a test reads the last
// View and presses through `act`, and what the core gives focus to is kept. The test mocks the looks
// and the renderer with drawn.ts.
import { vi } from "vitest";
import type { IstackBridge } from "../app/src/bridge.ts";
import { startCore } from "../app/src/window/core.ts";
import { byTestId } from "../app/src/window/core-focus.ts";
import { IDS, type Intent, type TicketAction } from "../app/src/window/view.ts";
import type { BoardTicket, TicketKey, TicketState } from "../engine/src/api.ts";
import { FakeAlfred } from "./alfred-bridge-fake.ts";
import { page } from "./drawn.ts";
import { pageLists } from "./page-lists.ts";

export const REPO = "octo/demo";
export const idOf = (number: number) => `${REPO}#${number}`;

const WAITS: TicketState[] = ["awaiting_approval", "needs_user"];

export class SmallEngine extends FakeAlfred {
  /** The repo it is about. */
  repo = REPO;
  tickets = new Map<number, TicketState>();
  /** The writes on tickets, as "requeue #10". */
  writes: string[] = [];
  /** Why it refuses to put a ticket back; null when it doesn't. */
  refuses: string | null = null;
  /** What the app keeps of the words not sent. */
  unsentWords = "";
  unsent = async () => this.unsentWords;
  keepUnsent = async (text: string) => {
    this.unsentWords = text;
  };
  /** What the app keeps of the ticket the user last turned to. */
  ticket = "";
  lastTicket = async () => this.ticket;
  keepTicket = async (id: string) => {
    this.ticket = id;
  };
  /** Why GitHub can't be checked. */
  offline: string | null = null;

  stateOf = async ({ number }: TicketKey) => this.tickets.get(number);

  async board() {
    const tickets = [...this.tickets]
      .filter(([, state]) => state !== "new")
      .sort(([a], [b]) => a - b)
      .map(([number, state]) => ({
        ...{ repo: this.repo, number, state, title: `T${number}`, github: "open", updated_at: "" },
        category: WAITS.includes(state) ? "needs_yes" : "working",
        ...{ reason: null, model: null, start: null, run: null, pr: null, route: null },
        waiting: { version: "v", why: "" },
        brief: { goal: null, reasoning: null, done: [], text: null },
        ...(state === "needs_user" && { sent_back: true }),
      }));
    const lists = pageLists(tickets as unknown as BoardTicket[]);
    const reviews = { state: "on", why: null };
    return { repo: this.repo, tickets, ...lists, shipped: 0, choices: [], reviews };
  }

  #to = (verb: string, state: TicketState) => async (key: TicketKey) => {
    this.writes.push(`${verb} #${key.number}`);
    if (verb === "requeue" && this.refuses) {
      throw new Error(`Engine answered 409: {"error":"${this.refuses}"}`);
    }
    this.tickets.set(key.number, state);
  };
  approve = this.#to("approve", "approved");
  sendBack = this.#to("sendBack", "needs_user");
  /** The tickets put back as they were before Send back, not routed anew. */
  undone: number[] = [];
  requeue = async (key: TicketKey, undo?: boolean) => {
    await this.#to("requeue", "new")(key);
    if (undo) this.undone.push(key.number);
  };

  async sync() {
    if (this.offline)
      throw new Error(`Engine answered 502: ${JSON.stringify({ error: this.offline })}`);
    for (const [number, state] of this.tickets)
      if (state === "new") this.tickets.set(number, "awaiting_approval");
  }

  /** The settings, which these tests have no use for. */
  settings = {
    connection: async () => ({ ok: true, url: "" }),
    ...{ getLook: async () => ({ look: "midnight" }), getSettings: async () => ({ voice: "off" }) },
    getAgents: async () => [],
    ...{ getAutoMerge: async () => ({ auto_merge: "off", held: null }) },
    ...{ getNames: async () => ({ names: [] }), catchUp: async () => ({ report: null }) },
    log: async () => "",
  };
}

/** Lets the core get on with it for `ms`. */
export const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** A window on `numbers`, each waiting for a yes, once GitHub has been checked. */
export const coreWindow = (...numbers: number[]) => openWith("", ...numbers);

/** The same, with `unsent` words kept from the last time. */
export async function openWith(unsent: string, ...numbers: number[]) {
  const engine = new SmallEngine();
  engine.unsentWords = unsent;
  for (const number of numbers) engine.tickets.set(number, "awaiting_approval");
  return windowOn(engine);
}

/** What the window's core has of the engine, as its bridge. */
export const bridgeTo = (engine: SmallEngine) =>
  Object.assign(engine, engine.settings) as unknown as IstackBridge;

/** A window on `engine`: the first, or another after `closeCore`, as a restart gives. */
export async function windowOn(engine: SmallEngine) {
  const core = await pageOf((root) => void startCore(root, bridgeTo(engine)));
  const { press } = core;
  return {
    ...{ ...core, engine },
    does: (action: TicketAction) => press({ do: "ticket", action }),
    select: (number: number) => press({ do: "select", ticket: idOf(number) }),
    say: (text: string) => press({ do: "type", text }, { do: "send" }),
    /** Alfred finishes what he is at, and the window reads it. */
    async step() {
      await engine.step();
      await wait(1_000);
    },
  };
}

/** A page without a browser, with what `start` puts on it: what is drawn there, and how to use it. */
export async function pageOf(start: (root: Element) => void) {
  vi.useFakeTimers();
  const heard: Record<string, ((event: object) => void)[]> = {};
  /** What the page itself listens for: a pointer that moves, a wheel, a key. */
  const onRoot: Record<string, ((event: object) => void)[]> = {};
  const listen = (name: string, listener: (event: object) => void) => {
    heard[name] = [...(heard[name] ?? []), listener];
  };
  const on = { focused: "", revealed: [] as string[] };
  const querySelector = (selector: string) => ({
    ...{
      matches: () => false,
      closest: () => null,
      focus: () => Object.assign(on, { focused: selector }),
    },
    scrollIntoView: () => on.revealed.push(selector),
  });
  vi.stubGlobal("CSS", { escape: (name: string) => name });
  class Part {
    readonly #ids: string[];
    readonly dataset: { testid?: string | undefined };
    constructor(...ids: string[]) {
      this.#ids = ids;
      this.dataset = { testid: ids[0] };
    }
    closest = (selector: string) =>
      this.#ids.some((id) => selector.includes(`[data-testid="${id}"]`)) ? this : null;
  }
  vi.stubGlobal("Element", Part);
  const body = { blur: () => {} };
  vi.stubGlobal("document", {
    ...{ documentElement: { dataset: {} }, body },
    ...{ querySelector, addEventListener: listen },
    get activeElement() {
      return on.focused ? { blur: () => Object.assign(on, { focused: "" }) } : body;
    },
  });
  const root = {
    addEventListener(name: string, on: (event: object) => void) {
      onRoot[name] = [...(onRoot[name] ?? []), on];
    },
  };
  start(root as unknown as Element);
  await wait(2_000);
  const press = async (...intents: Intent[]) => {
    for (const intent of intents) page.act(intent);
    await wait();
  };
  return {
    ...{ on, press },
    view: () => page.view,
    /** A key pressed on nothing, or on something in the parts with these test ids. */
    async key(key: string, ...inside: string[]) {
      const target = inside.length ? new Part(...inside) : null;
      for (const listener of heard.keydown ?? []) listener({ key, target });
      await wait();
    },
    /** A click on the control `id`, which has the keyboard from then on and does `intent`, unless the page holds that. */
    async click(id: string, intent?: Intent) {
      const target = new Part(id);
      const passes = (name: string) => {
        let passed = true;
        const stop = () => {
          passed = false;
        };
        const event = { target, detail: 1, preventDefault: stop, stopPropagation: stop };
        for (const listener of onRoot[name] ?? []) listener(event);
        return passed;
      };
      if (passes("mousedown")) {
        on.focused = byTestId(id);
        for (const listener of heard.focusin ?? []) listener({ target });
      }
      if (passes("click") && intent) page.act(intent);
      await wait();
    },
    /** Types `text` and Enter, into Alfred's bar when the keyboard is there, else on nothing in particular. */
    async types(text: string) {
      if (on.focused === byTestId(IDS.input)) {
        return press({ do: "type", text: `${page.view.bar.text}${text}` }, { do: "send" });
      }
      for (const key of [...text, "Enter"]) await this.key(key);
    },
    /** The user moves the pointer over the page, scrolls it or types in it. */
    uses(how: "pointermove" | "wheel" | "keydown") {
      for (const listener of onRoot[how] ?? []) listener({});
    },
    has: (id: string) => on.focused.includes(id),
  };
}

/** After each test. */
export function closeCore(): void {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
}
