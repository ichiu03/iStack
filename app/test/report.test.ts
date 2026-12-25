// "What you missed" in the window: what the panel says of a report, and when one is read, asked for
// and marked as seen, with an engine the test plays.
import { expect, it, vi } from "vitest";
import type { BoardTicket, CatchUp, TicketState } from "../../engine/src/api.ts";
import { pageLists } from "../../test-support/page-lists.ts";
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
    ...{ for: what, what: `What ${number}.`, goal: null, todo: `Do ${number}.`, risk: "low" },
    ...{
      recommended: { pick: "Do it.", why: `Because ${number}.` },
      said: null,
      reviewer_said: null,
    },
    ...{ why: `Why ${number}`, notes: [], not_merged: null },
    ...more,
  });

const plan = (dollars: number) => ({ plan: dollars, money: 0, unknown: 0 });

const report = (id: string, more: object = {}): CatchUp =>
  ({
    ...{ id, reason: "requested", since: AT, made_at: AT, seen: false, empty: false },
    ...{ summary: "1 merged by iStack.", stale: null, merged: [], shipped: [], ready: [] },
    ...{
      stuck: [],
      sent_back: [],
      waiting: [],
      working: [],
      auto_merge: { auto_merge: "on", held: null },
    },
    spent: { usd: 1.5, by: plan(1.5), today_usd: 3, daily_limit_usd: null },
    ...more,
  }) as CatchUp;

