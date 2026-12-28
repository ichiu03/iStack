// Views to draw a look with before, or without, an engine: every state a look must handle. All made up.

import type {
  Card,
  DoneRow,
  ReportEntry,
  ReportGroup,
  ReportView,
  TicketView,
  View,
} from "../app/src/window/view.ts";
import type { Look } from "../engine/src/api.ts";

const card = (n: number, title: string, line: string, more: Partial<Card> = {}): Card => ({
  ...{ id: `octo/demo#${n}`, number: `#${n}`, title, line },
  ...{ selected: false, tag: null, tone: "normal" as const, agent: null, ...more },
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
  ...{ category: "needs_yes", where: "Needs you" },
  goal: "Deleting a list shows an Undo button for ten seconds.",
  reasoning: "Three people wrote in this month after deleting the wrong list by mistake.",
  done: [
    done("C1", "Undo brings back the list and everything in it"),
    done("C2", "After ten seconds the list is gone for good"),
  ],
  ...{ text: null, because: null, model: "Opus 5.5, low effort", latest: null, agents: [] },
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
  agents: [{ role: "builder", label: "Being built by", name: "Ricky", working: true }],
};

const ready: TicketView = {
  ...working,
  ...{ id: "octo/demo#7", number: "#7", title: "Remember the last open list", category: "ready" },
  ...{ where: "Ready to try", latest: null },
  agents: [
    { role: "builder", label: "Built by", name: "Bob", working: false },
    { role: "reviewer", label: "Reviewed by", name: "Lucy", working: false },
  ],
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

const UNCHANGED = { above: "Unchanged, above", below: "Unchanged, below" };
/** A finished ticket that changes tests and checks, with the longest names one could have. */
const checks: TicketView = {
  ...ready,
  checks: {
    intro: "Every line it changes in the tests and checks that judge it. It waits for your label.",
    files: [
      {
        ...{ file: "biome.json", facts: [], fold: null, beside: UNCHANGED },
        changes: [
          {
            ...{ above: '  "suspicious": {', below: "  }" },
            ...{ before: '    "noVar": "error"', after: '    "noVar": "off"' },
          },
          { above: null, before: null, after: "", below: null },
        ],
      },
      {
        file: "engine/test/a-very-long-name-of-a-test.test.ts",
        facts: [`The test \u201c${LONG}\u201d is gone.`],
        fold: "Show its 24 changed lines",
        beside: UNCHANGED,
        changes: [{ above: null, before: `it("${LONG}", () => {`, after: null, below: null }],
      },
    ],
    says: "Its agent says: \u201cThe rule counts a table of cases as one long function.\u201d",
    link: "https://github.com/octo/demo/pull/107/files",
  },
};

const stopped: TicketView = {
  ...waiting,
  ...{ id: "octo/demo#5", number: "#5", title: LONG, model: null, why: null, done: [] },
  ...{ goal: null, reasoning: null, text: "The summary is too long. Please make it shorter." },
  because:
    "Its agent can't go on: the sample file isn't there, so it needs you to say how to go on.",
  actions: [
    { action: "tryAgain", label: "Try again", main: true, key: null },
    { action: "reviewAgain", label: "Review again", main: false, key: null },
  ],
};

const HOLDS = "1 commit and 3 changed or new files (a.ts, src/b.ts, notes.md)";
const KEEP_OR_DELETE = [
  { choice: "keep" as const, label: "Keep it" },
  { choice: "delete" as const, label: "Delete it" },
];
/** Merged, with copies on the Mac that hold work which is nowhere else. */
const unsaved: TicketView = {
  ...{ ...ready, id: "octo/demo#3", number: "#3", title: LONG, done: [], actions: [] },
  ...{ category: "shipped", where: "Shipped" },
  copies: [
    {
      ...{ attempt: 1, path: `/Users/someone/.istack/work/octo/demo/${"x".repeat(60)}/issue-3-1` },
      text: `Not all of this ticket's work on your Mac is on GitHub: its copy holds ${HOLDS}.`,
      buttons: KEEP_OR_DELETE,
    },
    {
      ...{ attempt: 2, path: "/Users/someone/.istack/work/octo/demo/issue-3-2", buttons: [] },
      text: "You gave up the copy that try 2 worked in. It is deleted in a moment.",
    },
    {
      ...{ attempt: null, path: null, buttons: KEEP_OR_DELETE },
      text: "This ticket was closed without a merge, and this isn't on GitHub: 2 commits.",
    },
  ],
  notDeleted: "iStack couldn't delete all it made for this ticket on your Mac: no permission.",
};

const NO_LEFTOVERS: View["settings"]["leftovers"] = {
  ...{ busy: null, said: null, error: null, summary: null, items: [], simulators: [] },
  ...{ findLabel: "Clean up old leftovers", cleanLabel: null },
};
const leftover = (id: string, tick: boolean | null, note: string | null = null) => ({
  ...{ id, tick, note, text: "Ticket #7, try 1: its copy of the project", size: "1.2 GB" },
  path: `/Users/someone/.istack/work/octo/demo/${"x".repeat(60)}/${id}`,
});
const LEFTOVERS: View["settings"]["leftovers"] = {
  ...{ ...NO_LEFTOVERS, said: "Deleted 2, which freed 3.0 GB.", findLabel: "Look again" },
  summary: "4 leftovers, 4.8 GB. 40.2 GB free on this Mac.",
  error: "Couldn't delete 1: couldn't delete /Users/someone/x: Permission denied",
  items: [
    leftover("clean", null),
    leftover("unticked", false, `Not on GitHub: ${HOLDS}. It stays unless you tick it.`),
    leftover("ticked", true, "iStack couldn't check what is in it. It stays unless you tick it."),
  ],
  ...{ simulators: ["iPhone 17, iOS 26.1: 3.0 GB"], cleanLabel: "Delete 2, 2.4 GB" },
};

const undo: TicketView = {
  ...{ ...working, id: waiting.id, number: waiting.number, title: waiting.title },
  ...{ latest: null, note: "Approved. Work starts in 6 seconds.", agents: [] },
  actions: [{ action: "undo", label: "Undo", main: true, key: "Z" }],
};

const CARDS = {
  needs_yes: [
    card(12, waiting.title, "Opus 5.5, low effort"),
    card(5, LONG, "Stopped", { tag: "Stopped", tone: "problem" }),
  ],
  working: [
    card(9, working.title, "Running the search tests", { tone: "live", agent: "Ricky" }),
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
  ...{ needs_yes: "Needs you", working: "Working", ready: "Ready to try" },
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
        {
          ...{ id: "auto_merge", label: "Merge by itself", hint: "You merge each pull request" },
          ...{ on: false, disabled: false },
        },
        { id: "claude-code", label: "Claude Code", hint: null, on: true, disabled: false },
        { id: "codex", label: "Codex", hint: "Not connected yet", on: false, disabled: true },
      ],
      names: { list: NAMES, starting: true, text: "", canAdd: false, error: null },
      leftovers: NO_LEFTOVERS,
      ...{ synced: "Checked GitHub 2 minutes ago", syncing: false, error: null },
    },
    report: { label: MISSED, isNew: false, waiting: null, error: null, report: null },
    ...more,
    ticket,
  };
}

