// Seeing finished work for oneself: what the ticket page gives to click, type or read, the button
// that opens the pull request's version, and how each done item was checked, in every look.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BoardTicket,
  type EvidencePage,
  LOOKS,
  type ToSee,
  type TryState,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { pageLists } from "../../test-support/page-lists.ts";
import * as engine from "../src/engine-client.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import type { VNode } from "../src/window/h.ts";
import { IDS, type SeeView, type TicketView } from "../src/window/view.ts";

const NONE = { steps: [], own: false, runs: [], checks: [], missing: null, risk: null };
const APP: ToSee = {
  ...{ ...NONE, kind: "app", own: true, risk: "It runs code an agent wrote." },
  steps: [{ do: "Click Results", see: "A new button." }],
};
const CRITERION = {
  ...{ id: "C1", text: "It opens", check: "unit test", status: "proven", why: "" },
  claim: "**C1** | It opens: `a.test.ts` failed before, passes now.",
  proof: [
    {
      ...{ kind: "test", name: "engine/test/a.test.ts", ok: true, link: null },
      note: "at the head; `Run pnpm test` passed (the step, not this test alone)",
    },
  ],
  review: "met: it does",
};

const PICTURE = "data:image/png;base64,iVBORw0KGgo=";

/** What the pictures in it are drawn with. */
const images = (node: VNode): object[] =>
  node.children.flatMap((child) =>
    typeof child === "string" ? [] : child.tag === "img" ? [child.props] : images(child),
  );

/** The ticket on show with PR #70, once `see` was read. */
function shown(
  see: ToSee | null,
  more: Partial<BoardTicket> = {},
  trying?: TryState,
  criterion: object = {},
): TicketView {
  const ticket = {
    ...{ repo: "octo/demo", number: 7, title: "Remember the list", state: "in_review", pr: 70 },
    ...{ category: "ready", github: "open", model: null, start: null, waiting: null, route: null },
    ...{ reason: null, run: { review: null, ci: { passed: true, head: "a" }, attempt: {} } },
    brief: { goal: "G", reasoning: "R", done: [{ id: "C1", text: "It opens", check: null }] },
    ...more,
  } as unknown as BoardTicket;
  const state = firstState();
  state.status = null;
  state.board = {
    ...{ tickets: [ticket], ...pageLists([ticket]), repo: ticket.repo, choices: [], shipped: 0 },
    reviews: { state: "on", why: null },
    ...(trying && { trying }),
  };
  const page = {
    pr: { title: "", changed: null },
    done: true,
    reasons: [],
    criteria: [{ ...CRITERION, ...criterion }],
  };
  const read = { ...page, ...(see && { see }) } as unknown as EvidencePage;
  const key = proofKey(ticket);
  if (key) state.proofs.set(key, { state: "read", page: read, error: null, at: 0 });
  const view = buildView(state, { bar: {}, alfred: {} } as never, 0).ticket;
  if (!view) throw new Error("no ticket on show");
  return view;
}
const SHIPPED = { category: "shipped", state: "merged", run: null } as const;
const actions = (view: TicketView) => view.actions.map((one) => one.action);

