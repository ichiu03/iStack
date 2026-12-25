// What a builder disputes stays said when its engine dies: its work goes on in the next run, the group settles
// the dispute, and it counts and is on the pull request once, whatever the next run says.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { faultyGit } from "../../test-support/faulty-git.ts";
import { type GroupWorld, groupWorld, PLAIN } from "../../test-support/group-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { answer, fixClaude, PR_BODY } from "../../test-support/review-world.ts";
import { Runner } from "../src/conductor/run.ts";

const FLOW = { timeout: 60_000 };
const [ship, fail] = [answer("ship"), answer("fix", ["major"])];
const FIRST = "Problem 1. The page never said that.";
const THEN = "Problem 1. I looked again, and it never did.";

let g: GroupWorld;
afterEach(() => g?.close());

const disputes = () => g.w.inStore((s) => s.disputes(g.w.key.repo, g.w.key.number));
const said = () =>
  g.w.github.comments.map(({ body }) => body).filter((body) => body.includes("istack:dispute"));

/** A fix run that wrote a file and its dispute, and committed nothing, when its engine died. */
async function killed() {
  g = await groupWorld([fail, ship, ship, ship], PLAIN, { realFixes: true });
  await g.review();
  await fixClaude(g.w, "", false, { made: "a file", disputed: FIRST, hangs: true });
  const run = g.w.run();
  await expect.poll(() => existsSync(g.w.file("handed")), FLOW).toBe(true);
  sqlOn(
    g.w.file("conductor.db"),
    `UPDATE attempts SET owner_pid = ${2 ** 30}, owner_started = 'long ago' WHERE ended_at IS NULL`,
  );
  const { deps } = g.w.runner;
  expect(await new Runner(deps).recover()).toBe(1);
  // Another engine finds the same run again, as one that died in the midst of that would leave it.
  expect(await new Runner(deps).recover()).toBe(0);
  await run;
  expect(disputes()).toMatchObject([{ words: FIRST }]);
}

describe(
  "a dispute of a run whose engine died, when the next run goes on from its work",
  FLOW,
  () => {
    it.each([
      ["says nothing of it", undefined, [FIRST]],
      ["disputes again", THEN, [FIRST, THEN]],
    ])("is the group's, and said once, when that run %s", async (_, disputed, all) => {
      await killed();
      await fixClaude(g.w, PR_BODY, false, disputed === undefined ? {} : { disputed });
      await g.w.run();
      expect(g.w.ticket().state).toBe("in_review");
      // Both runs' lines: the first one's, which it never committed, and the next one's.
      expect(g.w.github.git("show", `${g.w.github.head}:fix.md`)).toBe("fixed\nfixed");
      expect(disputes().map(({ words }) => words)).toEqual(all);
      expect(new Set(disputes().map(({ at }) => at)).size).toBe(1);
      await g.review();
      await g.review();
      expect(g.seen).toHaveLength(4);
      expect(g.last()).toMatchObject({ verdict: "ship", result: { group: {} } });
      expect(said()).toHaveLength(all.length);
      for (const words of all) expect(said().filter((one) => one.includes(words))).toHaveLength(1);
    });

    it("is that run's answer too when it leaves the work it found as it was, and disputes", async () => {
      await killed();
      const { head } = g.w.github;
      await fixClaude(g.w, "", false, { made: "nothing", disputed: THEN });
      await g.w.run();
      expect(g.w.ticket().state).toBe("in_review");
      expect(g.w.ticket().attempts.at(-1)).toMatchObject({ outcome: "pr" });
      expect(g.w.github.head).toBe(head);
      await g.review();
      expect(g.seen).toHaveLength(4);
    });

    it.each([
      ["committed what it found", "a commit"],
      ["added to it", "a file"],
    ] as const)(
      "is no answer of a run that %s and didn't ask to have it pushed",
      async (_, made) => {
        await killed();
        await fixClaude(g.w, "", false, { made, disputed: THEN });
        if (made === "a commit") {
          const claude = join(g.w.bin, "claude");
          await writeFile(claude, (await readFile(claude, "utf8")).replace(/^echo fixed .*$/m, ""));
        }
        await g.w.run();
        expect(g.w.ticket().attempts.at(-1)).toMatchObject({ outcome: "failed", pr: null });
        expect(disputes()).toHaveLength(2);
      },
    );
  },
);

describe("a run that disputes and hands in nothing", FLOW, () => {
  const disputesAnd = async (does: string) => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN, { realFixes: true });
    await g.review();
    await fixClaude(g.w, "", false, { made: "a file", disputed: FIRST });
    const claude = join(g.w.bin, "claude");
    await writeFile(claude, (await readFile(claude, "utf8")).replace(/^echo fixed .*$/m, does));
    await g.w.run();
    return g.w.ticket().attempts.at(-1);
  };

  it("answers with that when it did nothing else", async () => {
    expect(await disputesAnd(":")).toMatchObject({ outcome: "pr" });
  });

  it("doesn't when it made a file, though that can't be saved", async () => {
    const key = `echo 'key = "ghp_${"d".repeat(36)}"' > key.txt`;
    expect(await disputesAnd(key)).toMatchObject({ outcome: "failed", pr: null });
  });

  it("doesn't while iStack can't tell what it made", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN, { realFixes: true });
    await g.review();
    await fixClaude(g.w, "", false, { made: "nothing", disputed: FIRST });
    faultyGit(g.w.bin).fails("init --quiet --bare");
    await g.w.run();
    const last = g.w.ticket().attempts.at(-1);
    expect(last).toMatchObject({ outcome: "failed", pr: null });
    expect(last?.reason).toContain("it ended without asking for its fixes to be pushed");
  });
});
