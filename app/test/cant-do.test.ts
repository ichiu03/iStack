// What the window says and offers when an agent says its ticket can't be done, or that it couldn't
// prove a part of it, and for a run that something else cut short.
import { describe, expect, it } from "vitest";
import {
  type BoardTicket,
  type EvidencePage,
  type LastTry,
  LOOKS,
  type TicketState,
} from "../../engine/src/api.ts";
import { matchRows, parseCriteria, proofRows } from "../../engine/src/review/markdown.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView } from "../../test-support/markup.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { firstState, proofKey, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const WHY = "The page it names was removed. Which page should change?";
const SAYS = "Its agent says this ticket can't be done as it is written.";
const PROBLEM: LastTry = {
  ...{ outcome: "ticket_problem", failures: 0, why: WHY, usd: 0.4, log: "/runs/9.log" },
};
const done = ["C1", "C2"].map((id) => ({ id, text: id, check: null }));

const BASE = {
  ...{ repo: "octo/demo", number: 9, title: "Nine", category: "needs_yes", github: "open" },
  ...{ model: "Opus 5.5", reason: "docs", route: { agent: "a", model: "m", effort: "low" } },
  ...{ pr: null, run: null, start: null, waiting: null },
  brief: { goal: "G", reasoning: "R", done, text: null },
};
const ticket = (state: TicketState, more: object) =>
  ({ ...BASE, state, ...more }) as unknown as BoardTicket;

function shown(one: BoardTicket, page?: EvidencePage) {
  const all: State = { ...firstState(), status: null, board: boardOf([one]) };
  if (page) all.proofs.set(proofKey(one) as string, { state: "read", page, error: null, at: NOW });
  const view = buildView(all, { bar: {}, alfred: {} } as never, NOW);
  return { view, page: view.ticket, card: view.groups.flatMap(({ cards }) => cards)[0] };
}

const stuck = (more: Partial<LastTry> = {}) =>
  shown(ticket("needs_user", { reason: SAYS, last_try: { ...PROBLEM, ...more } }));

describe("a ticket its agent says can't be done", () => {
  it("shows the agent's reason, and offers to change the ticket in place of a plain retry", () => {
    const { page, card } = stuck();
    expect(page?.because).toBe(`${SAYS} ${WHY} It cost $0.40.`);
    expect(card).toMatchObject({ tag: "Ticket problem", tone: "problem" });
    expect(page?.actions.map(({ action }) => action)).toEqual(["change"]);
    expect(page?.hasLog).toBe(true);
    // Once the issue has changed, another try is the way on.
    const changed = stuck({ changed: true }).page?.actions;
    expect(changed?.map(({ action }) => action)).toEqual(["tryAgain"]);
  });

  it.each(LOOKS)("is drawn so in %s", (look) => {
    const { page } = stuck();
    const view = lookViews(look).waiting;
    if (!view?.ticket || !page) throw new Error("no ticket");
    const { because, actions, hasLog, calm } = page;
    const { by, press } = drawView({
      ...view,
      ticket: { ...view.ticket, because, actions, hasLog, calm },
    });
    expect(JSON.stringify(by(IDS.because))).toContain(WHY);
    expect(by(IDS.action)).toHaveLength(1);
    expect(press(by(IDS.action)[0])).toEqual([{ do: "ticket", action: "change" }]);
  });
});

describe("a run something cut short", () => {
  it("is marked as a failed run only when it is one", () => {
    const tag = (more: Partial<LastTry>) => {
      const last_try = { ...PROBLEM, why: "It stopped.", ...more };
      return shown(ticket("awaiting_approval", { last_try })).card?.tag;
    };
    expect(tag({ outcome: "outside" })).toBe("Didn't finish");
    expect(tag({ outcome: "killed", saved: true })).toBe("Didn't finish");
    expect(tag({ outcome: "killed", failures: 1 })).toBe("Failed once");
    expect(tag({ outcome: "killed", failures: 0 })).toBe("Didn't finish"); // a crash is no failed run
  });

  it.each([
    "it says the ticket has a problem",
    "it listed 2 other problems",
    "saved its work: git fetch /Users/someone/mirrors/x refs/istack/saved/9-1",
    "couldn't save all its work: /Users/someone/clones/x holds a secret",
  ])("is finishing up, in none of its log's words: %s", (line) => {
    const attempt = { started_at: "", usd: 0.8, model: "m" };
    const run = { attempt, log_tail: ["Reading the code.", line] };
    expect(shown(ticket("running", { category: "working", run })).page?.latest).toBe(
      "Finishing up",
    );
  });
});

describe("a part its agent says it couldn't prove", () => {
  const REASON = "it needs a Mac, and there is none here";

  /** The proof line of C2, for a PR whose body has this row for it. */
  function proofLine(row: string) {
    const criteria = parseCriteria("### Done criteria\n- [ ] One.\n- [ ] Two.\n");
    const rows = proofRows(`## Done criteria and proof\n${row}\n`);
    const claim = matchRows(criteria, rows).claims.get("C2") ?? null;
    const c2 = { id: "C2", status: "inconclusive", why: "the PR marks it so", claim, proof: [] };
    const page = { reasons: [], criteria: [c2] } as unknown as EvidencePage;
    const run = { attempt: { agent: "a", model: "m" }, ci: { head: "a".repeat(40), passed: true } };
    const one = ticket("in_review", { category: "ready", pr: 5, run });
    return shown(one, page).page?.done[1]?.proof;
  }

  it.each([
    [`- **C2**: inconclusive, ${REASON}`, `inconclusive, ${REASON}`],
    [`| # | Proof |\n|---|---|\n| C2 | inconclusive | ${REASON} |`, `inconclusive, ${REASON}`],
    [`- C1, C2 and C3: inconclusive: ${REASON}`, `inconclusive: ${REASON}`],
    [`- C1–C2 \u2014 inconclusive: ${REASON}`, `inconclusive: ${REASON}`],
  ])("shows the agent's reason: %s", (row, says) => {
    expect(proofLine(row)).toEqual({
      state: "unproven",
      text: `Not proven. Its agent says: ${says}`,
    });
  });
});

describe("a run that has gone quiet", () => {
  const AT_40 = "At 40 iStack saves its work and starts it again from there";
  const going = (minutes: number) => {
    const last_word = new Date(NOW - minutes * 60_000 - 5000).toISOString();
    const attempt = { started_at: "2026-12-22T11:00:00Z", usd: 0.8, model: "m" };
    const run = { attempt, log_tail: ["Reading the code."], last_word };
    return shown(ticket("running", { category: "working", run }));
  };

  it("says for how long, on its card and its page, and can still only be stopped by the user", () => {
    const { card, page } = going(22);
    expect(card).toMatchObject({ line: `No word from it for 22 minutes. ${AT_40}`, tone: "live" });
    expect(page?.latest).toBe(
      `No word from it for 22 minutes. ${AT_40}. The last: Reading the code.`,
    );
    expect(page?.actions).toMatchObject([{ action: "stop" }]);
    expect(going(20).card?.line).toBe(`No word from it for 20 minutes. ${AT_40}`);
    expect(going(19).card?.line).toBe("Reading the code.");
  });

  it.each(LOOKS)("says so in %s", (look) => {
    const { view, page } = going(22);
    const sample = lookViews(look).working;
    if (!sample?.ticket || !page) throw new Error("no ticket");
    const on = { ...sample.ticket, latest: page.latest };
    const { by } = drawView({ ...sample, groups: view.groups, ticket: on });
    expect(JSON.stringify(by(IDS.latest))).toContain("No word from it for 22 minutes");
    expect(JSON.stringify(by(IDS.card))).toContain("No word from it for 22 minutes");
  });
});
