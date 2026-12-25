// What the window says of the checks that judge every change: what a finished ticket's change does to
// them, line by line, and the ones switched off on GitHub, in every look.
import { describe, expect, it } from "vitest";
import {
  type AutoMergeSetting,
  type Board,
  type BoardTicket,
  type ChecksOff,
  type EvidencePage,
  FREE_PLAN,
  LOOKS,
} from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { filesLinks } from "../src/evidence-links.ts";
import { checksView, when } from "../src/window/core-checks.ts";
import { settingsView } from "../src/window/core-panels.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";
import { noticeOf } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const alone = { above: null, below: null };
const LINT = {
  ...{ file: "biome.json", facts: [] },
  changes: [{ above: "{", before: '"error"', after: '"off"', below: "}", lines: 2 }],
};
const GONE = {
  ...{ file: "a.test.ts", facts: ["The test “adds up” is gone."] },
  changes: [
    { ...alone, before: "a\nb\nc\nd\ne\nf\ng", after: null, lines: 7 },
    { ...alone, before: null, after: "h", lines: 6 },
  ],
};
const EVERY = "Every line it changes in the tests and checks that judge it, as of commit 0123456.";
const ASKS =
  "Your tests-approved label on its pull request is your yes to all of it. It covers the newest commit there as you add it.";
const link = "https://github.com/o/r/pull/107/files";

function view(
  checks: EvidencePage["checks"],
  guard: EvidencePage["guard"]["state"] = "success",
  category: BoardTicket["category"] = "ready",
) {
  const ticket = { repo: "o/r", number: 7, state: "in_review", category, pr: 107 };
  const ready = { ...ticket, run: null, brief: { done: [] } } as unknown as BoardTicket; // none needed
  const state = firstState();
  const pr = { head: "0123456789".repeat(4) };
  const page = { checks, guard: { state: guard }, pr } as EvidencePage;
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
          beside: { above: "Unchanged, above", below: "Unchanged, below" },
          changes: [{ above: "{", before: '"error"', after: '"off"', below: "}" }],
        },
        {
          ...{ file: "a.test.ts", facts: GONE.facts, fold: "Show its 13 changed lines" },
          beside: { above: "Unchanged, above", below: "Unchanged, below" },
          changes: GONE.changes.map(({ lines: _, ...shown }) => shown),
        },
      ],
      ...{ says: "Its agent says: “The rule is wrong here.”", link },
    });
    // What stands beside a silencer may be new too, and free.
    const free = { ...LINT, lines_only: true as const };
    expect(view({ files: [free], all: true, says: null })?.files[0]?.beside).toEqual({
      ...{ above: "Just above", below: "Just below" },
    });
  });

  it("asks for the label only while it waits for that, and nothing once it has shipped", () => {
    const page = { files: [LINT], all: true, says: null };
    expect(view(page, "needs-label")?.intro).toBe(`${EVERY} ${ASKS}`);
    expect(view(page, "needs-label", "shipped")?.intro).toBe(EVERY);
    expect(view(page, "success")?.says).toBeNull();
  });

  it("isn't called a test or a check where it is neither", () => {
    const other = { ...LINT, file: "app/a.js", other: true as const };
    const asks = "Every line the test-change guard asks about, as of commit 0123456.";
    for (const files of [[other], [LINT, other]])
      expect(view({ files, all: true, says: null })?.intro).toBe(asks);
  });

  it("says why it waits for the label though there are no lines to see", () => {
    const none = { files: [], all: true, says: null };
    const moves = "moves test files as they are, to where the tests are run from too.";
    const guard = "GitHub doesn't show what the test guard found in it.";
    expect(view({ ...none, moved: true }, "needs-label")?.intro).toBe(`It only ${moves} ${ASKS}`);
    expect(view(none, "needs-label")?.intro).toBe(`${guard} ${ASKS}`);
    const some = { ...none, files: [LINT], moved: true as const };
    expect(view(some, "needs-label")?.intro).toBe(`${EVERY} It also ${moves} ${ASKS}`);
    expect(view({ ...none, moved: true })).toBeNull(); // nothing waits
  });

  it("links to all the pull request changes, which the window may open for those on the board", () => {
    const tickets = [{ pr: 107 }, { pr: null }] as Board["tickets"];
    expect(view({ files: [LINT], all: true, says: null })?.link).toBe(link);
    expect(filesLinks({ repo: "o/r", tickets })).toEqual([link]);
    expect(filesLinks({ repo: "evil.example/o/r", tickets })).toEqual([]);
  });

  it("isn't there for a change that touches none, and says what GitHub couldn't", () => {
    expect(view({ files: [], all: true, says: null })).toBeNull();
    expect(view(undefined)).toBeNull();
    const intro = "iStack couldn't read from GitHub whether this change touches tests or checks.";
    expect(view(null)).toEqual({ intro, files: [], says: null, link });
    const some = "iStack couldn't check whether it changes others.";
    const any = "iStack couldn't check whether it changes any.";
    expect(view({ files: [], all: false, says: null })?.intro).toBe(any);
    expect(view({ files: [LINT], all: false, says: null })?.intro).toBe(`${EVERY} ${some}`);
  });

  it.each(LOOKS)("is drawn, as text, in %s", (look) => {
    const drawn = lookViews(look).checks;
    if (!drawn?.ticket?.checks) throw new Error("no view of it");
    const { by, press } = drawView(drawn);
    const { intro, files, says } = drawn.ticket.checks;
    expect(by(IDS.checks).map(words).join()).toContain(intro);
    const shown = by(IDS.checksFile).map(words);
    files.forEach(({ file, facts, fold, changes, beside }, i) => {
      const lines = changes.flatMap(({ above, before, after, below }) => [
        ...[above && beside.above, above, before, below && beside.below, below],
        after === null ? "After: nothing" : after || "After: a blank line",
      ]);
      for (const one of [file, ...facts, ...lines, fold])
        if (one) expect(shown[i]).toContain(one.trim());
    });
    expect(shown).toHaveLength(files.length);
    expect(by(IDS.checksSays).map(words)).toEqual([says]);
    const to = drawn.ticket.checks.link;
    expect(press(by(IDS.checksLink)[0])).toEqual([{ do: "openLink", link: to }]);
  });
});

