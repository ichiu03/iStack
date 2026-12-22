// "What you missed" in the window: what the panel says of a report, and when one is read, asked for
// and marked as seen, with an engine the test plays.
import { expect, it, vi } from "vitest";
import type { BoardTicket, CatchUp, TicketState } from "../../engine/src/api.ts";
import { reportPart } from "../src/window/core-report.ts";
import { hasNews, reportPanelView } from "../src/window/core-report-view.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView, noticeOf } from "../src/window/core-view.ts";

const SITE = "https://github.com/octo/demo";
const AT = "2026-12-21T12:00:00Z";
const HELD = "Nothing is merged by itself while automatic reviews are off";

const about = (number: number, more: object = {}) => ({
  ...{ number, title: `Ticket ${number}`, link: `${SITE}/issues/${number}`, at: AT },
  ...{ pr: number + 100, pr_link: `${SITE}/pull/${number + 100}`, ...more },
});
const waits = (number: number, what: string, more: object = {}) =>
  about(number, {
    ...{ for: what, why: `Why ${number}`, notes: [], not_merged: null, merging: false },
    ...more,
  });

const report = (id: string, more: object = {}): CatchUp =>
  ({
    ...{ id, reason: "requested", since: AT, made_at: AT, seen: false, empty: false },
    ...{ summary: "1 merged by iStack.", stale: null, merged: [], shipped: [], stopped: [] },
    ...{ failed: [], waiting: [], working: [], auto_merge: { auto_merge: "on", held: null } },
    spent: { usd: 1.5, today_usd: 3, daily_limit_usd: null },
    ...more,
  }) as CatchUp;

/** The window with that report, ticket 1 being where `now` says. */
function stateOf(
  last: CatchUp | null,
  reviews = "on",
  now: TicketState = "awaiting_approval",
): State {
  const tickets = [{ repo: "octo/demo", number: 1, state: now } as BoardTicket];
  const board = { repo: "octo/demo", tickets, choices: [], reviews: { state: reviews, why: null } };
  const state = { ...firstState(), board } as unknown as State;
  Object.assign(state.report, { last, read: true });
  return state;
}
const shownOf = (last: CatchUp, reviews?: string, now?: TicketState) => {
  const { report: shown } = reportPanelView(stateOf(last, reviews, now));
  if (!shown) throw new Error("no report");
  return shown;
};

const done = [
  { id: "C1", text: "It works", status: "proven", why: "", proof: [{ name: "e2e" }] },
  { id: "C2", text: "Offline too", status: "unproven", why: "nothing names it", proof: [] },
];
const FULL = report("full", {
  ...{ waiting: [waits(1, "yes")], shipped: [about(3)], stopped: [about(4, { why: "Too big" })] },
  merged: [
    about(2, {
      ...{ risk: "low", done, notes: ["a flag"] },
      review: { verdict: "ship", summary: "Fine.", findings: [{ severity: "minor", title: "x" }] },
    }),
  ],
  failed: [about(5, { why: "Opus 5.5: it crashed" })],
  working: [about(6, { model: "Opus 5.5", doing: "A run is going." })],
});

it("is read from what waits down to the money, without empty groups", () => {
  const { groups, summary, spent } = shownOf(FULL);
  expect(groups.map(({ label, entries }) => [label, entries.map((one) => one.number)])).toEqual([
    ["Waits for you", ["#1"]],
    ["Merged by itself", ["#2"]],
    ["Merged by you", ["#3"]],
    ["Stopped or failed", ["#4", "#5"]],
    ["Being worked on", ["#6"]],
  ]);
  expect(groups[3]?.entries.map((one) => [one.tag?.split(" Dec")[0], one.why])).toEqual([
    ["Stopped", "Too big"],
    ["Run failed", "Opus 5.5: it crashed"],
  ]);
  expect([summary, spent]).toEqual([
    "1 merged by iStack.",
    "Spent: $1.50 in this time. Today so far: $3.00.",
  ]);
  const limited = report("limit", { spent: { usd: 0, today_usd: 3, daily_limit_usd: 200 } });
  expect(shownOf(limited).spent).toContain("Today so far: $3.00, of your $200.00 daily limit.");
  expect(shownOf(limited).groups).toEqual([]);
});

