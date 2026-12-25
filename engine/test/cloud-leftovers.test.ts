// What a run in the cloud leaves on this Mac: its agent worked on GitHub's machine, but its commits are
// taken into a copy here (cloud-run.ts), which goes or is asked about as any run's (cleanup.ts), and only
// for what is nowhere else. The run is the real job, on a pretend GitHub (cloud-world.ts).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ASKS, KEY } from "../../test-support/cant-do-world.ts";
import { keyFile } from "../../test-support/cloud-github.ts";
import { type CloudWorld, cloudWorld, ghFails, isAsk } from "../../test-support/cloud-world.ts";
import { filesUnder, sqlOn } from "../../test-support/one-owner-world.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";
import { newKeys } from "../src/conductor/cloud-seal.ts";

const SLOW = { timeout: 60_000 };
let world: CloudWorld;
afterEach(() => world.close());

const DONE = `echo '${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" })}'`;
const SECRET = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
/** Its agent changes a file, adds one, and leaves another without a commit. */
const WORKS = "echo more >> AGENTS.md; echo page > page.md; commit 'Page'; echo rest > rest.md";

const CHANGED = "work iStack can't list, because its git settings were changed";

/** Has an agent that does this work there, to its end. */
async function run(script: string) {
  world = await cloudWorld({ script });
  await world.approve();
  await world.go();
}
const look = () => {
  mkdirSync(world.file("no-temp"), { recursive: true });
  return new Cleanups({ runner: world.engine().runner, temp: world.file("no-temp") }).look();
};
const copyOf = () => world.attempts()[0]?.worktree ?? "";
const kept = () => world.read((store) => store.keptCopies(KEY));
/**
 * What the user does in a copy: saves a file, and maybe also has git know them there, or commits it on a
 * branch of theirs. After those two, nobody can read the copy with git any more, so what it holds is only told as this.
 */
const TOUCHES = [
  ["a file", [], "1 changed or new file (by-hand.md)"],
  ["a file and git settings", [["config", "user.name", "Me"]], CHANGED],
  [
    "a commit of their own",
    [
      ...[
        ["config", "user.name", "Me"],
        ["config", "user.email", "me@example.com"],
      ],
      ...[
        ["switch", "-qc", "mine"],
        ["add", "by-hand.md"],
        ["commit", "-qm", "Mine"],
      ],
    ],
    CHANGED,
  ],
] as [string, string[][], string][];
function touch(copy: string, commands: string[][]) {
  writeFileSync(join(copy, "by-hand.md"), "mine\n");
  for (const args of commands) execFileSync("git", ["-C", copy, ...args]);
}
/** What is at the copies' places, by name. */
const copies = () => (existsSync(dirname(copyOf())) ? readdirSync(dirname(copyOf())) : []);

