// Whether what was found of a change still stands (engine/src/conductor/latest.ts), by what GitHub answers:
// what real git makes of a branch that moves is in auto-merge-latest.test.ts.
import { describe, expect, it } from "vitest";
import { stillStands } from "../src/conductor/latest.ts";

const commit = (sha: string, tree: string) => ({ sha, commit: { tree: { sha: tree } } });
const HEAD = "head";
/** Two commits in main that the change lacks, of which `files` are listed as changed. */
const TWO = { ahead_by: 2, behind_by: 1, merge_base_commit: commit("old", "tree-old") };

/** The answer by GitHub's to each path; one that isn't there is a 404, as gh words it. */
const asked = (
  answers: Record<string, object>,
  seen: { head: string | null; tip: string }[] = [],
) =>
  stillStands(
    async ([, path = ""]) => {
      const answer = answers[path.replace("repos/o/r/", "")];
      if (answer instanceof Error) throw answer;
      if (answer) return JSON.stringify(answer);
      throw Object.assign(new Error("Command failed"), { stderr: "gh: Not Found (HTTP 404)" });
    },
    { repo: "o/r", head: HEAD, base: "main", seen, files: [] },
  );

describe("whether a verdict stands", () => {
  it("goes by git's name for all the files, not by GitHub's list, which may leave some out", async () => {
    const moved = { "compare/head...main": { ...TWO, files: [] } };
    expect(await asked({ ...moved, "commits/main": commit("new", "tree-new") })).toEqual({
      ...{ tip: "new", ahead: true, dropped: null },
      moved: "main gained changes to other files",
    });
    expect(await asked({ ...moved, "commits/main": commit("new", "tree-old") })).toEqual({
      ...{ tip: "new", ahead: true, dropped: null, moved: null },
    });
  });

  it("asks about a branch by its whole name", async () => {
    const paths: string[] = [];
    await stillStands(
      async ([, path = ""]) => {
        paths.push(path);
        return JSON.stringify({ ...TWO, ...commit("new", "tree-old") });
      },
      { repo: "o/r", head: HEAD, base: "next/v2", seen: [], files: [] },
    );
    expect(paths).toEqual(["repos/o/r/compare/head...next%2Fv2", "repos/o/r/commits/next%2Fv2"]);
  });
});

describe("a commit main had when it was checked, which GitHub has thrown away since", () => {
  const same = { "compare/head...main": { ...TWO, ahead_by: 0 } };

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