describe("a finished ticket whose pull request changes the app", () => {
  it.each([
    ["ready", {}],
    ["shipped", SHIPPED],
  ])("has a Try it button and says what to click and what it means, when %s", (_, more) => {
    const view = shown(APP, more);
    expect(actions(view)).toEqual(["openPr", "tryIt"]);
    expect(view.actions[1]?.label).toBe("Try it");
    expect(view.see).toMatchObject({ steps: APP.steps, risk: APP.risk, trying: null });
    expect(view.see?.lead).toContain("sample data, never your own");
  });

  it.each([
    ["preparing", ["openPr", "closeTry"], "takes a few minutes", "live"],
    ["open", ["openPr", "closeTry"], "Words.", "live"],
    ["stopping", ["openPr"], "Words.", "live"],
    ["closed", ["openPr", "tryIt"], "Words.", "normal"],
    ["left", ["openPr", "tryIt"], "Words.", "problem"],
    ["failed", ["openPr", "tryIt"], "It didn't open: Words.", "problem"],
  ] as const)("says how far trying it is while %s", (phase, offered, text, tone) => {
    const view = shown(APP, {}, { pr: 70, phase, says: "Words." });
    expect(actions(view)).toEqual(offered);
    expect(view.see?.trying?.text).toContain(text);
    expect(view.see?.trying?.tone).toBe(tone);
  });

  it("doesn't say of one that stopped by itself that it didn't open", () => {
    const view = shown(APP, {}, { pr: 70, phase: "died", says: "Words." });
    expect(actions(view)).toEqual(["openPr", "tryIt"]);
    expect(view.see?.trying).toEqual({ text: "Words.", tone: "problem" });
  });

  it("says nothing of another pull request that is being tried", () => {
    const view = shown(APP, {}, { pr: 71, phase: "open", says: "Words." });
    expect(actions(view)).toEqual(["openPr", "tryIt"]);
    expect(view.see?.trying).toBeNull();
  });
});

