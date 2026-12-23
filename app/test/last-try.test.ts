// A ticket whose last run failed or was stopped, and one with a run going: what the window says of
// them and offers, and that every look shows it.
import { describe, expect, it } from "vitest";
import {
  type Board,
  type BoardTicket,
  type LastTry,
  LOOKS,
  type TicketState,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView } from "../../test-support/markup.ts";
import { logPaths } from "../src/run-log.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const FAILED: LastTry = {
  ...{
    outcome: "failed",
    failures: 1,
    why: "It ended with an error.",
    usd: 0.8,
    log: "/runs/9.log",
  },
};

const ticket = (state: TicketState, more: object) =>
  ({
    ...{ repo: "octo/demo", number: 9, title: "Nine", state, github: "open", pr: null, run: null },
    ...{ category: state === "running" ? "working" : "needs_yes", model: "Opus 5.5", start: null },
    ...{ route: { agent: "a", model: "m", effort: "low" }, reason: "docs", waiting: null },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null }, ...more },
  }) as unknown as BoardTicket;

function shown(state: TicketState, more: object, busy = false) {
  const one = ticket(state, more);
  const reviews = { state: "on" as const, why: null };
  const board: Board = { repo: "octo/demo", tickets: [one], shipped: 0, choices: [], reviews };
  const all: State = { ...firstState(), status: null, board };
  if (busy) all.busy.add("octo/demo#9");
  const { ticket: page, groups } = buildView(all, { bar: {}, alfred: {} } as never, NOW);
  return { page, card: groups.flatMap(({ cards }) => cards)[0] };
}

describe("a ticket whose last run ended without a pull request", () => {
  it("is marked, says why and what it cost, and offers another try by the same action", () => {
    const { page, card } = shown("awaiting_approval", { last_try: FAILED });
    expect(card).toMatchObject({ tag: "Failed once", tone: "problem" });
    expect(page?.because).toBe("Failed once. It ended with an error. It cost $0.80.");
    expect(page?.hasLog).toBe(true);
    expect(page?.actions).toEqual([
      { action: "approve", label: "Try again", key: "A", main: true },
      { action: "sendBack", label: "Send back", key: "S", main: false },
    ]);
  });

  it.each([
    [{ failures: 2 }, "Failed twice"],
    [{ failures: 4 }, "Failed 4 times"],
    [{ outcome: "orphaned", failures: 0 }, "Didn't finish"],
    [{ outcome: "stopped", failures: 0, why: "You stopped it." }, "You stopped it"],
  ] as const)("is marked by how it ended: %o", (more, tag) => {
    const { card, page } = shown("awaiting_approval", { last_try: { ...FAILED, ...more } });
    expect(card?.tag).toBe(tag);
    expect(page?.because?.split(tag)).toHaveLength(2); // said once
  });

  it("says a stop as a note, for it was the user's own doing, and a failure as a problem", () => {
    const waits = (more: object) =>
      shown("awaiting_approval", { last_try: { ...FAILED, ...more } }).page;
    const stopped = waits({ outcome: "stopped", failures: 0, why: "You stopped it." });
    expect(stopped).toMatchObject({ calm: true, because: "You stopped it. It cost $0.80." });
    for (const outcome of ["failed", "killed", "orphaned", "unstarted"])
      expect(waits({ outcome })?.calm).toBe(false);
  });

  it("says so too once it has failed too often", () => {
    const reason = "It failed twice, so it came back to you.";
    const { page } = shown("needs_user", { reason, last_try: { ...FAILED, failures: 2 } });
    expect(page?.because).toBe(`${reason} It ended with an error. It cost $0.80.`);
    expect(page?.hasLog).toBe(true);
    expect(shown("needs_user", { reason: "too big" }).page?.hasLog).toBe(false);
  });

  it("says that the user stopped it, and offers another try, when no agent can take it", () => {
    const last_try = { ...FAILED, outcome: "stopped", failures: 0, why: "You stopped it." };
    const { page } = shown("needs_user", { reason: "No agent can take it now.", last_try });
    expect(page?.because).toBe("No agent can take it now. You stopped it. It cost $0.80.");
    expect(page?.hasLog).toBe(true);
    expect(page?.actions).toMatchObject([{ action: "tryAgain", label: "Try again" }]);
  });

  it("keeps its log readable, also after the app was opened anew", () => {
    const paths = logPaths({ tickets: [ticket("awaiting_approval", { last_try: FAILED })] });
    expect([...paths]).toEqual([["octo/demo#9", "/runs/9.log"]]);
  });
});

