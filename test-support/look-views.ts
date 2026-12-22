// Views to draw a look with before, or without, an engine: every state a look must handle. All made up.

import type { Card, DoneRow, TicketView, View } from "../app/src/window/view.ts";
import type { Look } from "../engine/src/api.ts";

const card = (n: number, title: string, line: string, more: Partial<Card> = {}): Card => ({
  ...{ id: `octo/demo#${n}`, number: `#${n}`, title, line },
  ...{ selected: false, tag: null, tone: "normal" as const, ...more },
});

const done = (id: string, text: string, proof: DoneRow["proof"] = null): DoneRow => ({
  ...{ id, text, check: "unit test", proof },
});

const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the previous summary went out";

/** Text with paragraphs and a list, as issues and Alfred write it. */
const LINES = "People wait seconds for each letter.\n\n- One asked for it.\n- Two left over it.";

const waiting: TicketView = {
  ...{ id: "octo/demo#12", number: "#12", title: "Let people undo a deleted list" },
  ...{ category: "needs_yes", where: "Needs your yes" },
  goal: "Deleting a list shows an Undo button for ten seconds.",
  reasoning: "Three people wrote in this month after deleting the wrong list by mistake.",
  done: [
    done("C1", "Undo brings back the list and everything in it"),
    done("C2", "After ten seconds the list is gone for good"),
  ],
  ...{ text: null, because: null, model: "Opus 5.5, low effort", latest: null },
  why: {
    ...{ open: false, text: "It is a small feature, and Opus 5.5 is the default for those." },
    choices: [
      { id: "claude-code/default", label: "Opus 5.5", on: true },
      { id: "claude-code/small", label: "Haiku 5.5", on: false },
    ],
    efforts: ["low", "medium", "high"].map((id) => ({ id, label: id, on: id === "low" })),
  },
  actions: [
    { action: "approve", label: "Approve", main: true, key: "A" },
    { action: "sendBack", label: "Send back", main: false, key: "S" },
  ],
  ...{ note: null, busy: false },
};

const working: TicketView = {
  ...waiting,
  ...{ id: "octo/demo#9", number: "#9", title: "Speed up search on long lists" },
  ...{
    category: "working",
    where: "Working",
    why: { ...waiting.why, open: false, text: "It is the default.", choices: [], efforts: [] },
  },
  ...{ latest: "Running the search tests", actions: [] },
};

const ready: TicketView = {
  ...working,
  ...{ id: "octo/demo#7", number: "#7", title: "Remember the last open list", category: "ready" },
  ...{ where: "Ready to check", latest: null },
  done: [
    done("C1", "The app opens on the list you left", {
      state: "proved",
      text: "Passed in CI: e2e",
    }),
    done("C2", "It works offline too", { state: "unproven", text: "Nothing proves this yet" }),
    done("C3", "Settings can turn it off", { state: "loading", text: "Looking for proof…" }),
  ],
  actions: [{ action: "openPr", label: "Open pull request", main: true, key: null }],
};

const stopped: TicketView = {
  ...waiting,
  ...{ id: "octo/demo#5", number: "#5", title: LONG, model: null, why: null, done: [] },
  ...{ goal: null, reasoning: null, text: "The summary is too long. Please make it shorter." },
  because: "It is a large ticket, so it needs you to split it or say how to go on.",
  actions: [
    { action: "tryAgain", label: "Try again", main: true, key: null },
    { action: "reviewAgain", label: "Review again", main: false, key: null },
  ],
};

const undo: TicketView = {
  ...{ ...working, id: waiting.id, number: waiting.number, title: waiting.title },
  ...{ latest: null, note: "Approved. Work starts in 6 seconds." },
  actions: [{ action: "undo", label: "Undo", main: true, key: "Z" }],
};