/** The window with that report, ticket 1 being where `now` says. */
function stateOf(
  last: CatchUp | null,
  reviews = "on",
  now: TicketState = "awaiting_approval",
): State {
  const tickets = [{ repo: "octo/demo", number: 1, state: now } as BoardTicket];
  const reviewing = { state: reviews, why: null };
  const board = { repo: "octo/demo", tickets, ...pageLists(tickets), reviews: reviewing };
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
const NEXT = "It passed everything: iStack merges it next.";
const READY = { risk: "low", why: "Its checks passed.", next: NEXT };
const FULL = report("full", {
  ...{ waiting: [waits(1, "yes")], shipped: [about(3)], ready: [about(4, READY)] },
  merged: [
    about(2, {
      ...{ risk: "low", done, notes: ["a flag"] },
      review: { verdict: "ship", summary: "Fine.", findings: [{ severity: "minor", title: "x" }] },
    }),
  ],
  stuck: [about(5, { why: "Opus 5.5: it crashed", said: "No file.", doing: "A run is going." })],
  sent_back: [
    about(7, { why: "The review asked for 1 fix.", reviewer_said: "Say yes.", doing: "In line." }),
  ],
  working: [about(6, { model: "Opus 5.5", doing: "A run is going." })],
});

it("is read from what waits down to the money, without empty groups", () => {
  const { groups, summary, spent } = shownOf(FULL);
  expect(groups.map(({ label, entries }) => [label, entries.map((one) => one.number)])).toEqual([
    ["Waits for you", ["#1"]],
    ["Merged by itself", ["#2"]],
    ["Merged by you", ["#3"]],
    ["Ready to try", ["#4"]],
    ["Got stuck", ["#5"]],
    ["Sent back for fixes", ["#7"]],
    ["Being worked on", ["#6"]],
  ]);
  expect(groups.slice(3, 6).map(({ entries: [one] }) => [one?.why, one?.said, one?.notes])).toEqual(
    [
      ["Its checks passed.", null, [NEXT]],
      ["Opus 5.5: it crashed", "The agent's own words: “No file.”", ["Now: A run is going."]],
      ["The review asked for 1 fix.", "The reviewer's own words: “Say yes.”", ["Now: In line."]],
    ],
  );
  expect([summary, spent]).toEqual([
    "1 merged by iStack.",
    "Spent: $1.50 in this time (plan usage, not real money). Today so far: $3.00.",
  ]);
  const limited = report("limit", {
    spent: { usd: 0, by: plan(0), today_usd: 3, daily_limit_usd: 200 },
  });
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

it("says of what waits or is ready that the user never okayed its plan", () => {
  const unasked = "Built on autopilot: you didn't okay its plan.";
  const waiting = [waits(1, "check", { unasked, not_merged: "Not merged: high risk." })];
  const ready = [{ ...FULL.ready[0], unasked }] as CatchUp["ready"];
  const notes = (now?: TicketState) =>
    shownOf(report("a", { waiting, ready }), "on", now).groups.map(
      (group) => group.entries[0]?.notes,
    );
  expect(notes("in_review")).toEqual([
    ["Not merged: high risk.", unasked],
    [NEXT, unasked],
  ]);
  expect(notes("merged")[0]).toEqual([]); // merged since
});

it("says of a merge what the user never okayed", () => {
  const unasked = "Merged on autopilot: you didn't okay this merge.";
  const [one] = FULL.merged;
  const why_merged = "iStack merged it by itself.";
  const merged = [{ ...one, why_merged, unasked }, one] as CatchUp["merged"];
  const { groups } = shownOf(report("a", { merged }));
  // Why it was merged stands above that.
  expect(groups[0]?.entries.map(({ why, notes }) => [why, notes])).toEqual([
    [why_merged, [unasked]],
    [null, []],
  ]);
});

it("says what to do about each ticket that waits, and why it wasn't merged", () => {
  const kinds = ["yes", "stopped", "check", "label", "resume"];
  const more = { notes: ["a flag"], not_merged: "Not merged: high risk." };
  const all = report("waits", { waiting: kinds.map((one, i) => waits(i + 1, one, more)) });
  const entries = shownOf(all, "paused").groups[0]?.entries ?? [];
  const said = (one: (n: number) => string) => kinds.map((_, i) => one(i + 1));
  expect(entries.map((one) => one.what)).toEqual(said((n) => `What ${n}.`));
  expect(entries.map((one) => one.todo)).toEqual(said((n) => `You can: Do ${n}.`));
  expect(entries.map((one) => one.why)).toEqual(said((n) => `Why ${n}`));
  expect(entries.map((one) => one.advice)).toEqual(
    kinds.map((_, i) => ({ pick: "Recommended: Do it.", why: `Because ${i + 1}.` })),
  );
  expect(entries.map((one) => one.risk)).toEqual(said(() => "Risk: low"));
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

it("asks about work that is only on this Mac until that is settled, wherever its ticket is", () => {
  const asks = report("asks", { waiting: [waits(1, "copy")] });
  const why = (copies: object[] | undefined, now: TicketState) => {
    const state = stateOf(asks, "on", now);
    const [ticket] = state.board?.tickets ?? [];
    Object.assign(ticket ?? {}, { copies });
    return reportPanelView(state).report?.groups[0]?.entries[0];
  };
  for (const now of ["merged", "new"] as const)
    expect(why([{ going: false }], now)).toMatchObject({ todo: "You can: Do 1.", why: "Why 1" });
  for (const copies of [undefined, [{ going: true }]])
    expect(why(copies, "merged")).toMatchObject({
      ...{ todo: null, why: "It has been settled since this report." },
    });
});

it("says that one held up goes on once nothing holds it up", () => {
  const shown = (kind: string, now: boolean) => {
    const state = stateOf(report("held", { waiting: [waits(1, kind)] }), "on", "in_review");
    Object.assign(state.board ?? {}, { waiting: now ? [{ number: 1, for: kind }] : [] });
    return reportPanelView(state).report?.groups[0]?.entries[0]?.why;
  };
  for (const kind of ["clash", "unproven"]) {
    expect(() => shown(kind, true)).not.toThrow(); // a kind the window doesn't know would
    expect(shown(kind, true)).toBe("Why 1");
    expect(shown(kind, false)).toBe("It goes on since this report.");
  }
});

it("has a button to the pull request that is to be closed first", () => {
  const first = { pr: 105, link: `${SITE}/pull/105` };
  const all = report("first", { waiting: [waits(1, "clash", { pr: 101, first })] });
  const { buttons } = shownOf(all, "on", "in_review").groups[0]?.entries[0] ?? {};
  expect(buttons?.at(-1)).toEqual({
    ...{ id: "first", label: "Open pull request #105" },
    intent: { do: "openLink", link: first.link },
  });
});

it("doesn't ask the user to merge what iStack is merging, and says once it has", () => {
  const all = report("merging", { ready: [about(1, READY)] });
  const shown = (now: TicketState) => {
    const [group] = shownOf(all, "on", now).groups;
    const [one] = group?.entries ?? [];
    return [group?.id, one?.todo, one?.advice, one?.why, one?.notes];
  };
  expect(shown("in_review")).toEqual(["ready", null, null, "Its checks passed.", [NEXT]]);
  expect(shown("merged")).toEqual(["ready", null, null, "Merged since this report.", []]);
});

it("says when there is no recommendation or no risk label, and nothing twice", () => {
  const shown = (more: object) =>
    shownOf(report("one", { waiting: [waits(1, "yes", more)] })).groups[0]?.entries[0];
  const none = shown({ recommended: { pick: null, why: "It is high risk." }, risk: null });
  expect(none).toMatchObject({
    advice: { pick: "No recommendation:", why: "It is high risk." },
    risk: "Risk: not known, as its ticket has no risk label",
  });
  const full = { goal: "Dates show.", why: "Because 1.", said: "No file." };
  expect(shown(full)).toMatchObject({
    ...{ what: "What 1. Dates show.", why: null },
    said: "The agent's own words: “No file.”",
  });
});

it("says whether what was spent is plan usage or real money, or that it can't tell", () => {
  const spent = (usd: number, by: object) =>
    shownOf(report("spent", { spent: { usd, by, today_usd: 0, daily_limit_usd: null } })).spent;
  const none = plan(0);
  expect(spent(0, none)).toMatch(/^Spent: \$0\.00 in this time\. /);
  expect(spent(2, plan(2))).toContain("$2.00 in this time (plan usage, not real money).");
  expect(spent(2, { ...none, money: 2 })).toContain("$2.00 in this time (real money).");
  expect(spent(2, { ...none, unknown: 2 })).toContain("(iStack can't tell if this is plan usage");
  expect(spent(6, { plan: 3, money: 2, unknown: 1 })).toContain(
    "($3.00 plan usage, not real money; $2.00 real money; $1.00 iStack can't tell",
  );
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
function panel(
  last: CatchUp | null,
  made: () => Promise<CatchUp> = async () => report("made"),
  behind: { behind?: true } = {},
) {
  const state = stateOf(null);
  state.report.read = false;
  const calls: string[] = [];
  const engine = { seen: async () => {} };
  const part = reportPart({
    ...{ state, changed: () => {} },
    bridge: {
      catchUp: async () => {
        calls.push("read");
        return { report: last, ...behind };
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
  /** The report it began with was marked as seen, once; it is read each time it is opened unread. */
  const marked = async () => {
    await vi.waitFor(() => expect(state.report.last?.seen).toBe(true));
    expect(calls.filter((one) => one !== "read")).toEqual(["seen unread"]);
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
  expect(calls).toEqual(["read", "seen unread", "read", "seen unread"]);
});

it("one from before a night the window slept through is made anew, not shown as if it were all", async () => {
  const { part, calls, open, shown } = panel(report("unread"), undefined, { behind: true });
  await part.read();
  await open();
  expect(shown()).toBe("made");
  expect(calls).toEqual(["read", "read", "make", "seen made"]);
});

it("one from before the night is still shown when a new one can't be made", async () => {
  const fail = async () => {
    throw new Error("fetch failed");
  };
  const { open, shown, state } = panel(report("unread"), fail, { behind: true });
  await open();
  expect(shown()).toBe("unread");
  expect(reportPanelView(state).error).toMatch(/^Couldn't make a new report/);
});

it("has what is wrong with main stay until it is over, wherever the ticket it is about has got to", () => {
  const all = report("main", { waiting: [waits(1, "main", { pr: 201 })] });
  const seen = (now: TicketState, main?: object) => {
    const state = stateOf(all, "on", now);
    Object.assign(state.board ?? {}, { main });
    const [entry] = reportPanelView(state).report?.groups[0]?.entries ?? [];
    return [entry?.what, entry?.todo, entry?.why];
  };
  const broken = { broken: true, says: "Pull request #101 broke main." };
  const still = ["What 1.", "You can: Do 1.", "Why 1"];
  expect(seen("merged", broken)).toEqual(still);
  expect(seen("approved", broken)).toEqual(still);
  expect(seen("merged")).toEqual([null, null, "That is over: nothing is wrong with main now."]);
});
