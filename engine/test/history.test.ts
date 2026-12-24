// Whose lines a commit changed (engine/src/conductor/history.ts), on real commits.
import { afterEach, beforeEach, expect, it } from "vitest";
import { approvalsWorld, day } from "../../test-support/approvals-world.ts";

let w: ReturnType<typeof approvalsWorld>;
beforeEach(() => {
  w = approvalsWorld();
});
afterEach(() => w.close());

/** Each commit by its title, with the titles of those whose lines it changed. */
async function over(since = day(0)) {
  const all = (await w.history(since)) ?? [];
  return Object.fromEntries(all.map((one) => [one.title, [...one.over].map(({ title }) => title)]));
}

it("says whose lines each commit changed or removed, and nobody's for one that only adds", async () => {
  w.commit(0, "first", { "a.txt": ["1", "2", "3"], "b.txt": ["b"] });
  w.commit(1, "adds", { "a.txt": ["0", "1", "2", "3", "4"] });
  w.commit(2, "changes 2", { "a.txt": ["0", "1", "two", "3", "4"] });
  w.commit(3, "removes 0 and 1", { "a.txt": ["two", "3", "4"] });
  w.commit(4, "changes two and 4", { "a.txt": ["2", "3", "four"], "b.txt": ["b"] });
  w.commit(5, "removes b", { "b.txt": null });
  expect(await over()).toEqual({
    ...{ first: [], adds: [], "changes 2": ["first"], "removes 0 and 1": ["adds", "first"] },
    ...{ "changes two and 4": ["changes 2", "adds"], "removes b": ["first"] },
  });
});

it("isn't fooled by a file that holds what looks like a patch, and follows a renamed file", async () => {
  const trap = ["-- a/b.txt", "@@ -1 +1 @@", "++ b/b.txt", "x", "y", "z", "last"];
  w.commit(0, "trap", { "a.txt": trap, "b.txt": ["b"] });
  w.commit(1, "springs it", { "a.txt": ["x", "y", "z", "last"] });
  w.commit(2, "renames", { "a.txt": null, "c d.txt": ["x", "y", "z", "last"] });
  w.commit(3, "after", { "c d.txt": ["x", "y", "z", "end"], "b.txt": ["c"] });
  expect(await over()).toEqual({
    ...{ trap: [], "springs it": ["trap"], renames: [], after: ["trap"] },
  });
});

it("knows a pull request by GitHub's own first lines, and reads no further back than asked", async () => {
  w.commit(0, "old", { "a.txt": ["1"] });
  w.commit(10, "Sort lists (#12)\n\nCloses #3.", { "a.txt": ["2"] });
  w.commit(11, "Merge pull request #13 from o/b\n\nFix the sort", { "a.txt": ["3"] });
  const all = await w.history(day(5));
  expect(all?.map(({ title, pr, at }) => [title, pr, at])).toEqual([
    ["Sort lists (#12)", 12, day(10).getTime()],
    ["Fix the sort", 13, day(11).getTime()],
  ]);
  expect(all?.[0]?.over.size).toBe(0); // the older one wasn't read
});

it("is null without a mirror to read", async () => {
  const none = approvalsWorld();
  none.close();
  expect(await none.history(day(0))).toBeNull();
});