const CARDS = {
  needs_yes: [
    card(12, waiting.title, "Opus 5.5, low effort"),
    card(5, LONG, "Stopped", { tag: "Stopped", tone: "problem" }),
  ],
  working: [
    card(9, working.title, "Running the search tests", { tone: "live" }),
    card(8, "Add a dark icon", "Waits for a free slot", { tag: "Waiting" }),
  ],
  ready: [card(7, ready.title, "Checked by the reviewer", { tag: "Not reviewed" })],
  shipped: [card(3, "Show the date on each item", "Shipped")],
};

const NONE: typeof CARDS = { needs_yes: [], working: [], ready: [], shipped: [] };
const status = (text: string) => ({ state: "connecting" as const, text });

/** As long as it gets: a failed start ends with the engine's last log lines. */
const STUCK = `Can't start the engine: The engine did not start on port 4517 within 10000 ms. Engine log (/Users/someone/.istack/engine.log):
file:///Applications/iStack.app/Contents/Resources/app.asar/dist/engine/src/conductor/store.js:412
    throw new Error("The store is from a newer version");
    ^
Error: The store (/Users/someone/.istack/conductor.db) is from a newer version of iStack: it is at version 12 and this app knows 11
    at openStore (file:///Applications/iStack.app/Contents/Resources/app.asar/dist/engine/src/conductor/store.js:412:11)`;

const LABELS = {
  ...{ needs_yes: "Needs your yes", working: "Working", ready: "Ready to check" },
  shipped: "Shipped",
};

const groups = (cards: typeof CARDS, selected: string | null): View["groups"] =>
  (["needs_yes", "working", "ready", "shipped"] as const).map((category) => ({
    ...{ category, label: LABELS[category] },
    count: category === "shipped" && cards.shipped.length ? 18 : cards[category].length,
    cards: cards[category].map((one) => ({ ...one, selected: one.id === selected })),
  }));

function view(look: Look, more: Partial<View> = {}, cards = CARDS): View {
  const ticket = more.ticket === undefined ? waiting : more.ticket;
  return {
    ...{ look, status: null, notice: null, panel: null, log: null },
    groups: groups(cards, ticket?.id ?? null),
    bar: {
      ...{ text: "", placeholder: "Tell Alfred what you want", busy: false, canSend: false },
      dictate: { label: "Dictate", hint: null },
    },
    alfred: {
      ...{ phase: "idle", status: null, messages: [], choices: [], drafts: [], error: null },
      ...{ canFile: false, fileLabel: "File it", publicNote: null, canCancel: false },
    },
    results: {
      ...{ window: "30d", empty: null },
      windows: [
        { id: "7d", label: "7 days", on: false },
        { id: "30d", label: "30 days", on: true },
        { id: "all", label: "All time", on: false },
      ],
      figures: [
        { id: "shipped", label: "Shipped", value: "18", compared: "was 11" },
        { id: "cost", label: "Cost per shipped ticket", value: "$3.10", compared: "was $4.20" },
        { id: "undone", label: "Undone after shipping", value: "1 of 18", compared: null },
        { id: "review", label: "Your review time", value: "Not tracked yet", compared: null },
      ],
    },
    settings: {
      looks: [
        { id: "arcade", label: "Arcade", on: look === "arcade" },
        { id: "kitchen", label: "Kitchen", on: look === "kitchen" },
        { id: "midnight", label: "Midnight", on: look === "midnight" },
      ],
      toggles: [
        {
          id: "voice",
          label: "Voice mode",
          hint: "Alfred asks in plain text",
          on: false,
          disabled: false,
        },
        { id: "claude-code", label: "Claude Code", hint: null, on: true, disabled: false },
        { id: "codex", label: "Codex", hint: "Not connected yet", on: false, disabled: true },
      ],
      efforts: ["low", "medium", "high"].map((id) => ({ id, label: id, on: id === "medium" })),
      ...{ synced: "Checked GitHub 2 minutes ago", syncing: false, error: null },
    },
    ...more,
    ticket,
  };
}