const MISSED = "What you missed";

const missed = (n: number, title: string, more: Partial<ReportEntry> = {}): ReportEntry => ({
  ...{ id: `e${n}`, number: `#${n}`, title, tag: null, what: null, advice: null, risk: null },
  ...{ todo: null, why: null, said: null, notes: [], proof: null },
  buttons: [
    {
      ...{ id: "ticket", label: `Show ticket #${n}` },
      intent: { do: "showTicket", ticket: `octo/demo#${n}` },
    },
    {
      ...{ id: "pr", label: `Open pull request #${n + 100}` },
      intent: { do: "openLink", link: `https://github.com/octo/demo/pull/${n + 100}` },
    },
  ],
  ...more,
});

const PROOF: ReportEntry["proof"] = {
  done: [
    { id: "C1", text: "Each item shows its date", proved: true, proof: "Proved by e2e" },
    { id: "C2", text: "Old items too", proved: false, proof: "Not proven: nothing names it" },
  ],
  review: ["Small and clear. The date is set once.", "minor: A comment repeats the code"],
  notes: ["1 criterion has no proof"],
};

const GROUPS: ReportGroup[] = [
  {
    ...{ id: "waiting", label: "Waits for you" },
    entries: [
      missed(12, waiting.title, {
        what: "It is ready to start and needs your yes. The bot is run by one file, not three.",
        advice: {
          pick: "Recommended: Say yes.",
          why: "It says what done means, with 3 checks, and it is low risk.",
        },
        ...{ risk: "Risk: low", todo: "You can: Say yes to it, or send it back." },
      }),
      missed(7, ready.title, {
        ...{ id: "e7-check", what: "It is finished, and waits for you to try and merge it." },
        advice: {
          pick: "Recommended: Try it, then merge it.",
          why: "Its checks and its review passed. It is high risk, so see it work first.",
        },
        risk: "Risk: high",
        todo: "You can: Try it, then merge its pull request on GitHub.",
        notes: ["Not merged: this is a high-risk ticket, so it waits for you."],
      }),
    ],
  },
  {
    ...{ id: "merged", label: "Merged by itself" },
    entries: [
      missed(3, "Show the date on each item", { tag: "Dec 21, 6:40 PM, low risk", proof: PROOF }),
    ],
  },
  {
    ...{ id: "shipped", label: "Merged by you" },
    entries: [missed(2, "Sort lists by name", { tag: "Dec 21, 7:05 PM" })],
  },
  {
    ...{ id: "ready", label: "Ready to try" },
    entries: [
      missed(4, "Pick a colour for each list", {
        ...{ tag: "low risk", why: "Its checks and its review passed." },
        notes: ["It passed everything: iStack merges it next."],
      }),
    ],
  },
  {
    ...{ id: "stuck", label: "Got stuck" },
    entries: [
      missed(5, LONG, {
        ...{ tag: "Dec 21, 8:12 PM", why: "Opus 5.5: it ended without a pull request." },
        said: "The agent's own words: “The sample file the ticket names isn't in the repo.”",
        notes: ["Now: Approved. It is about to start."],
      }),
    ],
  },
  {
    ...{ id: "sent_back", label: "Sent back for fixes" },
    entries: [
      missed(6, "Remember the last list", {
        ...{ tag: "Dec 21, 8:40 PM", why: "The review asked for 1 fix." },
        said: "The reviewer's own words: “The list is forgotten when the app quits.”",
        notes: ["Now: A run is going."],
      }),
    ],
  },
  {
    ...{ id: "working", label: "Being worked on" },
    entries: [missed(9, working.title, { tag: "Opus 5.5", why: "A run is going." })],
  },
];

