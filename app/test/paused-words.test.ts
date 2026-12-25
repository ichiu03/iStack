// A ticket whose run the daily limit stopped: the window says what is paused, that nothing is lost and when it
// goes on, and gives it no mark of a failed run.
import { expect, it } from "vitest";
import type { BoardTicket } from "../../engine/src/api.ts";
import { pausedWait } from "../../engine/src/conductor/pause.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { firstState } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");

/** Ticket 9 after a run that ended so, waiting for `start`. */
function shown(outcome: string, start: object, more: Partial<BoardTicket> = {}) {
  const ticket = {
    ...{ repo: "octo/demo", number: 9, title: "Nine", state: "approved", github: "open", pr: null },
    ...{ run: null, category: "working", model: "Opus 5.6", reason: "docs", waiting: null },
    ...{ route: { agent: "a", model: "m", effort: "medium" }, start: { at: "", ...start } },
    ...{
      again: {
        try: 1,
        most: 2,
        same: true,
        why: "It was paused at the daily limit.",
        log: "/9.log",
      },
    },
    ...{ last_try: { outcome, failures: 0, saved: true, why: "", usd: 1, log: "/9.log" } },
    ...{ brief: { goal: "G", reasoning: "R", done: [], text: null } },
    ...more,
  } as unknown as BoardTicket;
  const state = { ...firstState(), status: null, board: boardOf([ticket]) };
  const { ticket: page, groups } = buildView(state, { bar: {}, alfred: {} } as never, NOW);
  return { page, card: groups.flatMap(({ cards }) => cards)[0] };
}

it("says that it is paused, that its work is safe, and when it goes on", () => {
  const saved = { saved: "abc", lost: null, further: true };
  const { why } = pausedWait(saved, { spent: 201.5, cap: 200 });
  const { page, card } = shown("paused", { state: "paused", why });
  expect(card?.tag).toBe("Paused: daily limit");
  expect(page?.because).toMatch(
    /It is paused: \$201\.50 of the daily limit of \$200 is spent; its work is/,
  );
  expect(`${card?.tag} ${page?.because}`).not.toMatch(/fail|didn't finish/i);
});

it("has the user answer what its agent asked all the same", () => {
  const { why } = pausedWait(undefined, { spent: 200, cap: 200 });
  const asked = { attempt: 1, place: 0, question: "Who sees it?", options: ["All", "Members"] };
  const questions = [{ ...asked, why: "All of it", waits: ["It shows."] }];
  const start = { state: "paused", why };
  const { page, card } = shown("paused", start, { category: "needs_yes", questions });
  expect(card?.tag).toBe("Paused: daily limit");
  expect(page?.because).toContain("It is paused: $200.00 of the daily limit of $200 is spent");
  expect(page?.questions?.questions).toMatchObject([
    { question: "Who sees it?", options: [{ label: "All" }, { label: "Members" }] },
  ]);
});

it("says on every page that nothing starts while a file its limits come from is wrong", () => {
  const limits_wrong = "iStack can't read its limits: .istack/agents.yaml: no number";
  const board = boardOf([], { limits_wrong });
  const notice = (state: object) =>
    buildView({ ...firstState(), ...state } as never, { bar: {}, alfred: {} } as never, NOW).notice;
  expect(notice({ board })).toEqual({
    ...{ tone: "error", action: null },
    text: `Nothing new starts until this is put right: ${limits_wrong}`,
  });
  expect(notice({ board: boardOf([]) })).toBeNull();
});