it("says what a merge went by, and what in it wasn't proven", () => {
  expect(shownOf(FULL).groups[1]?.entries[0]?.proof).toEqual({
    done: [
      { id: "C1", text: "It works", proved: true, proof: "Proved by e2e" },
      { id: "C2", text: "Offline too", proved: false, proof: "Not proven: nothing names it" },
    ],
    ...{ review: ["Fine.", "minor: x"], notes: ["a flag"] },
  });
});

it("says what to do about each ticket that waits, and why it wasn't merged", () => {
  const kinds = ["yes", "stopped", "check", "label", "resume"];
  const more = { notes: ["a flag"], not_merged: "Not merged: high risk." };
  const all = report("waits", { waiting: kinds.map((one, i) => waits(i + 1, one, more)) });
  const entries = shownOf(all, "paused").groups[0]?.entries ?? [];
  const todo = ["Say yes", "why it stopped", "Check the pull request", "tests-approved", "Resume"];
  expect(entries.map((one, i) => one.todo?.includes(todo[i] ?? "?"))).toEqual(
    kinds.map(() => true),
  );
  const ready = "It is ready to start and needs your yes."; // not why it would go to its model
  const whys = [ready, ...kinds.slice(1).map((_, i) => `Why ${i + 2}`)];
  expect(entries.map((one) => one.why)).toEqual(whys);
  expect(entries[2]?.notes).toEqual(["a flag", "Not merged: high risk."]);
  const buttons = (i: number) => entries[i]?.buttons.map((one) => one.intent);
  expect(buttons(0)).toEqual([
    { do: "showTicket", ticket: "octo/demo#1" },
    { do: "openLink", link: `${SITE}/pull/101` },
  ]);
  expect(buttons(4)).toEqual([
    { do: "resumeReviews" },
    { do: "openLink", link: `${SITE}/issues/5` }, // the board no longer has it
    { do: "openLink", link: `${SITE}/pull/105` },
  ]);
  const resumed = shownOf(all, "on").groups[0]?.entries[4];
  expect([resumed?.todo, resumed?.buttons.length]).toEqual([null, 2]);
});

it("says where a ticket that waited has got to since, and no longer what to do about it", () => {
  const more = { not_merged: "It passed everything: iStack merges it next." };
  const seen = (kind: string, now: TicketState) => {
    const all = report("moved", { waiting: [waits(1, kind, more)] });
    const { why = "", todo, notes } = shownOf(all, "paused", now).groups[0]?.entries[0] ?? {};
    return [why, todo, notes];
  };
  const moved: [string, TicketState, string][] = [
    ["check", "merged", "Merged since this report."],
    ["label", "merged", "Merged since this report."],
    ["resume", "merged", "Merged since this report."],
    ["yes", "approved", "You said yes to it since this report."],
    ["yes", "running", "Work on it has started since this report."],
    ["stopped", "awaiting_approval", "It waits for your yes now."],
    ["check", "needs_user", "It has stopped since this report."],
  ];
  for (const [kind, now, says] of moved) expect(seen(kind, now)).toEqual([says, null, []]);
  const still: [string, TicketState][] = [
    ["yes", "awaiting_approval"],
    ["stopped", "needs_user"],
    ["check", "in_review"],
    ["label", "in_review"],
    ["resume", "in_review"],
  ];
  for (const [kind, now] of still) expect(seen(kind, now)[1]).toMatch(/[a-z]/);
});

it("doesn't ask the user to merge what iStack is merging", () => {
  const note = "It passed everything: iStack merges it next.";
  const all = report("merging", {
    waiting: [waits(1, "check", { not_merged: note, merging: true })],
  });
  const one = shownOf(all, "on", "in_review").groups[0]?.entries[0];
  expect([one?.todo, one?.why, one?.notes]).toEqual([null, "Why 1", [note]]);
});

