// The window's core against a fake bridge: what each press and key does to which ticket. The looks
// and the page are left out (the test reads the View and calls `act` itself), so there is only the
// little of `document` that the core listens to and moves focus in.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Board,
  type BoardTicket,
  type CatchUp,
  type TicketState,
  ticketCategory,
} from "../../engine/src/api.ts";
import { draft, FakeAlfred } from "../../test-support/alfred-bridge-fake.ts";
import { pageLists } from "../../test-support/page-lists.ts";
import type { IstackBridge } from "../src/bridge.ts";
import { startCore } from "../src/window/core.ts";
import { IDS, type Intent, type TicketAction, type View } from "../src/window/view.ts";

let view: View;
let act: (intent: Intent) => void;
vi.mock("../src/looks/index.ts", () => {
  const render = (shown: View, handle: typeof act) => {
    view = shown;
    act = handle;
  };
  return { looks: { midnight: { render } } };
});
vi.mock("../src/window/h.ts", () => ({ render: () => {} }));

const REPO = "octo/demo";
const idOf = (number: number) => `${REPO}#${number}`;

function ticket(number: number, state: TicketState): BoardTicket {
  const category = ticketCategory({ state, review: null, ci: null, reviews: "off" });
  return {
    ...{ repo: REPO, number, title: `Ticket ${number}`, state, category, github: "open" },
    ...{ updated_at: "", reason: "docs", model: "Opus 5.5", start: null, run: null, pr: null },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, route: null },
    waiting: state === "awaiting_approval" ? { version: `v${number}`, why: "docs" } : null,
  } as unknown as BoardTicket;
}

/** A report the user hasn't seen, in which ticket `number` waits for their yes. */
function reportOn(number: number): CatchUp {
  const link = `https://github.com/${REPO}/issues/${number}`;
  const waits = { number, title: "", link, pr: null, pr_link: null, for: "yes", why: null };
  const about = { what: "W.", todo: "T.", recommended: { pick: "Say yes.", why: "Y." } };
  return {
    ...{ id: "unread", since: null, made_at: "2026-12-21T12:00:00Z", seen: false, empty: false },
    ...{ summary: "1 waits for you.", stale: null, merged: [], shipped: [], ready: [] },
    ...{ stuck: [], sent_back: [], working: [] },
    waiting: [
      {
        ...waits,
        ...about,
        goal: null,
        said: null,
        reviewer_said: null,
        risk: "low",
        notes: [],
        not_merged: null,
      },
    ],
    spent: { usd: 0, by: { plan: 0, money: 0, unknown: 0 }, today_usd: 0, daily_limit_usd: null },
  } as unknown as CatchUp;
}

/** An engine whose tickets are `states`; one that is "new" waits for a sync to route it. */
class FakeEngine extends FakeAlfred {
  states = new Map<number, TicketState>();
  writes: string[] = [];
  syncs = 0;
  /** Each check of GitHub waits for this. */
  github: Promise<void> = Promise.resolve();
  down = false;
  /** What it answers instead of its board. */
  broken = "";
  getNames = async () => ({ names: ["Bob"] });
  merges = "off";
  getAutoMerge = async () => ({ auto_merge: this.merges, held: null });
  setAutoMerge = async (on: string) => {
    if (this.down) throw new Error('Engine answered 500: {"error":"the disk is full"}');
    this.merges = on;
    return this.getAutoMerge();
  };
  /** The last report made; each new one is about the same. */
  report: CatchUp | null = null;
  made = 0;
  catchUp = async () => ({ report: this.report });
  makeCatchUp = async () => {
    this.made += 1;
    this.report = { ...reportOn(10), id: `made ${this.made}` };
    return this.catchUp();
  };
  seenCatchUp = async () => this.catchUp();
  /** What Resume reviews fails with; once it works, null. */
  refuses: string | null = null;
  resumeReviews = async () => {
    if (this.refuses) throw new Error(this.refuses);
  };
  stateOf = async ({ number }: { number: number }) => this.states.get(number);