describe("any other finished ticket", () => {
  it("shows the command and what it should print, and has no button to try it", () => {
    const runs = [{ command: "pnpm ledger report", output: "3 shipped" }];
    const view = shown({ ...NONE, kind: "command", runs });
    expect(view.see).toMatchObject({ runs, risk: null });
    expect(view.see?.lead).toMatch(/^Its pull request says to type this.*didn't run it/);
    expect(actions(view)).toEqual(["openPr"]);
  });

  it("shows the check from before and after, or that there is none", () => {
    const run = (output: string) => ({ command: null, output });
    const check = { before: run("red"), after: run("green"), confirmed: false };
    const { see } = shown({ ...NONE, kind: "check", checks: [check] });
    expect(see?.checks).toEqual([{ ...check, confirmed: null }]);
    const none = shown({ ...NONE, kind: "check", missing: "It doesn't show one." });
    expect(none.see).toMatchObject({ lead: null, missing: "It doesn't show one." });
  });

  it("has nothing to show before that was read, nor while it isn't finished", () => {
    expect(shown(null).see).toBeNull();
    expect(shown(APP, { category: "working" }).see).toBeNull();
  });
});

describe("each part of the definition of done", () => {
  it("names the command, not the step that stands for the machines that share it", () => {
    const note = "at the head; `Every part of pnpm test` passed (the step, not this test alone)";
    const proof = CRITERION.proof.map((one) => ({ ...one, note }));
    const [row] = shown(APP, {}, undefined, { proof }).done;
    expect(row?.results?.[0]?.text).toContain("GitHub ran “pnpm test”, all tests of its kind,");
  });

  it.each([
    ["ready", {}],
    ["shipped", SHIPPED],
  ])("shows how it was checked and what came out, when %s", (_, more) => {
    const [row] = shown(APP, more).done;
    expect(row?.proof).toEqual({ state: "proved", text: "Proved by engine/test/a.test.ts" });
    expect(row?.results?.map((line) => line.text)).toEqual([
      "engine/test/a.test.ts: GitHub ran “pnpm test”, all tests of its kind, on this version, and it passed.",
      "Its pull request says: It opens: a.test.ts failed before, passes now.",
      "The reviewer says: met: it does",
    ]);
  });

  it("says whose words the steps and the check are, and which test GitHub ran too", () => {
    expect(shown(APP).see?.stepsBy).toMatch(/^Its pull request says.*didn't check/);
    expect(shown({ ...APP, own: false }).see?.stepsBy).toBeNull(); // iStack's own steps
    const claimed = { before: null, after: { command: "pnpm test a", output: "9 passed" } };
    const checks = [
      { ...claimed, confirmed: false },
      { ...claimed, confirmed: true },
    ];
    const { see } = shown({ ...NONE, kind: "check", checks });
    expect(see?.lead).toMatch(/Its pull request says it ran this check\. iStack didn't run it/);
    expect(see?.checks[0]?.confirmed).toBeNull();
    expect(see?.checks[1]?.confirmed).toMatch(/^GitHub ran .* on this version too/);
  });

  it("gives the picture that proves a part with its line", () => {
    const shot = { kind: "screenshot", name: "a.png", ok: true, link: null, picture: PICTURE };
    const proof = [{ ...shot, note: "in CI's e2e-results on run 1" }];
    const [row] = shown(APP, {}, undefined, { proof }).done;
    const text = "a.png: GitHub took this picture while testing this version.";
    expect(row?.results?.[0]).toEqual({ text, picture: PICTURE });
  });

  it("claims nothing for work that isn't finished", () => {
    const [row] = shown(APP, { category: "working" }).done;
    expect(row).toMatchObject({ proof: null });
    expect(row?.results).toBeUndefined();
  });
});

describe.each(LOOKS)("%s", (look) => {
  const see: SeeView = {
    ...{ lead: "Here is how.", steps: APP.steps, missing: "It says no more.", risk: APP.risk },
    runs: [{ command: "pnpm x <b>", output: "one\ntwo" }],
    stepsBy: "It says so.",
    checks: [
      { before: { command: null, output: "red" }, after: null, confirmed: "GitHub ran it too." },
    ],
    trying: { text: "It didn't open: why", tone: "problem" },
  };
  const draw = (more: Partial<TicketView>) => {
    const { ready } = lookViews(look);
    if (!ready?.ticket) throw new Error("no ready ticket");
    return drawView({ ...ready, ticket: { ...ready.ticket, ...more } });
  };

  it("draws all of it as text, and nothing when there is none", () => {
    const drawn = draw({ see });
    const [box] = drawn.by(IDS.see);
    const said = box ? words(box) : "";
    for (const part of ["Here is how.", "It says so.", "GitHub ran it too.", "Click Results"]) {
      expect(said).toContain(part);
    }
    for (const part of ["You should see: A new button.", "It says this prints", "pnpm x <b>"]) {
      expect(said).toContain(part);
    }
    for (const part of ["one\ntwo", "Before:red", "It says no more.", APP.risk]) {
      expect(said).toContain(part);
    }
    expect(drawn.by(IDS.trying)[0]?.props.role).toBe("alert");
    expect(draw({ see: null }).by(IDS.see)).toEqual([]);
  });

  it("puts how a part was checked with that part, and its button asks for the app", () => {
    const results = [{ text: "It passed." }, { text: "a.png: a picture", picture: PICTURE }];
    const row = { id: "C1", text: "It opens", check: null, proof: null, results };
    const action = { action: "tryIt" as const, label: "Try it", main: false, key: null };
    const drawn = draw({ done: [row], actions: [action] });
    const [item] = drawn.by(IDS.done);
    expect(item && words(item)).toContain("It passed.");
    expect(drawn.by(IDS.doneResults)).toHaveLength(1);
    // The picture is in the line it proves, and only there.
    const lines = drawn.by(IDS.doneResults)[0]?.children ?? [];
    const pictures = lines.map((line) => typeof line !== "string" && images(line));
    expect(pictures).toEqual([
      [],
      [{ class: "see-picture", src: PICTURE, alt: "a.png: a picture" }],
    ]);
    expect(drawn.press(drawn.by(IDS.action)[0])).toEqual([{ do: "ticket", action: "tryIt" }]);
  });
});

describe("the app's requests to the engine", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts and stops it by a POST with a JSON body", async () => {
    const calls: unknown[][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push([url, init.method, init.body]);
      return Response.json({ pr: 70 });
    });
    await engine.startTry("http://e", 70, "c0ffee");
    await engine.stopTry("http://e");
    expect(calls).toEqual([
      ["http://e/try/start", "POST", '{"pr":70,"head":"c0ffee"}'],
      ["http://e/try/stop", "POST", "{}"],
    ]);
  });
});