it("without news is one friendly line, what waits, and what may be out of date", () => {
  const more = { empty: true, stale: "GitHub couldn't be read.", working: [about(6)] };
  const quiet = shownOf(report("quiet", { ...more, waiting: [waits(1, "yes")] }));
  expect(quiet).toMatchObject({ spent: null, stale: "GitHub couldn't be read." });
  expect(quiet.summary).toBe("Nothing new since you last looked. This still waits for you.");
  expect(quiet.groups.map((one) => one.id)).toEqual(["waiting"]);
  const none = shownOf(report("none", { ...more, since: null }));
  expect(none.summary).toBe("Nothing has happened yet. You're all caught up.");
  expect(none.groups).toEqual([]);
});

it("is offered, and marked New, only while it has news the user hasn't seen", () => {
  const told = (state: State) => [
    reportPanelView(state).isNew,
    reportPanelView(state).label,
    noticeOf(state)?.notice?.action ?? null,
  ];
  expect(told(stateOf(FULL))).toEqual([true, "What you missed, new report", "Read it"]);
  const old = [false, "What you missed", null];
  expect(told(stateOf({ ...FULL, seen: true }))).toEqual(old);
  expect(told(stateOf({ ...FULL, empty: true }))).toEqual(old);
  expect(told(stateOf(null))).toEqual(old);
  expect(told({ ...stateOf(FULL), panel: "report" })).toEqual(old);
  // What needs the user comes first; that reviews are off, which stays so, doesn't.
  expect(noticeOf({ ...stateOf(FULL), failed: "Couldn't do it" })?.kind).toBe("failed");
  const off = stateOf(FULL);
  Object.assign(off.board?.reviews ?? {}, { state: "off", why: "review.enabled is false" });
  expect(noticeOf(off)?.kind).toBe("report");
});

it("the switch says who merges, and why nothing is merged while it is held", () => {
  const said = (autoMerge: State["autoMerge"], more: Partial<State> = {}) => {
    const { settings } = buildView({ ...firstState(), autoMerge, ...more }, {} as never, 0);
    const { on, hint, disabled } = settings.toggles.find((one) => one.id === "auto_merge") ?? {};
    return [on, hint, disabled];
  };
  expect(said(null)).toEqual([false, null, true]); // not read yet
  const off = [false, "You merge each pull request", false];
  expect(said({ auto_merge: "off", held: null })).toEqual(off);
  expect(said({ auto_merge: "off", held: HELD })).toEqual(off);
  const [on, hint] = said({ auto_merge: "on", held: null });
  expect(on).toBe(true);
  expect(hint).toMatch(/^Merges what passed every check and the review\. High-risk .*you$/);
  expect(hint).toContain("tests-approved");
  expect(said({ auto_merge: "on", held: HELD })).toEqual([true, HELD, false]);
  expect(said({ auto_merge: "on", held: null }, { saving: true })[2]).toBe(true);
});

/** The panel's part, with an engine whose last report is `last` and that makes `made` next. */
function panel(last: CatchUp | null, made: () => Promise<CatchUp> = async () => report("made")) {
  const state = stateOf(null);
  state.report.read = false;
  const calls: string[] = [];
  const engine = { seen: async () => {} };
  const part = reportPart({
    ...{ state, changed: () => {} },
    bridge: {
      catchUp: async () => {
        calls.push("read");
        return { report: last };
      },
      makeCatchUp: async () => {
        calls.push("make");
        return { report: await made() };
      },
      seenCatchUp: async (id) => {
        calls.push(`seen ${id}`);
        await engine.seen();
        return { report: null };
      },
    },
  });
  const open = () => {
    state.panel = "report";
    return part.opened();
  };
  const close = () => {
    state.panel = null;
  };
  const shown = () => reportPanelView(state).report?.id;
  /** The report it began with was read, and marked as seen, each once. */
  const marked = async () => {
    await vi.waitFor(() => expect(state.report.last?.seen).toBe(true));
    expect(calls).toEqual(["read", "seen unread"]);
  };
  return { state, calls, engine, part, open, close, shown, marked };
}