describe("a run that is going", () => {
  const run = (started_at: string, log_tail: string[] = []) => ({
    run: { attempt: { started_at, usd: 0.8, model: "m" }, log_tail },
  });

  it("says how long and how much so far, and can be stopped", () => {
    const { page } = shown("running", run("2026-12-22T11:55:30Z"));
    expect(page?.spent).toBe("4 min, $0.80 so far");
    expect(page?.actions).toEqual([{ action: "stop", label: "Stop", key: null, main: false }]);
    expect(page?.note).toBeNull();
    const young = shown("running", run("2026-12-22T11:59:30Z"));
    expect(young.page?.spent).toBe("Under a minute, $0.80 so far");
  });

  it.each([
    [
      "couldn't open its PR: Command failed: gh pr create --body-file /Users/someone/x.pr-body.md",
      "error connecting to api.github.com", // the rest of what gh said
    ],
    ["couldn't push to PR #107: Command failed: git push /Users/someone/mirrors/x"],
    ["couldn't check its PR #107 for secrets: Command failed: gh pr diff 107"],
    ["its PR #107 holds what looks like a secret: a GitHub token"],
    ["pushed its fixes to PR #107", "couldn't update PR #107's body: Command failed: gh pr edit"],
    ["PR #107 was closed while it ran, so nothing was pushed"],
    ["opened its PR: Explain it", "couldn't remove its clone: EPERM /Users/someone/clones/x"],
    ["stopping: past its dollar budget, $15.10 > $10 × 1.5"],
    ["no ledger row: ENOENT /Users/someone/x", "ended: failed (it broke)"],
    ["ledger: $0.80, claude-opus-5-5"],
    ["ended elsewhere"],
  ])("is finishing up once the engine closes it, in none of its log's words: %s", (...lines) => {
    const { page, card } = shown("running", run("", ["Reading the code.", ...lines]));
    expect([page?.latest, card?.line]).toEqual(["Finishing up", "Finishing up"]);
  });

  it.each([
    "couldn't find the page, so I look further",
    "stopping: the dev server",
    "ended the loop early",
  ])("still shows what the worker says: %s", (line) => {
    expect(shown("running", run("", [line])).page?.latest).toBe(line);
  });

  it("says that it is stopping, with its button off", () => {
    const { page } = shown("running", run("2026-12-22T11:55:30Z"), true);
    expect(page).toMatchObject({ actions: [{ label: "Stopping…" }], note: null, busy: true });
  });
});

describe.each(LOOKS)("%s", (look) => {
  const drawn = (name: string, more: object) => {
    const view = lookViews(look)[name];
    if (!view?.ticket) throw new Error(`no ticket in "${name}"`);
    return drawView({ ...view, ticket: { ...view.ticket, ...more } });
  };

  it("opens the log of a ticket whose run failed, beside why", () => {
    const { by, press } = drawn("waiting", { because: "Failed once.", hasLog: true });
    expect(by(IDS.openLog)).toHaveLength(1);
    expect(press(by(IDS.openLog)[0])).toEqual([{ do: "openLog" }]);
    expect(drawn("waiting", { because: "Too big." }).by(IDS.openLog)).toEqual([]);
  });

  it("says calmly why, without the mark of a problem, when it is the user's own doing", () => {
    const box = (calm: boolean) => {
      const { all, by } = drawn("waiting", { because: "You sent this back.", calm });
      return all.find(({ children }) => children.includes(by(IDS.because)[0] ?? ""));
    };
    expect(box(false)?.props.class).not.toContain("calm");
    expect(box(true)?.props.class).toContain("calm");
    expect(box(true)?.children).toHaveLength(1); // the words alone
  });

  it("shows time and money so far, and Stop", () => {
    const stop = { action: "stop", label: "Stop", main: false, key: null };
    const { by, press } = drawn("working", { spent: "4 min, $0.80 so far", actions: [stop] });
    expect(by(IDS.spent)[0]?.children).toEqual(["4 min, $0.80 so far"]);
    expect(press(by(IDS.action)[0])).toEqual([{ do: "ticket", action: "stop" }]);
  });
});
