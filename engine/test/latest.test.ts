// Whether what was found of a change still stands (engine/src/conductor/latest.ts), by what GitHub answers:
// what real git makes of a branch that moves is in auto-merge-latest.test.ts.
import { describe, expect, it } from "vitest";
import { stillStands } from "../src/conductor/latest.ts";

const HEAD = "head";
/** What main has that the change lacks: so many commits, the newest last, and how many GitHub says there are. */
const gained = (commits: number, total_commits = commits) => ({
  ...{ behind_by: 1, total_commits, merge_base_commit: { sha: "old" } },
  commits: Array.from({ length: commits }, (_, i) => ({ sha: `new-${i + 1}` })),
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
    {
      repo: "o/r",
      head: HEAD,
      base: "main",
      seen,
      last,
      files: [{ filename: "mine.ts", status: "modified" }],
    },
  );

describe("whether a verdict stands", () => {
  const now = (compared: object, last?: string, more = {}) =>
    asked({ "compare/head...main": compared, ...more }, [], last);

  it("doesn't once main has a commit the change lacks, whatever GitHub lists of it", async () => {
    const said = (moved: string | null, tip = "new-1") => ({
      tip,
      ahead: moved !== null,
      dropped: null,
      moved,
    });
    expect(await now(gained(0))).toEqual(said(null, "old"));
    expect(await now(gained(2))).toEqual(
      said("main gained commits that leave its files as they were", "new-2"),
    );
    expect(await now(gained(1, 251))).toMatchObject({ ahead: true, moved: expect.any(String) });
    const files = [{ filename: "a.ts" }];
    expect(await now({ ...gained(1), files })).toEqual(said("main gained changes to a.ts"));
    files.push({ filename: "mine.ts" });
    expect(await now({ ...gained(1), files })).toEqual(said("main gained changes to mine.ts too"));
  });

  it("goes by one answer, about a branch by its whole name", async () => {
    const paths: string[] = [];
    await stillStands(
      async ([, path = ""]) => {
        paths.push(path);
        return JSON.stringify(gained(1));
      },
      { repo: "o/r", head: HEAD, base: "next/v2", seen: [], files: [] },
    );
    expect(paths).toEqual(["repos/o/r/compare/head...next%2Fv2"]);
  });

  it("isn't known by an answer without iStack's last merge", async () => {
    const without = gained(0);
    expect(await now(without, "merged")).toBeNull();
    expect(await now(without, "merged", { "compare/merged...old": { behind_by: 1 } })).toBeNull();
    // The change had it already.
    expect(await now(without, "old")).toMatchObject({ moved: null });
    const had = { "compare/merged...old": { behind_by: 0 } };
    expect(await now(without, "merged", had)).toMatchObject({ moved: null });
  });
});

describe("a commit main had when it was checked, which GitHub has thrown away since", () => {
  const same = { "compare/head...main": gained(0) };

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
    const failed = { ...same, "compare/gone...old": new Error("HTTP 502") };
    await expect(asked(failed, [{ head: HEAD, tip: "gone" }])).rejects.toThrow("502");
  });
});