const REPORT: ReportView = {
  ...{ id: "r1", stale: null, groups: GROUPS, period: "From Dec 20, 6:00 PM to Dec 21, 9:14 PM" },
  summary:
    "2 wait for you (1 finished, 1 for your yes); 1 merged by iStack; 1 merged by you; 1 ready to try; 1 got stuck; 1 sent back for fixes; 1 in progress; $4.20 spent.",
  spent:
    "Spent: $4.20 in this time (plan usage, not real money). Today so far: $6.75, of your $200.00 daily limit.",
};

/** As much and as long as a report gets: many entries, and words without a space to break at. */
const LONG_REPORT: ReportView = {
  ...{ ...REPORT, id: "r2", summary: `${REPORT.summary} ${LONG}.` },
  stale: "GitHub couldn't be read in time, so some of this is as iStack last saw it.",
  groups: GROUPS.map((group) => ({
    ...group,
    entries: Array.from({ length: 8 }, (_, i) =>
      missed(20 + i, i % 2 ? "x".repeat(140) : `${LONG}, ${LONG}`, {
        ...{ ...group.entries[0], id: `${group.id}-${i}`, number: `#${1200 + i}` },
        ...{ title: i % 2 ? "x".repeat(140) : `${LONG}, ${LONG}`, why: `${LONG}. ${LONG}.` },
        ...{ what: `${LONG}. ${LONG}.`, said: `${LONG}. ${"z".repeat(120)}` },
        notes: [LONG, `path/${"y".repeat(120)}`],
      }),
    ),
  })),
};

/** The widest name the engine keeps, and a number after it. */
const WIDEST = "Wolfgang Wellington 2";