describe("the copy of a run in the cloud", SLOW, () => {
  it("goes by itself once its pull request has its work", async () => {
    await run(`${WORKS}; commit 'Rest'\n${ASKS}\n${DONE}`);
    expect(world.runs()).toHaveLength(1); // it ran there
    expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
    expect([copies(), kept()]).toEqual([[], []]);
  });

  it("goes by itself when its work is saved for the next try", async () => {
    await run(`${WORKS}\n${DONE}`);
    expect(world.attempts()).toMatchObject([{ outcome: "failed" }]);
    expect(world.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeDefined();
    expect([copies(), kept()]).toEqual([[], []]);
  });

  it("is asked about when its commits are only there, and for no file that is in one", async () => {
    const leaks = `echo ${SECRET} > notes.md; ${WORKS}`;
    await run(`${leaks}\n${ASKS}\n${DONE}`);
    expect(kept()).toMatchObject([{ attempt: 1, what: "2 commits", choice: null }]);
    writeFileSync(join(copyOf(), "by-hand.md"), "mine\n");
    const giveUp = async () => {
      const [{ print = "" } = {}] = kept();
      world.read((store) => store.answerCopy({ ...KEY, attempt: 1 }, print, "delete"));
      await look();
    };
    await giveUp();
    // That wasn't in what the user gave up.
    const what = "2 commits and 1 changed or new file (by-hand.md)";
    expect(kept()).toMatchObject([{ attempt: 1, what, choice: null }]);
    expect(copies()).toEqual([basename(copyOf())]);
    await giveUp();
    expect(copies()).toEqual([]);
  });

  it("stays with all that is kept of the run while that goes on, whichever engine looks", async () => {
    world = await cloudWorld({ plan: ["pr", "pr"] });
    await world.approve();
    expect(world.engineThat("shut down", "after", "/dispatches")).toBe(0);
    expect(world.attempts()).toMatchObject([{ ended_at: null }]);
    const all = () => [
      ...world.kept(),
      ...filesUnder(copyOf(), []),
      ...filesUnder(world.file("runs"), []),
    ];
    const before = all();
    expect(world.kept()).toHaveLength(1);
    expect(existsSync(copyOf())).toBe(true);
    await look();
    expect(all()).toEqual(before);
    // The next engine makes the copy anew, and what the first left of it goes.
    await world.recover();
    expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
    expect([copies(), world.kept()]).toEqual([[], []]);
  });

  it("goes when the engine that takes the run over finds all its work on GitHub", async () => {
    world = await cloudWorld({ plan: ["pr", "pr"] });
    await world.approve();
    expect(world.engineThat("killed", "before", "pr create")).toBe("SIGKILL");
    expect(copies()).toEqual([basename(copyOf())]);
    await world.recover();
    expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
    expect([copies(), await world.log(1)]).toEqual([[], expect.not.stringContaining("It is kept")]);
  });

  it.each(TOUCHES)(
    "is moved aside by the engine that takes the run over when someone put %s in it",
    async (_, commands, what) => {
      world = await cloudWorld({ plan: ["pr", "pr"] });
      await world.approve();
      expect(world.engineThat("killed", "after", "/zip")).toBe("SIGKILL");
      touch(copyOf(), commands);
      await world.recover();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      const [aside = "", ...more] = copies();
      expect([aside, more]).toEqual([expect.stringMatching(/^issue-7-1\.kept-/), []]);
      expect(readFileSync(join(dirname(copyOf()), aside, "by-hand.md"), "utf8")).toBe("mine\n");
      expect(await world.log(1)).toContain(`which holds ${what}. It is kept`);
    },
  );

  const mine = (name: string) => readFileSync(join(dirname(copyOf()), name, "by-hand.md"), "utf8");
  /** The first try's copy, moved out of the second's way, is all that is left, with what was put in it. */
  function keptAside() {
    const [aside = "", ...more] = copies();
    expect([aside, more]).toEqual([expect.stringMatching(/^issue-7-1\.kept-/), []]);
    expect(mine(aside)).toBe("mine\n");
  }

  it.each(TOUCHES)(
    "is kept with %s someone put in it when its job can't open what it was sent and the run moves to the Mac",
    async (_, commands) => {
      world = await cloudWorld({ plan: ["pr"] });
      writeFileSync(keyFile(world.hub), newKeys().privateKey);
      const copy = world.file(`work/${KEY.repo}/issue-7-1`);
      world.faults.before = async (args) => {
        if (isAsk(args)) touch(copy, commands);
      };
      await world.approve();
      await world.go();
      expect(world.attempts()).toEqual([]); // its claim was taken back
      expect(readFileSync(join(copy, "by-hand.md"), "utf8")).toBe("mine\n");
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      keptAside();
    },
  );

  it.each(TOUCHES)(
    "is kept with %s someone put in it when the engine that takes the run over moves it to the Mac, the old one's too",
    async (_, commands) => {
      world = await cloudWorld({ plan: ["pr"] });
      writeFileSync(keyFile(world.hub), newKeys().privateKey);
      await world.approve();
      expect(world.engineThat("killed", "after", "/dispatches")).toBe("SIGKILL");
      const copy = copyOf();
      // First in the one that is there, and then, as that is moved aside, in the one made anew.
      world.faults.before = async () => {
        if (existsSync(join(copy, "AGENTS.md")) && !existsSync(join(copy, "by-hand.md")))
          touch(copy, commands);
      };
      await world.recover();
      expect(world.attempts()).toEqual([]); // its claim was taken back
      const all = readdirSync(dirname(copy)).toSorted();
      expect(all).toEqual(["issue-7-1", expect.stringMatching(/^issue-7-1\.kept-/)]);
      for (const name of all)
        expect(readFileSync(join(dirname(copy), name, "by-hand.md"), "utf8")).toBe("mine\n");
    },
  );

  it.each(TOUCHES)(
    "is kept with %s someone put in it while GitHub was asked to start it, and turned that down",
    async (_, commands) => {
      world = await cloudWorld({ plan: ["pr"] });
      const copy = world.file(`work/${KEY.repo}/issue-7-1`);
      world.faults.before = async (args) => {
        if (!isAsk(args)) return;
        touch(copy, commands);
        throw ghFails("gh: Not Found (HTTP 404)");
      };
      await world.approve();
      await world.go(2);
      expect([world.runs().length, world.attempts()]).toMatchObject([0, [{ outcome: "pr" }]]);
      keptAside();
    },
  );

  it("goes when the run moves to the Mac and nobody put anything in it", async () => {
    world = await cloudWorld({ plan: ["pr"] });
    writeFileSync(keyFile(world.hub), newKeys().privateKey);
    await world.approve();
    await world.go();
    expect(world.attempts()).toEqual([]);
    expect(readdirSync(world.file(`work/${KEY.repo}`))).toEqual([]);
  });

  it.each(
    TOUCHES.flatMap(([touched, ...more]) => [
      [touched, "counted", "0.01", ...more] as const,
      [touched, "not counted yet", "0", ...more] as const,
    ]),
  )(
    "is asked about when someone put %s in it and the next engine can't read what was kept of the run (its cost %s)",
    async (_, _cost, usd, commands, what) => {
      world = await cloudWorld({ plan: ["pr"] });
      await world.approve();
      expect(world.engineThat("killed", "after", "/dispatches")).toBe("SIGKILL");
      sqlOn(world.file("conductor.db"), `UPDATE attempts SET usd = ${usd}`);
      touch(copyOf(), commands);
      writeFileSync(world.kept()[0] ?? "", "{");
      await world.recover();
      expect(world.attempts()).toMatchObject([{ outcome: "unstarted" }]);
      expect(copies()).toEqual([basename(copyOf())]);
      expect(mine(basename(copyOf()))).toBe("mine\n");
      expect(kept()).toMatchObject([{ what, choice: null }]);
    },
  );

  it("isn't in the way of older work at its path, also when the run ends up on the Mac", async () => {
    world = await cloudWorld({ plan: ["pr", "pr"] });
    const older = world.file(`work/${KEY.repo}/issue-7-1`);
    mkdirSync(older, { recursive: true });
    writeFileSync(join(older, "mine.md"), "mine\n");
    world.faults.before = async (args) => {
      if (isAsk(args)) throw ghFails("gh: Not Found (HTTP 404)");
    };
    await world.approve();
    await world.go(2);
    expect(world.runs()).toHaveLength(0);
    expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
    const [aside = "", ...more] = copies();
    expect([aside, more]).toEqual([expect.stringMatching(/^issue-7-1\.kept-/), []]);
    expect(readFileSync(join(dirname(older), aside, "mine.md"), "utf8")).toBe("mine\n");
  });
});
