import { describe, expect, it } from "vitest";
import {
  type Board,
  type BoardTicket,
  type EvidencePage,
  modelName,
  TICKET_STATES,
  type TicketState,
  ticketCategory,
} from "../../engine/src/api.ts";
import { pageLists } from "../../test-support/page-lists.ts";
import { plainLog, plainText } from "../src/window/core-names.ts";
import { firstState, problem, proofKey, type State } from "../src/window/core-state.ts";
import { buildView, noticeOf } from "../src/window/core-view.ts";

const REPO = "owner/repo";
const NOW = Date.parse("2026-12-22T12:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const HEAD = "a".repeat(40);

const attempt = { model: "claude-opus-5-5", effort: "low", log: "/x.log" };
const run = (more: object = {}) =>
  ({
    ...{ attempt, model: "Opus 5.5", log_tail: [], review: null, review_wait: null, ci: null },
    ...more,
  }) as unknown as BoardTicket["run"];

/** A ticket as the engine's board gives it, in the category the engine puts it in. */
function ticket(number: number, state: TicketState, more: Partial<BoardTicket> = {}): BoardTicket {
  const { review = null, ci = null } = more.run ?? {};
  const category = ticketCategory({ state, review, ci, reviews: "off" }) ?? "needs_yes";
  return {
    ...{ repo: REPO, number, title: `Ticket ${number}`, state, category, github: "open" },
    ...{ updated_at: at(0), reason: "docs", model: "Opus 5.5", waiting: null, start: null },
    ...{ run: null, pr: null, brief: { goal: "G", reasoning: "R", done: [], text: null } },
    route: { agent: "claude-code", model: "claude-opus-5-5", effort: "low" },
    ...more,
  } as unknown as BoardTicket;
}

const CHOICES = [
  { agent: "claude-code", model: "default", id: "claude-opus-5-5", name: "Opus 5.5" },
  { agent: "claude-code", model: "small", id: "claude-haiku-5-5", name: "Haiku 5.5" },
];

function stateOf(tickets: BoardTicket[], more: Partial<Board> = {}): State {
  const reviews = { state: "off" as const, why: null };
  const lists = pageLists(tickets);
  const board = { repo: REPO, tickets, ...lists, shipped: 0, choices: CHOICES, reviews, ...more };
  const agents = [{ name: "claude-code", label: "Claude Code", enabled: true }];
  return { ...firstState(), status: null, board, agents };
}

const ALFRED = { bar: { canSend: true }, alfred: { status: null } } as never;
const view = (state: State, now = NOW) => buildView(state, ALFRED, now);
/** What the window says of one ticket. */
const said = (one: BoardTicket, now = NOW) => {
  const shown = view(stateOf([one]), now);
  const card = shown.groups.flatMap((group) => group.cards)[0];
  const actions = shown.ticket?.actions.map((button) => button.action);
  return { card, ticket: shown.ticket, actions };
};

describe("what a ticket says and offers", () => {
  it("puts one in every state on the page once, in its category", () => {
    const states = TICKET_STATES.filter((state) => state !== "new");
    const shown = view(stateOf(states.map((state, i) => ticket(i, state))));
    expect(shown.groups.map((group) => [group.label, group.cards.length])).toEqual([
      ["Needs you", 2],
      ["Working", 3],
      ["Ready to try", 0],
      ["Shipped", 1],
    ]);
  });

  it("offers a waiting ticket Approve first, then Send back, with their keys", () => {
    const one = ticket(1, "awaiting_approval", { waiting: { version: "v", why: "Because." } });
    const { ticket: shown, card } = said(one);
    expect(shown?.actions).toEqual([
      { action: "approve", label: "Approve", key: "A", main: true },
      { action: "sendBack", label: "Send back", key: "S", main: false },
    ]);
    expect(card?.line).toBe("Opus 5.5, low effort");
    expect(shown?.why?.choices.map((one) => [one.id, one.label, one.on])).toEqual([
      ["claude-code/default", "Opus 5.5", true],
      ["claude-code/small", "Haiku 5.5", false],
    ]);
  });

  it("counts down an approval's undo time by the start the engine gave", () => {
    const one = ticket(1, "approved", { start: { state: "undo", at: at(5_200), why: null } });
    expect(said(one).ticket?.note).toBe("Approved. Work starts in 6 seconds.");
    expect(said(one, NOW + 4_300).ticket?.note).toBe("Approved. Work starts in 1 second.");
    expect(said(one).actions).toEqual(["undo"]);
    const late = said(one, NOW + 5_200);
    expect([late.ticket?.note, late.actions]).toEqual(["Starting work…", []]);
  });

  it.each([
    ["slot", "Waiting for a free slot"],
    ["daily_limit", "At the daily limit"],
    ["retrying", "Trying again"],
  ] as const)("says what an approved ticket waits for: %s", (state, tag) => {
    const {
      card,
      ticket: shown,
      actions,
    } = said(ticket(1, "approved", { start: { state, at: at(-1), why: "Two are running." } }));
    expect(card?.tag).toBe(tag);
    expect(shown?.because).toBe("Two are running.");
    expect(actions).toEqual(["undo"]);
  });

  it("offers to start an approved ticket nothing has started", () => {
    expect(said(ticket(1, "approved")).actions).toEqual(["run", "undo"]);
  });

  it("tells the user of their own Send back as theirs, while Undo is offered and after", () => {
    const reason = "It was sent back by the user."; // the engine's words
    const back = ticket(1, "needs_user", { sent_back: true, reason });
    const undoable = stateOf([back]);
    undoable.sentBack = { id: `${REPO}#1`, until: NOW + 1 };
    const { ticket: shown } = view(undoable);
    expect(shown?.actions[0]?.action).toBe("undo");
    expect([shown?.because, shown?.why?.text]).toEqual(Array(2).fill("You sent this back."));
    expect(said(back).ticket?.because).toMatch(/^You sent this back\. Put it back/);
    const closed = said({ ...back, github: "closed" }).ticket?.because;
    expect(closed).toBe("You sent this back. Its issue is no longer open for work on GitHub.");
  });

  it("offers a stopped ticket Try again only while its issue is open, and a review only with a PR", () => {
    expect(said(ticket(1, "needs_user")).actions).toEqual(["tryAgain"]);
    const closed = said(ticket(1, "needs_user", { github: "closed", pr: 5 }));
    expect(closed.actions).toEqual(["openPr"]); // reviews are off
    expect(closed.ticket?.because).toContain("no longer open");
    const on = stateOf([ticket(1, "needs_user", { pr: 5 })], {
      reviews: { state: "on", why: null },
    });
    expect(view(on).ticket?.actions.map((one) => one.action)).toEqual([
      "tryAgain",
      "reviewAgain",
      "openPr",
    ]);
  });

  it("shows a running ticket's last line, with no raw id and no time", () => {
    const line = "2026-12-22T11:59:00Z claude-code on istack/1/claude-code/1 with claude-opus-5-5";
    const { ticket: shown, card } = said(
      ticket(1, "running", { run: run({ log_tail: [line, ""] }) }),
    );
    expect(shown?.latest).toBe("Claude Code on … with Opus 5.5");
    expect(card).toMatchObject({ line: shown?.latest, tone: "live" });
    expect(said(ticket(1, "running", { run: run() })).ticket?.latest).toBe("Getting started");
  });

  it("skips the engine's own log lines and JSON in a running ticket's last line", () => {
    const opening = [
      "pre-install: the engine installed the packages.",
      `run o/r#12/1: claude in /Users/me/.istack/clones/x on istack/12-1 from ${HEAD}`,
      "started: claude-opus-5-5, session 3f2a1b7c-0000",
    ];
    const latest = (...lines: string[]) => {
      const log_tail = lines.map((line) => `2026-12-22T11:59:00.000Z ${line}`);
      return said(ticket(1, "running", { run: run({ log_tail }) })).ticket?.latest;
    };
    expect(latest(...opening)).toBe("Getting started");
    expect(latest(...opening, "Reading the code.", "stderr: a warning")).toBe("Reading the code.");
    expect(latest("Reading the code.", '> TodoWrite {"todos":[{"id":1…')).toBe("Using TodoWrite");
    expect(latest("> TaskList {}")).toBe("Using TaskList");
    expect(latest("Reading the code.", "> Read app/a.ts")).toBe("> Read app/a.ts");
    expect(latest("stderr: a warning", `snapshot: ${HEAD}`)).toBe("Working");
  });

  it("says a ready ticket wasn't reviewed, and that its checks failed", () => {
    const ci = { head: HEAD, passed: false };
    const { card, ticket: shown } = said(ticket(1, "in_review", { pr: 5, run: run({ ci }) }));
    expect(card).toMatchObject({ tag: "Not reviewed", tone: "problem", line: "Its checks failed" });
    expect(shown?.because).toContain("Its checks failed, and nobody has reviewed it.");
  });

  it.each([
    ["with nothing to look at", [], null],
    ["with what to look at", ["needs your test approval"], "Look at: needs your test approval"],
  ])("says a reviewed ticket is ready, %s", (_, notes, because) => {
    const review = { verdict: "ship", head: HEAD, adapter: "x", done: true, notes };
    const { card, ticket: shown } = said(ticket(1, "in_review", { pr: 5, run: run({ review }) }));
    expect(shown).toMatchObject({ category: "ready", because });
    expect(card).toMatchObject({ line: "Ready to try", tag: null, tone: "normal" });
  });

  it("says why one in review isn't ready", () => {
    const why = (more: object) => said(ticket(1, "in_review", { pr: 5, run: run(more) }));
    expect(why({}).ticket?.because).toContain("Automatic reviews are off");
    expect(why({ review_wait: "the PR has conflicts" }).ticket?.because).toContain("conflicts");
    const review = { verdict: "ship", head: HEAD, adapter: "x", done: false, notes: ["no proof"] };
    expect(why({ review }).ticket?.because).toBe("The review passed. Not ready yet: no proof");
  });

  it("shows the issue's own text beside its sections whenever the engine sends it", () => {
    const brief = { goal: "Faster search", reasoning: null, done: [], text: "All of it" };
    const { ticket: shown } = said(ticket(1, "awaiting_approval", { brief }));
    expect(shown).toMatchObject({ goal: "Faster search", text: "All of it" });
    expect(said(ticket(1, "awaiting_approval")).ticket?.text).toBeNull();
  });
});

describe("what the engine says of a ticket", () => {
  it("never shows a raw id, why it stopped and why this model included", () => {
    const reason = "claude-code/default (claude-opus-5-5) gave up";
    const { ticket: shown } = said(ticket(1, "needs_user", { reason }));
    expect(shown?.because).toBe("Opus 5.5 (Opus 5.5) gave up");
    expect(shown?.why?.text).toBe("Opus 5.5 (Opus 5.5) gave up");
  });
});

describe("a ready ticket's proof", () => {
  const done = ["C1", "C2", "C3", "C4", "C5"].map((id) => ({ id, text: id, check: null }));
  const ci = { head: HEAD, passed: true };
  const brief = { goal: "G", reasoning: "R", done, text: null };
  const ready = ticket(1, "in_review", { pr: 5, brief, run: run({ ci }) });
  const criterion = (id: string, status: string) => ({ id, status, why: `why ${id}`, proof: [] });
  const page = {
    reasons: ["no review verdict yet"],
    criteria: [
      { ...criterion("C1", "proven"), proof: [{ name: "a.test.ts" }, { name: "b.png" }] },
      ...[criterion("C2", "unproven"), criterion("C3", "inconclusive"), criterion("C4", "unmet")],
    ],
  } as unknown as EvidencePage;
  const rows = (read: Partial<State["proofs"] extends Map<string, infer R> ? R : never> | null) => {
    const state = stateOf([ready]);
    const whole = { state: "read" as const, page: null, error: null, at: NOW, ...read };
    if (read) state.proofs.set(proofKey(ready) as string, whole);
    return { state, proofs: view(state).ticket?.done.map((row) => row.proof) };
  };

  it("counts only what is proven, and says so of everything else", () => {
    expect(rows({ page }).proofs).toEqual([
      { state: "proved", text: "Proved by a.test.ts, b.png" },
      { state: "unproven", text: "Not proven: why C2" },
      { state: "unproven", text: "Not proven: why C3" },
      { state: "unproven", text: "Not proven: why C4" },
      { state: "unproven", text: "Not proven: nothing names it as proven" },
    ]);
  });

  it("is loading until read; a read that failed proves nothing and offers a retry", () => {
    expect(rows(null).proofs?.[0]).toEqual({ state: "loading", text: "Looking for proof…" });
    const failed = rows({ state: "failed", error: "gh is offline" });
    expect(failed.proofs?.every((proof) => proof?.state === "unproven")).toBe(true);
    expect(noticeOf(failed.state)).toMatchObject({
      kind: "proof",
      notice: { text: "Couldn't read the proof of #1: gh is offline", action: "Try again" },
    });
  });

  it("is only a ready ticket's", () => {
    expect(said(ticket(1, "awaiting_approval", { brief })).ticket?.done[0]?.proof).toBeNull();
  });
});

describe("the ticket on show", () => {
  const two = () => stateOf([ticket(1, "awaiting_approval"), ticket(2, "running", { run: run() })]);

  it("is the user's choice, else the first, else none", () => {
    expect(view(two()).ticket?.number).toBe("#1");
    expect(view({ ...two(), selected: `${REPO}#2` }).ticket?.number).toBe("#2");
    expect(view({ ...two(), selected: `${REPO}#9` }).ticket?.number).toBe("#1");
    expect(view(stateOf([])).ticket).toBeNull();
  });
});

describe("the status", () => {
  const status = (state: State, sync: Partial<State["sync"]>) =>
    view({ ...state, sync: { ...state.sync, ...sync } }).status;

  it("says GitHub is being checked while an empty board may only be early", () => {
    const empty = stateOf([]);
    expect(status(empty, { running: true })).toEqual({
      state: "connecting",
      text: "Checking GitHub for tickets…",
    });
    expect(status(empty, { at: NOW, running: true })).toBeNull();
    expect(status(empty, { error: "offline" })).toBeNull();
    expect(status(stateOf([ticket(1, "awaiting_approval")]), { running: true })).toBeNull();
  });

  it("says so too while saved tickets show but none waits for the user yet", () => {
    const saved = stateOf([ticket(1, "merged"), ticket(2, "running")]);
    expect(status(saved, { running: true })?.text).toBe("Checking GitHub for tickets…");
    expect(status(saved, { at: NOW, running: true })).toBeNull();
    expect(status(saved, { error: "offline" })).toBeNull();
  });

  it("is the engine's own while there is one", () => {
    const lost = { state: "lost" as const, text: "Can't reach the engine." };
    expect(status({ ...stateOf([]), status: lost }, { running: true })).toBe(lost);
    expect(status(firstState(), {})?.text).toBe("Connecting to the engine…");
  });
});

describe("results and settings", () => {
  const numbers = {
    ...{ attempts: 4, shipped: 3, usd_per_shipped: 3.099, merged: 4, undone: 1 },
    ...{ undone_rate: 0.25, review_minutes: "unknown" as const },
  };
  const results = (read: State["results"]["read"]) =>
    view({ ...stateOf([]), results: { window: "30d", read, error: null } }).results;

  it("says each figure and what it was before", () => {
    const previous = { ...numbers, shipped: 2, usd_per_shipped: null, review_minutes: 4 };
    const { figures } = results({ window: "30d", current: numbers, previous });
    expect(figures?.map((one) => [one.id, one.value, one.compared])).toEqual([
      ["shipped", "3", "was 2 the 30 days before"],
      ["cost", "$3.10", null],
      ["undone", "1 of 4", "was 1 of 4 the 30 days before"],
      ["review", "Not tracked yet", "was 4.0 min the 30 days before"],
    ]);
  });

  it("says so when there is nothing", () => {
    const none = { ...numbers, attempts: 0 };
    const { figures, empty } = results({ window: "30d", current: none, previous: none });
    expect([figures, empty]).toEqual([null, "Nothing recorded in the last 30 days."]);
    expect(results(null)).toMatchObject({ figures: null, empty: null }); // still loading
  });

  it("says when GitHub was last checked, and which agents can take work", () => {
    const state = { ...stateOf([]), sync: { at: NOW - 125_000, running: false, error: null } };
    state.agents = [...state.agents, { name: "codex", label: "Codex", enabled: true }];
    const { synced, toggles } = view(state).settings;
    expect(synced).toBe("Checked GitHub 2 minutes ago");
    expect(toggles.map((one) => [one.label, one.hint])).toEqual([
      ["Voice mode", null], // not read yet
      ["Merge by itself", null],
      ["Daily money limit", null],
      ["Claude Code", "Takes work"],
      ["Codex", "Not connected yet"],
    ]);
  });

  it.each([
    ["on", "On: Alfred asks in plain text, for listening"],
    ["off", "Off: Alfred offers buttons to answer with"],
    ["unset", "Off: Alfred offers buttons to answer with"],
  ] as const)("says how Alfred asks with voice mode %s", (voice, hint) => {
    const [toggle] = view({ ...stateOf([]), voice }).settings.toggles;
    expect(toggle).toMatchObject({ label: "Voice mode", hint, on: voice === "on" });
  });
});

describe("words", () => {
  it("names every id the window has met, and hides a path around one", () => {
    const state = stateOf([]);
    expect(plainText(state, "claude-code/small, then claude-haiku-5-5")).toBe(
      `Haiku 5.5, then ${modelName("claude-haiku-5-5")}`,
    );
    expect(plainText(state, "cloned /work/claude-code/1.")).toBe("cloned …");
  });

  it("names every whole id in a full log, and keeps its paths", () => {
    const log = "started: claude-opus-5-5, session 3f2a\n> Read /work/claude-code/1.ts\n";
    expect(plainLog(stateOf([]), log)).toBe(
      "started: Opus 5.5, session 3f2a\n> Read /work/claude-code/1.ts\n",
    );
  });

  it("gives the engine's own reason, without what wrapped it", () => {
    const wrapped = (text: string) =>
      problem(new Error(`Error invoking remote method 'x:y': Error: ${text}`));
    expect(wrapped('Engine answered 409: {"error":"it moved"}')).toBe("it moved");
    expect(wrapped("fetch failed")).toBe("fetch failed");
  });
});