  #write(verb: string, state: TicketState) {
    return async ({ number }: { number: number }) => {
      this.writes.push(`${verb} #${number}`);
      this.states.set(number, state);
    };
  }
  approve = this.#write("approve", "approved");
  unapprove = this.#write("unapprove", "awaiting_approval");
  sendBack = this.#write("sendBack", "needs_user");
  requeue = async ({ number }: { number: number }) => {
    if (this.states.get(number) !== "needs_user") throw new Error("only a stopped one");
    await this.#write("requeue", "new")({ number });
  };

  async sync() {
    this.syncs += 1;
    await this.github;
    for (const [number, state] of this.states) {
      if (state === "new") this.states.set(number, "awaiting_approval");
    }
  }

  async board(): Promise<Board> {
    if (this.down) throw new Error("fetch failed");
    if (this.broken) throw new Error(`Engine answered 500: {"error":"${this.broken}"}`);
    const routed = [...this.states].filter(([, state]) => state !== "new");
    routed.sort(([a], [b]) => a - b); // as the store lists them
    const tickets = routed.map(([number, state]) => ticket(number, state));
    const start = { state: "slot", at: new Date().toISOString(), why: null };
    for (const one of tickets) if (one.state === "approved") Object.assign(one, { start });
    return {
      tickets,
      ...pageLists(tickets),
      shipped: 0,
      choices: [],
      reviews: { state: "on", why: null },
    } as never;
  }

  connection = async () => ({ ok: true, url: "" });
  getLook = async () => ({ look: "midnight" });
  getSettings = async () => ({ voice: "off" });
  getAgents = async () => [];
}

/** What has focus, by the selector the core asked for. */
let focused = "";
let listeners: Record<string, (event: object) => void>;
let clicked: (event: object) => void;
let engine: FakeEngine;

/** Lets the core get on with it for `ms`. */
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function open(...numbers: number[]) {
  for (const number of numbers) engine.states.set(number, "awaiting_approval");
  const root = { addEventListener: (_: string, heard: typeof clicked) => (clicked = heard) };
  startCore(root as unknown as Element, engine as unknown as IstackBridge);
  await wait();
}

async function key(name: string) {
  listeners.keydown?.({ key: name, target: null });
  await wait();
}
async function press(...intents: Intent[]) {
  for (const intent of intents) act(intent);
  await wait();
}
const does = (action: TicketAction) => press({ do: "ticket", action });
const offered = () => view.ticket?.actions.map((one) => one.action);

/** Holds GitHub's answers until the function it gives is called with whether it answered. */
function holdGithub() {
  let done = (_ok: boolean) => {};
  engine.github = new Promise((resolve, reject) => {
    done = (ok) => (ok ? resolve() : reject(new Error("no network")));
  });
  engine.github.catch(() => {});
  return async (ok = true) => {
    done(ok);
    await wait();
  };
}

/** A does nothing at first, and approves a second later. */
async function aWaits() {
  await key("a");
  expect(engine.writes).toEqual([]);
  await wait(1_000);
  await key("a");
}

/** Opens on ticket `shown`, does `intents`, then the first check of GitHub brings `number`. */
async function openBefore(number: number, shown: number, ...intents: Intent[]) {
  const github = holdGithub();
  await open(shown);
  await press(...intents);
  engine.states.set(number, "awaiting_approval");
  await github();
}