const many = (from: number) =>
  Array.from({ length: 12 }, (_, i) =>
    card(from + i, i % 3 ? `Ticket ${from + i}` : LONG, "Opus 5.5, medium effort"),
  );

const LONG_DRAFTS: Partial<View["alfred"]> = {
  ...{ phase: "drafted", messages: [{ id: "m1", from: "user", text: LINES }], canFile: true },
  ...{ fileLabel: "File all 4", publicNote: "This repo is public: anyone can read these." },
  drafts: [1, 2, 3, 4].map((n) => ({
    ...{ id: `d${n}`, title: LONG, goal: `${LONG}.`, reasoning: LINES },
    done: Array.from({ length: 6 }, (_, i) => ({
      ...{ id: `C${i}`, text: `${LONG}, part ${i + 1}`, check: "an e2e test" },
    })),
  })),
};

/** Every view by name, in `look`. */
export function lookViews(look: Look): Record<string, View> {
  const plain = view(look);
  const alfred = (more: Partial<View["alfred"]>) =>
    view(look, { panel: "alfred", alfred: { ...plain.alfred, canCancel: true, ...more } });
  const asked = { id: "m1", from: "user" as const, text: "Make search faster" };
  return {
    waiting: plain,
    whyOpen: view(look, {
      ticket: { ...waiting, why: waiting.why && { ...waiting.why, open: true } },
    }),
    working: view(look, { ticket: working }),
    ready: view(look, { ticket: ready }),
    stopped: view(look, { ticket: stopped }),
    undo: view(look, { ticket: undo }),
    empty: view(look, { ticket: null }, NONE),
    connecting: view(look, { ticket: null, status: status("Connecting to the engine…") }, NONE),
    firstCheck: view(look, { ticket: null, status: status("Checking GitHub for tickets…") }, NONE),
    stuck: view(
      look,
      {
        ticket: null,
        status: {
          state: "lost",
          text: STUCK,
        },
      },
      NONE,
    ),
    full: view(
      look,
      { ticket: { ...waiting, title: LONG } },
      { needs_yes: many(20), working: many(40), ready: many(60), shipped: many(80) },
    ),
    lost: view(look, {
      status: { state: "lost", text: "Can't reach the engine. Trying again…" },
      notice: { text: "Automatic reviews are paused.", tone: "error", action: "Resume" },
    }),
    log: view(look, {
      ...{ ticket: working, panel: "log" as const },
      log: { title: "#9 log", text: "Reading the code\nRunning the search tests\n".repeat(40) },
    }),
    results: view(look, { panel: "results" }),
    settings: view(look, { panel: "settings" }),
    thinking: alfred({
      phase: "thinking",
      status: "Alfred is reading the code…",
      messages: [asked],
    }),
    asking: alfred({
      phase: "asking",
      messages: [asked, { id: "m2", from: "alfred", text: "Which search is slow?" }],
      choices: ["Search inside a list", "Search across lists"],
    }),
    askingLines: alfred({
      phase: "asking",
      messages: [asked, { id: "m2", from: "alfred", text: LINES }],
    }),
    drafted: alfred({
      ...{ phase: "drafted", messages: [asked], canFile: true, fileLabel: "File it" },
      publicNote: "This repo is public: anyone can read this ticket.",
      drafts: [
        {
          ...{ id: "d1", title: "Make search inside a list fast" },
          goal: "Searching a list of 5,000 items answers in under 100 ms.",
          reasoning: "People with long lists wait seconds for each letter.",
          done: [{ id: "C1", text: "5,000 items answer in under 100 ms", check: "benchmark" }],
        },
      ],
    }),
    draftedLong: alfred(LONG_DRAFTS),
    refused: alfred({
      ...{ ...LONG_DRAFTS, status: "Filed so far: #14" },
      error: `GitHub refused "${LONG}"`,
    }),
    failed: alfred({
      phase: "failed",
      messages: [asked],
      error: "Alfred stopped at his time limit.",
    }),
  };
}
