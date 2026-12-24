// What the window says of the checks that judge every change: the ones a finished ticket's change
// loosens, with its agent's words quoted, and the ones switched off on GitHub, in every look.
import { describe, expect, it } from "vitest";
import {
  type AutoMergeSetting,
  type Board,
  type BoardTicket,
  type ChecksOff,
  type EvidencePage,
  LOOKS,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { loosenedView, when } from "../src/window/core-checks.ts";
import { settingsView } from "../src/window/core-panels.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";
import { noticeOf } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const LINT = {
  ...{ check: "the rule noVar", file: "biome.json" },
  ...{ before: '"error"', after: '"off"' },
};
const SKIP = {
  ...{ check: "the test “adds up”", file: "a.test.ts" },
  ...{ before: "run", after: "skipped" },
};

function view(loosened: EvidencePage["loosened"]) {
  const ticket = { repo: "o/r", number: 7, state: "in_review", category: "ready", pr: 107 };
  const ready = { ...ticket, run: null, brief: { done: [] } } as unknown as BoardTicket; // none needed
  const state = firstState();
  const page = { loosened } as EvidencePage;
  state.proofs.set(proofKey(ready) ?? "", { state: "read", page, error: null, at: 0 });
  return loosenedView(ready, state);
}

describe("the checks a finished ticket's change loosens", () => {
  it("are named with what each was and is, and why the agent says so, as its words", () => {
    expect(view({ checks: [LINT], says: "The rule is wrong here." })).toEqual({
      intro: "This change loosens, or may loosen, a check. Look closely before you merge it.",
      rows: [
        {
          ...{ check: "the rule noVar", file: "biome.json" },
          ...{ before: 'Before: "error"', after: 'After: "off"' },
        },
      ],
      says: "Its agent says why: “The rule is wrong here.”",
    });
    const two = view({ checks: [LINT, SKIP], says: null });
    expect(two?.intro).toContain("2 checks");
    expect(two?.says).toBe("Its agent doesn't say why.");
  });

  it("aren't there while there are none, and are said to be unknown when GitHub can't say", () => {
    expect(view({ checks: [], says: null })).toBeNull();
    expect(view(undefined)).toBeNull();
    const intro = "iStack couldn't read from GitHub whether this change loosens a check.";
    expect(view(null)).toEqual({ intro, rows: [], says: null });
  });

  it.each(LOOKS)("are drawn, as text, in %s", (look) => {
    const drawn = lookViews(look).loosened;
    if (!drawn?.ticket?.loosened) throw new Error("no view of it");
    const { by } = drawView(drawn);
    const { intro, rows, says } = drawn.ticket.loosened;
    expect(by(IDS.loosened).map(words).join()).toContain(intro);
    const shown = by(IDS.loosenedCheck).map(words);
    rows.forEach(({ check, file, before, after }, i) => {
      for (const one of [check, file, before, after]) expect(shown[i]).toContain(one);
    });
    expect(shown).toHaveLength(rows.length);
    expect(by(IDS.loosenedSays).map(words)).toEqual([says]);
  });
});

const AT = "2026-12-24T07:31:00.000Z";
const GUARD = { what: "the check “test-guard” is no longer required on main", since: AT };
const CI = { what: "the workflow “CI” is disabled", since: AT };

function told(checks_off: ChecksOff | undefined, autoMerge: Partial<AutoMergeSetting> | null) {
  const reviews = { state: "on", why: null };
  const board = { repo: "o/r", tickets: [], shipped: 0, choices: [], reviews, checks_off };
  const setting = autoMerge && { auto_merge: "on" as const, held: null, ...autoMerge };
  const state = { ...firstState(), board: board as Board, autoMerge: setting };
  const hint = settingsView(state, 0).toggles.find((one) => one.id === "auto_merge")?.hint;
  return { notice: noticeOf(state)?.notice ?? null, hint };
}

describe("a check that is switched off on GitHub", () => {
  it("is told with when iStack noticed, and that merging waits for it", () => {
    const text = `A check is switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}). Merging waits until it is back on.`;
    const { notice, hint } = told({ off: [GUARD], unread: null }, {});
    expect(notice).toEqual({ text, tone: "error", action: null });
    expect(hint).toBe(text);
    expect(told({ off: [GUARD, CI], unread: null }, {}).notice?.text).toBe(
      `Checks are switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}); ${CI.what} (noticed ${when(AT)}). Merging waits until they are back on.`,
    );
    const five = told({ off: [GUARD, CI, CI, CI, CI], unread: null }, {});
    expect(five.notice?.text).toMatch(/; and 2 more\. Merging waits/);
  });

  it("isn't said to be off when GitHub couldn't be read", () => {
    const unread = { why: "GitHub couldn't be reached", since: AT };
    expect(told({ off: [], unread }, {}).notice?.text).toBe(
      `Nothing merges by itself: iStack couldn't read from GitHub whether its checks are on (GitHub couldn't be reached), since ${when(AT)}. Merging waits until it can.`,
    );
    expect(told({ off: [GUARD], unread }, {}).notice?.text).toBe(
      `A check is switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}). iStack couldn't read whether the others are on: GitHub couldn't be reached. Merging waits until it is back on.`,
    );
  });

  it("isn't told while they are all on, or while the user merges everything", () => {
    expect(told(undefined, {}).notice).toBeNull();
    for (const setting of [null, { auto_merge: "off" as const }])
      expect(told({ off: [GUARD], unread: null }, setting).notice).toBeNull();
  });
});