const AT = "2026-12-24T07:31:00.000Z";
const GUARD = { what: "the check “test-guard” is no longer required on main", since: AT };
const CI = { what: "the workflow “CI” is disabled", since: AT };
const BY_HAND = "You can still merge there yourself.";

function told(
  checks_off: ChecksOff | undefined,
  autoMerge: Partial<AutoMergeSetting> | null,
  main?: Board["main"],
  more: Partial<Board> = {},
  miss: number | null = null,
) {
  const reviews = { state: "on", why: null };
  const lists = { tickets: [], waiting: [], ready: [], choices: [] };
  const board = { repo: "o/r", ...lists, shipped: 0, reviews, checks_off, main, ...more };
  const setting = autoMerge && { auto_merge: "on" as const, held: null, ...autoMerge };
  const state = { ...firstState(), board: board as Board, autoMerge: setting, miss };
  const hint = settingsView(state, 0).toggles.find((one) => one.id === "auto_merge")?.hint;
  return { notice: noticeOf(state)?.notice ?? null, hint };
}

describe("a check that is switched off on GitHub", () => {
  it("comes after a broken main, whose undo then says what it waits for, not a remark on main", () => {
    const off = { off: [GUARD], unread: null };
    const main = { broken: true, says: "Pull request #7 broke main." };
    expect(told(off, {}, main).notice?.text).toBe(main.says);
    const remark = { ...main, broken: false };
    expect(told(off, {}, remark).notice?.text).toContain("switched off on GitHub");
  });

  it("is told with when iStack noticed, and that merging waits for it", () => {
    const text = `A check is switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}). Nothing merges by itself until it is back on. That is under Settings, Rules. ${BY_HAND}`;
    const { notice, hint } = told({ off: [GUARD], unread: null }, {});
    expect(notice).toEqual({ text, tone: "error", action: null });
    expect(hint).toBe(text);
    expect(told({ off: [GUARD, CI], unread: null }, {}).notice?.text).toBe(
      `Checks are switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}); ${CI.what} (noticed ${when(AT)}). Nothing merges by itself until they are back on. That is under Settings, Rules, and under Actions. ${BY_HAND}`,
    );
    const five = told({ off: [GUARD, CI, CI, CI, CI], unread: null }, {});
    const silent = { what: "the check “check” stopped reporting on pull requests", since: AT };
    expect(told({ off: [silent], unread: null }, {}).notice?.text).toContain(`on. ${BY_HAND}`); // no switch
    expect(five.notice?.text).toMatch(/; and 2 more\. Nothing merges/);
  });

  it("isn't said to be off when GitHub couldn't be read", () => {
    const unread = { why: "GitHub couldn't be reached", since: AT };
    expect(told({ off: [], unread }, {}).notice?.text).toBe(
      `Nothing merges by itself: iStack couldn't read from GitHub whether its checks are on (GitHub couldn't be reached), since ${when(AT)}. They are under Settings, Rules, and under Actions there. ${BY_HAND}`,
    );
    expect(told({ off: [GUARD], unread }, {}).notice?.text).toBe(
      `A check is switched off on GitHub: ${GUARD.what} (noticed ${when(AT)}). iStack couldn't read whether the others are on: GitHub couldn't be reached. Nothing merges by itself until it is back on. That is under Settings, Rules. ${BY_HAND}`,
    );
  });

  it("says of a private repo on GitHub's free plan that merging is the user's, and nothing to switch on", () => {
    const unread = { why: FREE_PLAN, since: AT };
    expect(told({ off: [], unread }, {}).notice?.text).toBe(
      "Nothing merges by itself: GitHub's free plan has no required checks for a private repo, so you merge there on GitHub.",
    );
  });

  it("is told by what the board says, whatever the window last heard of the setting", () => {
    expect(told(undefined, {}).notice).toBeNull();
    const held = "Automatic reviews are paused";
    for (const setting of [null, { auto_merge: "off" as const }, { held }])
      expect(told({ off: [GUARD], unread: null }, setting).notice?.text).toContain(GUARD.what);
    expect(told(undefined, { held }).hint).toBe(held);
  });

  it("comes before conversations left behind, and after a mistake the check passed", () => {
    const off = { off: [GUARD], unread: null };
    const left = { left_conversations: [9] };
    expect(told(off, {}, undefined, left).notice?.text).toContain(GUARD.what);
    expect(told(undefined, {}, undefined, left).notice?.text).toMatch(/conversation/);
    const miss = { id: 4, title: "Double", how: "", wrong: "Only 2.", said: "", at: AT };
    const last = { caught: 0, held: 0, missed: 1, unknown: 0 };
    const planted = { planted: { planted: "on" as const, every: 20, missed: [miss], last } };
    expect(told(off, {}, undefined, planted, 4).notice).toMatchObject({
      ...{ text: expect.stringContaining("Only 2."), action: "Got it" },
    });
    expect(told(off, {}, undefined, planted).notice?.text).toContain(GUARD.what); // that card not open
  });
});