beforeEach(() => {
  vi.useFakeTimers();
  engine = new FakeEngine();
  listeners = {};
  focused = "";
  const element = (selector: string) => ({
    ...{ matches: () => false, scrollIntoView: () => {} },
    focus: () => {
      focused = selector;
    },
  });
  vi.stubGlobal("Element", class {});
  vi.stubGlobal("document", {
    ...{ documentElement: { dataset: {} }, body: {}, activeElement: null, querySelector: element },
    addEventListener: (name: string, heard: (event: object) => void) => {
      listeners[name] = heard;
    },
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("Undo of a ticket sent back gives the bar back, and the next text is a new request", async () => {
  await open(10);
  await press({ do: "type", text: "Half typed" });
  await does("sendBack");
  expect(view.bar).toMatchObject({ changing: "#10", placeholder: "What should change?" });
  await key("Escape");
  await key("z");
  expect(engine.states.get(10)).toBe("awaiting_approval");
  expect(view.bar).toMatchObject({ text: "Half typed", placeholder: "Tell Alfred what you want" });
  await press({ do: "type", text: "Add a dark mode" }, { do: "send" });
  expect(engine.sent("alfredSend")).toEqual([{ text: "Add a dark mode" }]);
  expect(engine.sent("alfredRevise")).toEqual([]);
});

test("Try again drops the question too, unless the engine refuses it", async () => {
  await open(10);
  await does("sendBack");
  await wait(7_000); // Undo has gone
  engine.states.set(10, "running");
  await does("tryAgain");
  expect(view.notice?.text).toContain("Couldn't try again #10");
  expect(view.bar).toMatchObject({ changing: "#10", placeholder: "What should change?" });
  engine.states.set(10, "needs_user");
  await wait(1_000);
  await does("tryAgain");
  expect(view.bar.placeholder).toBe("Tell Alfred what you want");
  expect(view.panel).toBeNull();
});

test("the button to the pull request that is in the way opens that one, not the ticket's own", async () => {
  const opened: string[] = [];
  vi.stubGlobal("window", { open: (link: string) => opened.push(link) });
  const board = engine.board.bind(engine);
  const link = `https://github.com/${REPO}/pull/105`;
  engine.board = async () => {
    const all = await board();
    const [one] = all.waiting;
    const clash = { for: "clash", press: "open_first", pr: 110, first: { pr: 105, link } } as const;
    const tickets = all.tickets.map((each) => ({ ...each, state: "in_review", pr: 110 }) as const);
    return { ...all, tickets, waiting: one ? [{ ...one, ...clash }] : [] };
  };
  await open(10);
  await does("openFirst");
  await does("openPr");
  expect(opened).toEqual([link, `https://github.com/${REPO}/pull/110`]);
});

test("a ticket approved before the first check of GitHub ends stays on show", async () => {
  const github = holdGithub();
  await open(10, 11);
  await key("a");
  expect(view.ticket?.id).toBe(idOf(10));
  expect(offered()).toContain("undo");
  await key("a");
  expect(engine.writes).toEqual(["approve #10"]);
  await github();
});

test("the why and the log stay on their ticket when the first check brings one before it", async () => {
  for (const intent of [{ do: "toggleWhy" }, { do: "openLog" }] as const) {
    engine = new FakeEngine();
    Object.assign(engine, { log: async () => "a line" });
    await openBefore(10, 11, intent);
    expect(view.ticket?.id).toBe(idOf(11));
  }
});

test("a ticket that leaves GitHub says so, and A doesn't approve the one in its place", async () => {
  await open(10, 12);
  await press({ do: "select", ticket: idOf(12) });
  const github = holdGithub();
  engine.states.delete(12);
  await wait(1_000);
  expect(view.ticket).toMatchObject({ id: idOf(12), busy: true }); // it may only be being routed
  await key("a");
  await github();
  expect(view.ticket?.id).toBe(idOf(10));
  expect(view.notice?.text).toBe("#12 is no longer open for work on GitHub.");
  await aWaits();
  expect(engine.writes).toEqual(["approve #10"]);
});

test("a ticket that was only being routed comes back, and stays the one on show", async () => {
  await open(10, 12);
  await press({ do: "select", ticket: idOf(12) });
  engine.states.set(12, "new");
  await wait(1_000);
  expect(view.ticket).toMatchObject({ id: idOf(12), busy: false });
  expect(view.notice).toBeNull();
});

test("a ticket undone while GitHub is being checked stays on show until it is routed", async () => {
  const github = holdGithub();
  await open(10, 11);
  await press({ do: "select", ticket: idOf(11) });
  await does("sendBack");
  await does("undo");
  await wait(2_000);
  expect(engine.states.get(11)).toBe("new");
  expect(view.ticket).toMatchObject({ id: idOf(11), busy: true });
  await github(false);
  await wait(1_000);
  expect(view.ticket).toMatchObject({ id: idOf(11), busy: false });
  expect(view.notice?.text).toContain("Couldn't check GitHub");

  await wait(7_000);
  engine.github = Promise.resolve();
  await does("tryAgain"); // which only checks again: the engine has it as new already
  expect(engine.writes).toEqual(["sendBack #11", "requeue #11"]);
  expect(view.notice).toBeNull();
  expect(offered()).toContain("approve");
});

test("Z undoes the ticket on show when it says so, else the last one, else nothing", async () => {
  await open(10, 11, 12);
  for (const n of [10, 11]) {
    await press({ do: "select", ticket: idOf(n) });
    await does("approve");
  }
  await press({ do: "select", ticket: idOf(10) });
  await key("z");
  await press({ do: "select", ticket: idOf(12) });
  await key("z");
  expect(engine.writes.slice(2)).toEqual(["unapprove #10", "unapprove #11"]);

  await does("approve"); // #11, which starts before Z
  engine.states.set(11, "running");
  await press({ do: "select", ticket: idOf(12) });
  await wait(1_000);
  await key("z");
  expect(view.ticket?.id).toBe(idOf(12));
  expect(engine.writes.slice(4)).toEqual(["approve #11"]);
});

test("Send back puts the cursor in the bar only when the bar is about that ticket", async () => {
  await open(10, 11);
  await does("sendBack");
  expect(focused).toContain(IDS.input);
  await press({ do: "cancelAlfred" });

  engine.replies = [{ drafts: [draft("Dark mode")] }];
  await press({ do: "type", text: "Add a dark mode" }, { do: "send" });
  await engine.step();
  await wait(1_000);
  await press({ do: "select", ticket: idOf(11) });
  await does("sendBack");
  expect(focused).toContain(IDS.card);
  expect(view.bar.placeholder).toBe("Change these drafts, or file them; #11 is next");
  await key("Escape");
  expect(focused).toContain(IDS.card);
});

test("the second click of a double-click presses no button of a ticket, notice or report", async () => {
  await open(10);
  const click = (detail: number, id: string) => {
    const stopPropagation = vi.fn();
    const closest = (selector: string) => (selector.includes(`"${id}"`) ? {} : null);
    clicked({ detail, target: { closest }, stopPropagation });
    return stopPropagation.mock.calls.length;
  };
  const presses = [IDS.action, IDS.noticeAction, IDS.reportButton, IDS.card];
  expect(presses.map((id) => click(2, id))).toEqual([1, 1, 1, 0]);
  expect([0, 1].map((detail) => click(detail, IDS.action))).toEqual([0, 0]); // a key, a click
});

test("a double-click that began on autopilot's switch presses nothing that took its place", async () => {
  await open(10);
  /** Which of the clicks, each a button and how often it was pressed by now, are dropped. */
  const dropped = (...clicks: [string, number][]) =>
    clicks.map(([on, detail]) => {
      let stopped = false;
      const target = { closest: (all: string) => (all.includes(`"${on}"`) ? {} : null) };
      clicked({ detail, target, stopPropagation: () => (stopped = true) });
      return stopped;
    });
  for (const id of [IDS.autopilotAction, IDS.autopilotOff]) {
    expect(dropped([id, 1], [id, 2], [IDS.card, 2])).toEqual([false, true, true]);
    expect(dropped([IDS.card, 1], [IDS.card, 2])).toEqual([false, false]);
  }
});

test("the ticket the window opened on isn't swapped for one A would approve unread", async () => {
  const github = holdGithub();
  await open(10, 11);
  expect(view.ticket?.id).toBe(idOf(10));
  engine.states.delete(10);
  await github();
  await wait(1_000);
  expect([view.ticket?.number, view.notice?.text]).toEqual([
    "#11",
    "#10 is no longer open for work on GitHub.",
  ]);
});

test("A waits when the first check brings a ticket before the one on show", async () => {
  await openBefore(10, 11);
  await aWaits();
  expect(engine.writes).toHaveLength(1);
});

test("an engine that answers with an error hasn't stopped, and says what is wrong", async () => {
  await open(10);
  engine.broken = "agents.yaml has a mistake on line 3";
  await wait(8_000);
  expect(view.status?.text).toBe("Couldn't read the tickets: agents.yaml has a mistake on line 3");
});

test("an engine that stays away is said to have stopped, with what to do", async () => {
  await open(10);
  engine.down = true;
  await wait(1_000);
  expect(view.status?.text).toBe("Can't reach the engine. Trying again…");
  await wait(4_000);
  expect(view.status?.text).toBe("The engine stopped. Quit and reopen iStack.");
  engine.down = false;
  await wait(1_000);
  expect(view.status).toBeNull();
});

test("an engine that can't start says what to do", async () => {
  Object.assign(engine, { connection: async () => ({ ok: false, error: "Port 1 is in use" }) });
  await open();
  expect(view.status?.text).toBe(
    "Can't start the engine: Port 1 is in use. Quit and reopen iStack.",
  );
});

const merging = () => view.settings.toggles.find((one) => one.id === "auto_merge");

test("Merge by itself is saved with the engine, and a failed save says why and changes nothing", async () => {
  await open(10);
  expect(merging()).toMatchObject({ on: false, disabled: false });
  await press({ do: "toggle", id: "auto_merge" });
  expect([engine.merges, merging()?.on]).toEqual(["on", true]);
  engine.down = true;
  await press({ do: "toggle", id: "auto_merge" });
  expect([engine.merges, merging()?.on]).toEqual(["on", true]);
  expect(view.settings.error).toBe("Couldn't save: the disk is full");
});

test("a check that goes off after Resume is told at once, though the settings were never opened", async () => {
  const paused = { state: "paused", why: "you paused them" };
  const now = { reviews: paused, checks_off: undefined as Board["checks_off"] };
  const board = engine.board.bind(engine);
  const held = () => (now.reviews === paused ? "Reviews are paused" : null);
  Object.assign(engine, {
    getAutoMerge: async () => ({ auto_merge: "on", held: held() }),
    resumeReviews: async () => Object.assign(now, { reviews: { state: "on", why: null } }),
    board: async () => ({ ...(await board()), ...now }),
  });
  await open(10);
  expect(view.notice).toMatchObject({ action: "Resume" });
  await press({ do: "notice" });
  await wait(2_000);
  expect(view.notice).toBeNull();
  const what = "the workflow “CI” is disabled";
  now.checks_off = { off: [{ what, since: "2026-12-24T07:31:00.000Z" }], unread: null };
  await wait(2_000);
  expect(view.notice?.text).toContain(what);
});

test("the settings ask again whether merging is held back, each time they open", async () => {
  await open(10);
  const held = "Nothing is merged while reviews are paused";
  Object.assign(engine, { getAutoMerge: async () => ({ auto_merge: "on", held }) });
  await press({ do: "panel", panel: "settings" });
  expect(merging()).toMatchObject({ on: true, hint: held });
});

test("an unread report is offered as the window opens, and nothing asks for one by itself", async () => {
  engine.report = reportOn(10);
  await open(10);
  expect([view.report.isNew, view.notice?.action, view.panel]).toEqual([true, "Read it", null]);
  expect(focused).toBe("");
  await press({ do: "type", text: "Half typed" }, { do: "notice" });
  expect([view.panel, view.report.report?.id, view.report.isNew]).toEqual([
    ...["report", "unread", false],
  ]);
  expect(focused).toContain(IDS.panelClose);
  await key("Escape");
  expect([view.panel, view.bar.text]).toEqual([null, "Half typed"]);
  expect(focused).toContain(IDS.openReport);
  await wait(60_000);
  expect([engine.made, view.notice]).toEqual([0, null]);
  await press({ do: "panel", panel: "report" });
  expect([engine.made, view.report.report?.id]).toEqual([1, "made 1"]);
});

test("a ticket in the report opens in its place, and the report is still there after", async () => {
  await open(10, 11);
  await press({ do: "select", ticket: idOf(11) }, { do: "panel", panel: "report" });
  await press({ do: "showTicket", ticket: idOf(10) });
  expect([view.panel, view.ticket?.id]).toEqual([null, idOf(10)]);
  expect(focused).toContain(IDS.card);
  await press({ do: "panel", panel: "report" });
  expect([engine.made, view.report.report?.id]).toEqual([1, "made 1"]);
  await key("Escape");
  expect(focused).toContain(IDS.openReport);
  await press({ do: "panel", panel: "report" }, { do: "makeReport" });
  expect(engine.made).toBe(2);
});

/** Opens the report on #10 and leaves it for that ticket. */
async function leaveReport() {
  await open(10, 11);
  await press({ do: "panel", panel: "report" });
  await press({ do: "showTicket", ticket: idOf(10) });
  expect(engine.made).toBe(1);
}
/** The button then has the engine make a second one. */
async function opensNew() {
  await press({ do: "panel", panel: "report" });
  expect([engine.made, view.report.report?.id]).toEqual([2, "made 2"]);
}

test("once the user acts on the ticket, the way back asks for a new report", async () => {
  await leaveReport();
  await key("a");
  expect(engine.writes).toEqual(["approve #10"]);
  await opensNew();
});

test("a while after leaving the report for a ticket, the button asks for a new one", async () => {
  await leaveReport();
  await wait(4 * 60_000);
  await press({ do: "panel", panel: "report" }, { do: "showTicket", ticket: idOf(10) });
  expect(engine.made).toBe(1);
  await wait(6 * 60_000);
  await opensNew();
});

test("a failed Resume reviews says why in plain words, and one that works takes that away", async () => {
  await open(10);
  const says = [
    ['Engine answered 500: {"error":"GitHub said no"}', "GitHub said no"],
    ["fetch failed", "the engine isn't answering. Quit and reopen iStack."],
  ] as const;
  for (const [error, why] of says) {
    engine.refuses = error;
    await press({ do: "resumeReviews" });
    expect(view.notice?.text).toBe(`Couldn't resume reviews: ${why}`);
  }
  engine.refuses = null;
  await press({ do: "resumeReviews" });
  expect(view.notice).toBeNull();
});

test("a setting that can't be saved because the engine is gone says what to do", async () => {
  await open(10);
  const gone = async () => {
    throw new Error("Error invoking remote method 'auto-merge:set': TypeError: fetch failed");
  };
  Object.assign(engine, { setAutoMerge: gone, setLook: gone });
  const why = "the engine isn't answering. Quit and reopen iStack.";
  await press({ do: "toggle", id: "auto_merge" });
  expect([merging()?.on, view.settings.error]).toEqual([false, `Couldn't save: ${why}`]);
  await press({ do: "setLook", look: "midnight" });
  expect(view.settings.error).toBe(`Couldn't save the look: ${why}`);
});
