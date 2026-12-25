// What became of the changes the user approved (engine/src/conductor/approvals.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AT_REPO, approvalsWorld, day } from "../../test-support/approvals-world.ts";
import { attemptRow } from "../../test-support/ledger-fixtures.ts";
import type { ReportWindow } from "../src/api.ts";
import { type ApprovalsSource, approvals } from "../src/conductor/approvals.ts";
import type { LedgerLine } from "../src/ledger/ledger.ts";

let w: ReturnType<typeof approvalsWorld>;
beforeEach(() => {
  w = approvalsWorld();
});
afterEach(() => w.close());

/** What the user approved in the window up to day `n`. */
const upTo = (n: number, more: Partial<ApprovalsSource> = {}, window: ReportWindow = "30d") =>
  approvals(
    { store: w.store, repo: AT_REPO, lines: [], history: w.history, ...more },
    window,
    day(n),
  );
const wrong = async (n: number, more: Partial<ApprovalsSource> = {}) =>
  (await upTo(n, more, "all"))?.wrong;

/** iStack merged the ticket's pull request itself. */
const mergedByIstack = (number: number) =>
  w.store.putMerge({
    ...{ ...w.key(number), pr: number + 100, head: "h", state: "merged", why: null, tries: 0 },
    ...{ next_at: "", claimed_at: null, proof: null },
  });

describe("which merges are the user's yes", () => {
  it("is each they made in the window, and none that iStack made by itself", async () => {
    w.approve(1, 0);
    w.approve(2, 20);
    w.approve(3, 39);
    w.approve(4, 39);
    mergedByIstack(4);
    w.file(5, 39); // still waits
    expect(await upTo(40)).toMatchObject({ approved: 2, wrong: [] });
    expect(await upTo(40, {}, "7d")).toMatchObject({ approved: 1 });
    expect(await upTo(40, {}, "all")).toMatchObject({ approved: 3 });
    expect(await upTo(80)).toBeUndefined();
  });

  it("is also one iStack merged once they had given it the label", async () => {
    w.file(1, 0);
    w.look(1, 0, 2, { waits: "label" });
    w.merge(1, 1);
    mergedByIstack(1);
    expect(await upTo(2)).toMatchObject({ approved: 1, looked: 1, minutes: 2 });
  });
});

describe("the minutes", () => {
  it("add up a ticket's visits, whatever pull request they were on, and leave out who wasn't looked at", async () => {
    w.file(1, 0);
    w.look(1, 0, 3);
    w.look(1, 1, 1.5, { pr: 999 });
    w.merge(1, 2);
    w.file(2, 0);
    w.look(2, 0, 0.5);
    w.merge(2, 1);
    w.approve(3, 1);
    expect(await upTo(3)).toMatchObject({ approved: 3, looked: 2, minutes: 2.5 });
  });

  it("are none while nothing was looked at", async () => {
    w.approve(1, 0);
    expect(await upTo(1)).toMatchObject({ approved: 1, looked: 0, minutes: null });
  });
});

describe("one that went wrong later", () => {
  it("was reverted, by GitHub's button or by a commit that names it", async () => {
    w.approve(1, 0);
    w.approve(2, 0);
    w.commit(0, "Sort lists (#101)", { "a.txt": ["a"] });
    const second = w.commit(0, "Print lists (#102)", { "b.txt": ["b"] });
    w.commit(3, 'Revert "Sort lists (#101)" (#150)\n\nReverts octo/demo#101', { "a.txt": null });
    w.commit(4, `Revert "Print lists"\n\nThis reverts commit ${second}.`, { "b.txt": null });
    expect(await wrong(9)).toEqual([
      { number: 1, how: "undone", by: 150 },
      { number: 2, how: "undone", by: null },
    ]);
  });

  it("was marked as reverted in the ledger", async () => {
    w.approve(1, 0);
    const lines: LedgerLine[] = [
      attemptRow({ pr: 101, ticket: 1 }),
      ...[{ v: 1, kind: "outcome", recorded_at: "", pr: 101, outcome: "reverted" } as const],
    ];
    expect(await wrong(9, { lines })).toEqual([{ number: 1, how: "undone", by: null }]);
  });

  it("is named by a ticket filed later, as itself or as its pull request, and by no other number", async () => {
    for (const number of [1, 2, 3]) w.approve(number, 1);
    w.file(20, 5, { body: "Since #1 went in, the list is empty." });
    w.file(21, 5, { body: "See https://github.com/octo/demo/pull/102 for what broke." });
    w.file(22, 0, { body: "Do #3 first." }); // filed before it went in
    w.file(23, 5, { body: "Like #30 and #1033." });
    expect(await wrong(9)).toEqual([
      { number: 1, how: "fixed", by: 20 },
      { number: 2, how: "fixed", by: 21 },
    ]);
  });

  it("had its lines changed by a fix: a bugfix ticket's, or a commit that says so", async () => {
    for (const number of [1, 2]) w.approve(number, 0);
    w.commit(0, "One (#101)", { "a.txt": ["a", "b"] });
    w.commit(0, "Two (#102)", { "b.txt": ["a", "b"] });
    w.file(30, 1, { type: "bugfix" });
    w.commit(4, "The list was empty (#130)", { "a.txt": ["a", "c"] });
    w.commit(5, "Fix the print", { "b.txt": ["b"] });
    expect(await wrong(9)).toEqual([
      { number: 1, how: "fixed", by: 130 },
      { number: 2, how: "fixed", by: null },
    ]);
  });

  it("isn't one whose lines later work changed, or that a fix elsewhere left alone", async () => {
    w.approve(1, 0);
    w.commit(0, "One (#101)", { "a.txt": ["a", "b"], "b.txt": ["other"] });
    w.commit(0, "Else (#140)", { "c.txt": ["c"] });
    w.file(31, 1);
    w.commit(4, "Lists say who made them (#131)", { "a.txt": ["a", "c"] });
    w.commit(5, "Fix c", { "c.txt": ["d"] });
    expect(await wrong(9)).toEqual([]);
  });

  it("isn't one that was fixed or named after more than 30 days", async () => {
    w.approve(1, 0);
    w.approve(2, 0);
    w.commit(0, "One (#101)", { "a.txt": ["a"] });
    w.commit(0, "Two (#102)", { "b.txt": ["a"] });
    w.commit(29, "Fix one", { "a.txt": ["b"] });
    w.commit(31, "Fix two", { "b.txt": ["b"] });
    w.file(40, 31, { body: "#2 broke it" });
    expect(await wrong(60)).toEqual([{ number: 1, how: "fixed", by: null }]);
  });

  it("is told by the store alone, and says so, when the history can't be read", async () => {
    w.approve(1, 0);
    w.file(20, 5, { body: "#1 broke it" });
    expect(await upTo(9, { history: async () => null })).toEqual({
      ...{ approved: 1, looked: 0, minutes: null, no_history: true },
      wrong: [{ number: 1, how: "fixed", by: 20 }],
    });
  });
});