const many = (from: number, agent: string | null = null) =>
  Array.from({ length: 12 }, (_, i) =>
    card(from + i, i % 3 ? `Ticket ${from + i}` : LONG, "Opus 5.5, medium effort", {
      agent: agent && (i % 2 ? agent : "Bob"),
    }),
  );
/** One in each category, all with long titles, the working one with the widest name. */
const one = (from: number, agent: string | null = null) => [
  card(from, LONG, "Reading the code of the weekly summary email", { agent }),
];

/** Twenty, as many as there are to start with. */
const NAMES = [
  ...["Bob", "Ricky", "Sam", "Lucy", "Max", "Nina", "Joe", "Rosa", "Leo", "Molly"],
  ...["Ann", "Ben", "Cora", "Dan", "Ella", "Fred", "Grace", "Hugo", "Iris", "Jack"],
];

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
  const reported = (more: Partial<View["report"]>) =>
    view(look, { panel: "report", report: { ...plain.report, ...more } });
  const asked = { id: "m1", from: "user" as const, text: "Make search faster" };
  return {
    waiting: plain,
    whyOpen: view(look, {
      ticket: { ...waiting, why: waiting.why && { ...waiting.why, open: true } },
    }),
    working: view(look, { ticket: working }),
    ready: view(look, { ticket: ready }),
    checks: view(look, { ticket: checks }),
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
      { needs_yes: many(20), working: many(40, WIDEST), ready: many(60), shipped: many(80) },
    ),
    single: view(
      look,
      {
        ticket: {
          ...{ ...working, id: "octo/demo#40", number: "#40", title: LONG },
          agents: [
            { role: "builder", label: "Built by", name: WIDEST, working: false },
            { role: "reviewer", label: "Being reviewed by", name: WIDEST, working: true },
          ],
        },
      },
      { needs_yes: one(20), working: one(40, WIDEST), ready: one(60), shipped: one(80) },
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
    unsaved: view(look, { ticket: unsaved }),
    leftovers: view(look, {
      ...{ panel: "settings", settings: { ...plain.settings, leftovers: LEFTOVERS } },
    }),
    mergesHeld: view(look, {
      panel: "settings",
      settings: {
        ...plain.settings,
        toggles: plain.settings.toggles.map((one) =>
          one.id === "auto_merge"
            ? {
                ...{ ...one, on: true },
                hint: "Nothing is merged by itself while automatic reviews are paused",
              }
            : one,
        ),
      },
    }),
    report: reported({ report: REPORT }),
    reportQuiet: reported({
      report: {
        ...{ ...REPORT, id: "r3", spent: null, groups: GROUPS.slice(0, 1) },
        summary: "Nothing new since you last looked. This still waits for you.",
      },
    }),
    reportNothing: reported({
      report: {
        ...{ ...REPORT, id: "r4", spent: null, groups: [] },
        summary: "Nothing new since you last looked. You're all caught up.",
      },
    }),
    reportStale: reported({ report: { ...REPORT, stale: LONG_REPORT.stale } }),
    reportLong: reported({ report: LONG_REPORT }),
    reportWaiting: reported({
      waiting: "Checking where everything stands. This can take half a minute.",
    }),
    reportFailed: reported({
      error: `Couldn't make a new report: ${LONG}`,
      report: REPORT,
    }),
    reportNew: view(look, {
      report: { ...plain.report, label: `${MISSED}, new report`, isNew: true },
      notice: {
        ...{ text: "There is a new report of what you missed.", tone: "info", action: "Read it" },
      },
    }),
    names: view(look, {
      panel: "settings",
      settings: {
        ...plain.settings,
        names: {
          ...{ list: [...NAMES, WIDEST, "Zoë"], starting: false, text: "Ricky", canAdd: true },
          error: "Ricky is on the list already",
        },
      },
    }),
    settingsFailed: view(look, {
      panel: "settings",
      settings: {
        ...plain.settings,
        error: "Couldn't save: the engine did not answer",
      },
    }),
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
    askingMany: alfred({
      phase: "asking",
      messages: [asked, { id: "m2", from: "alfred", text: "Where should search work?" }],
      ticks: ["Inside a list", "Across lists", LONG].map((choice, i) => ({
        ...{ choice, on: i === 0, recommended: i < 2, disabled: false },
      })),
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
