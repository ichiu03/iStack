// What the window says of the checks that judge every change: what a finished ticket's change does to
// them, line by line, and the ones switched off on GitHub, in every look.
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
import { checksView, when } from "../src/window/core-checks.ts";
import { settingsView } from "../src/window/core-panels.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";
import { noticeOf } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const LINT = {
  ...{ file: "biome.json", facts: [] },
  changes: [{ before: '"error"', after: '"off"', lines: 2 }],
};
const GONE = {
  ...{ file: "a.test.ts", facts: ["The test “adds up” is gone."] },
  changes: [
    { before: "a\nb\nc\nd\ne\nf\ng", after: "", lines: 7 },
    { before: "", after: "h", lines: 6 },
  ],
};
const EVERY = "Every line it changes in the tests and checks that judge it.";
const ASKS = "Your tests-approved label on its pull request is your yes to all of it.";

function view(
  checks: EvidencePage["checks"],
  guard: EvidencePage["guard"]["state"] = "success",
  category: BoardTicket["category"] = "ready",
) {
  const ticket = { repo: "o/r", number: 7, state: "in_review", category, pr: 107 };
  const ready = { ...ticket, run: null, brief: { done: [] } } as unknown as BoardTicket; // none needed
  const state = firstState();
  const page = { checks, guard: { state: guard } } as EvidencePage;
  state.proofs.set(proofKey(ready) ?? "", { state: "read", page, error: null, at: 0 });
  return checksView(ready, state);
}

describe("what a finished ticket's change does to the tests and checks", () => {
  it("is shown whole, line by line, with the facts and its agent's words, and no verdict", () => {
    expect(view({ files: [LINT, GONE], all: true, says: "“The rule is wrong here.”" })).toEqual({
      intro: EVERY,
      files: [
        {
          ...{ file: "biome.json", facts: [], fold: null },
          changes: [{ before: '"error"', after: '"off"' }],
        },
        {
          ...{ file: "a.test.ts", facts: GONE.facts, fold: "Show its 13 changed lines" },
          changes: GONE.changes.map(({ before, after }) => ({ before, after })),
        },
      ],
      says: "Its agent says: “The rule is wrong here.”",
    });
  });

  it("asks for the label only while it waits for that, and nothing once it has shipped", () => {
    const page = { files: [LINT], all: true, says: null };
    expect(view(page, "needs-label")?.intro).toBe(`${EVERY} ${ASKS}`);
    expect(view(page, "needs-label", "shipped")?.intro).toBe(EVERY);
    expect(view(page, "success")?.says).toBeNull();
  });

  it("isn't there for a change that touches none, and says what GitHub couldn't", () => {
    expect(view({ files: [], all: true, says: null })).toBeNull();
    expect(view(undefined)).toBeNull();
    const intro = "iStack couldn't read from GitHub whether this change touches tests or checks.";
    expect(view(null)).toEqual({ intro, files: [], says: null });
    const some = "iStack couldn't check whether it changes others.";
    expect(view({ files: [], all: false, says: null })?.intro).toBe(some);
    expect(view({ files: [LINT], all: false, says: null })?.intro).toBe(`${EVERY} ${some}`);
  });

  it.each(LOOKS)("is drawn, as text, in %s", (look) => {
    const drawn = lookViews(look).checks;
    if (!drawn?.ticket?.checks) throw new Error("no view of it");
    const { by } = drawView(drawn);
    const { intro, files, says } = drawn.ticket.checks;
    expect(by(IDS.checks).map(words).join()).toContain(intro);
    const shown = by(IDS.checksFile).map(words);
    files.forEach(({ file, facts, fold, changes }, i) => {
      const lines = changes.flatMap(({ before, after }) => [before, after || "After: nothing"]);
      for (const one of [file, ...facts, ...lines, ...(fold ? [fold] : [])])
        expect(shown[i]).toContain(one.trim());
    });
    expect(shown).toHaveLength(files.length);
    expect(by(IDS.checksSays).map(words)).toEqual([says]);
  });
});

const AT = "2026-12-24T07:31:00.000Z";
const GUARD = { what: "the check “test-guard” is no longer required on main", since: AT };
const CI = { what: "the workflow “CI” is disabled", since: AT };

function told(checks_off: ChecksOff | undefined, autoMerge: Partial<AutoMergeSetting> | null) {
  const reviews = { state: "on", why: null };
  const lists = { tickets: [], waiting: [], ready: [], choices: [] };
  const board = { repo: "o/r", ...lists, shipped: 0, reviews, checks_off };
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

  it("gives way to why nothing merges at all, which nobody asks GitHub about any more", () => {
    const held = "reviews are off, so nothing merges by itself";
    const { notice, hint } = told({ off: [GUARD], unread: null }, { held });
    expect(notice?.text ?? "").not.toContain("switched off on GitHub");
    expect(hint).toContain(held);
  });
});
