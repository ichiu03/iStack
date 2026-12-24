// Whether what was found of a change still stands (engine/src/conductor/latest.ts), by what GitHub answers:
// what real git makes of a branch that moves is in auto-merge-latest.test.ts.
import { describe, expect, it } from "vitest";
import { stillStands } from "../src/conductor/latest.ts";

const commit = (sha: string, tree: string) => ({ sha, commit: { tree: { sha: tree } } });
const HEAD = "head";
/** What main has that the change lacks, by the tree of each commit, the newest last. */
const gained = (...trees: string[]) => ({
  ...{ behind_by: 1, total_commits: trees.length, merge_base_commit: commit("old", "tree-old") },
  commits: trees.map((tree, i) => commit(`new-${i + 1}`, tree)),
  files: [] as object[],
});

/** The answer by GitHub's to each path; one that isn't there is a 404, as gh words it. */
const asked = (
  answers: Record<string, object>,
  seen: { head: string | null; tip: string }[] = [],
  last: string | null = null,
) =>
  stillStands(
    async ([, path = ""]) => {
      const answer = answers[path.replace("repos/o/r/", "")];
      if (answer instanceof Error) throw answer;
      if (answer) return JSON.stringify(answer);
      throw Object.assign(new Error("Command failed"), { stderr: "gh: Not Found (HTTP 404)" });
    },
    { repo: "o/r", head: HEAD, base: "main", seen, last, files: [] },
  );

describe("whether a verdict stands", () => {
  const now = (compared: object, last?: string, more = {}) =>
    asked({ "compare/head...main": compared, ...more }, [], last);

  it("goes by git's name for all the files, not by GitHub's list, which may leave some out", async () => {
    const files = [{ filename: "a.ts" }];
    expect(await now({ ...gained("tree-new"), files })).toEqual({
      ...{ tip: "new-1", ahead: true, dropped: null, moved: "main gained changes to a.ts" },
    });
    expect(await now({ ...gained("tree-old", "tree-old"), files })).toEqual({
      ...{ tip: "new-2", ahead: true, dropped: null, moved: null },
    });
  });

  it("goes by every commit, as it may have been checked with one that was undone since", async () => {
    expect(await now(gained("tree-new", "tree-old"))).toMatchObject({
      moved: "main gained changes and took them back",
    });
  });

  it("doesn't when GitHub lists only some of the commits", async () => {
    const some = { ...gained("tree-old"), total_commits: 251 };
    expect(await now(some)).toMatchObject({ moved: expect.any(String) });
    expect(await now(some, "merged")).toMatchObject({ moved: expect.any(String) });
  });

  it("goes by one answer, about a branch by its whole name", async () => {
    const paths: string[] = [];
    await stillStands(
      async ([, path = ""]) => {
        paths.push(path);
        return JSON.stringify(gained("tree-old"));
      },
      { repo: "o/r", head: HEAD, base: "next/v2", seen: [], files: [] },
    );
    expect(paths).toEqual(["repos/o/r/compare/head...next%2Fv2"]);
  });

  it("isn't known by an answer without iStack's last merge", async () => {
    const without = gained("tree-old");
    expect(await now(without, "merged")).toBeNull();
    expect(await now(without, "merged", { "compare/merged...old": { behind_by: 1 } })).toBeNull();
    // It is one of them, or its branch had it already.
    const stands = { moved: null };
    expect(await now(without, "new-1")).toMatchObject(stands);
    expect(await now(without, "old")).toMatchObject(stands);
    const had = { "compare/merged...old": { behind_by: 0 } };
    expect(await now(without, "merged", had)).toMatchObject(stands);
  });
});

describe("a commit main had when it was checked, which GitHub has thrown away since", () => {
  const same = { "compare/head...main": gained() };

  it("is gone from main, and no branch has it: what it was checked with isn't there any more", async () => {
    const at = { head: HEAD, tip: "gone" };
    expect(await asked(same, [at])).toMatchObject({
      dropped: "checked",
      moved: expect.stringContaining("taken back"),
    });
    expect(await asked(same, [{ head: "before", tip: "gone" }])).toMatchObject({
      ...{ dropped: null, moved: null },
    });
  });

  it("is no such answer when GitHub couldn't say: nothing is known then", async () => {
    const failed = { ...same, "compare/gone...main": new Error("HTTP 502") };
    await expect(asked(failed, [{ head: HEAD, tip: "gone" }])).rejects.toThrow("502");
  });
});