it("read as the window opens, isn't marked as seen until it is shown, and then once", async () => {
  const { part, calls, open, shown, state, marked } = panel(report("unread"));
  await part.read();
  expect([calls, hasNews(state)]).toEqual([["read"], true]);
  await open();
  expect(shown()).toBe("unread");
  await marked();
});

it("is marked once, also when it is opened again before the engine has answered", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { part, engine, open, close, marked } = panel(report("unread"));
  engine.seen = () => promise;
  await part.read();
  await open();
  close();
  await open();
  resolve();
  await marked();
});

it("opened with nothing unread, or only one without news, asks for a new one", async () => {
  for (const last of [null, report("old", { seen: true }), report("quiet", { empty: true })]) {
    const { part, calls, open, shown } = panel(last);
    await part.read();
    await open();
    expect(shown()).toBe("made");
    expect(calls).toEqual(["read", "make", "seen made"]);
  }
});

it("reads the last one first when that failed as the window opened", async () => {
  const { calls, open, shown } = panel(report("unread"));
  await open();
  expect([shown(), calls]).toEqual(["unread", ["read", "seen unread"]]);
});

it("has the user wait for a new one, asked for once however often they press", async () => {
  const { promise, resolve } = Promise.withResolvers<CatchUp>();
  const { part, calls, open, shown, state } = panel(report("old", { seen: true }), () => promise);
  await part.read();
  const opening = open();
  part.make();
  open();
  expect([shown(), reportPanelView(state).waiting]).toEqual([
    undefined,
    "Checking where everything stands. This can take half a minute.",
  ]);
  resolve(report("made"));
  await opening;
  expect([shown(), reportPanelView(state).waiting]).toEqual(["made", null]);
  expect(calls).toEqual(["read", "make", "seen made"]);
});

it("stays new when the panel was closed before it came", async () => {
  const { promise, resolve } = Promise.withResolvers<CatchUp>();
  const { calls, open, close, state } = panel(null, () => promise);
  const opening = open();
  close();
  resolve(report("made"));
  await opening;
  expect([hasNews(state), calls]).toEqual([true, ["read", "make"]]);
});

it("asks for a new one only once the engine knows the last one was seen", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { part, calls, engine, open } = panel(report("unread"));
  engine.seen = () => promise;
  await open();
  const making = part.make();
  await Promise.resolve();
  expect(calls).toEqual(["read", "seen unread"]);
  resolve();
  await making;
  expect(calls).toEqual(["read", "seen unread", "make", "seen made"]);
});

it("says why a new one couldn't be made, and keeps the last one", async () => {
  const { open, shown, state } = panel(report("old", { seen: true }), async () => {
    throw new Error('Engine answered 500: {"error":"the store is locked"}');
  });
  await open();
  expect(shown()).toBe("old");
  expect(reportPanelView(state)).toMatchObject({
    ...{ error: "Couldn't make a new report: the store is locked", waiting: null },
  });
});

it("says in plain words that a new one can't be made because the engine is gone", async () => {
  const { open, state } = panel(null, async () => {
    throw new Error("Error invoking remote method 'catch-up:make': TypeError: fetch failed");
  });
  await open();
  expect(reportPanelView(state).error).toBe(
    "Couldn't make a new report: the engine isn't answering. Quit and reopen iStack.",
  );
});

it("one the engine couldn't be told was seen stays new, and is told again", async () => {
  const { calls, engine, open, close, state } = panel(report("unread"));
  engine.seen = async () => {
    throw new Error("fetch failed");
  };
  await open();
  await new Promise((done) => setImmediate(done));
  close();
  expect(hasNews(state)).toBe(true);
  await open();
  expect(calls).toEqual(["read", "seen unread", "seen unread"]);
});
