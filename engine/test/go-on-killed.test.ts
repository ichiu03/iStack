// A run killed at any moment, its agent, its engine or both, loses nothing: the ticket's next run has its
// commits, its uncommitted files and its conversation. Real engines in processes of their own, killed for
// real, one of them right between two writes of its save.
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { COMMITS } from "../../test-support/cant-do-world.ts";
import { MARKER } from "../../test-support/fake-resuming-claude.ts";
import { freePort } from "../../test-support/helpers.ts";
import { type KilledWorld, killedWorld } from "../../test-support/killed-world.ts";

let x: KilledWorld;
afterEach(() => x.close());

/** Two commits, then a file each that is new, changed, deleted, renamed and made executable, none committed. */
const WORK = `echo one > one.txt; echo gone > gone.txt; echo moves > moves.txt; echo runs > runs.sh
${COMMITS}echo two > two.txt
${COMMITS}echo changed >> one.txt; rm gone.txt; mkdir -p deep/er; mv moves.txt deep/er/moved.txt; chmod +x runs.sh
printf 'a\\000b' > "deep/odd name é.bin"; : > empty.txt
`;
const wait = { timeout: 40_000, interval: 50 };

/** The first run at work, then killed as `how` says, and the state it left; ends with the second at work. */
async function killedAt(
  how: (engine: Awaited<ReturnType<KilledWorld["engine"]>>) => Promise<void>,
) {
  x = await killedWorld({ does: WORK, act: "hangs" }, { does: ":", act: "hangs" });
  const engine = await x.engine();
  await expect.poll(() => x.works(1), wait).toBe(true);
  const left = x.state(1);
  expect(left.commits.split("\n")).toHaveLength(3);
  expect(left.status.split("\n")).toHaveLength(7);
  await how(engine);
  await expect.poll(() => x.works(2), wait).toBe(true);
  return left;
}

/** The agent dies, and then its engine, right after git did what `pattern` says for the save of its work. */
const atStep =
  (pattern: string, then = async () => {}) =>
  async () => {
    await x.killAfter(pattern);
    await x.killAgent();
    await expect.poll(() => x.killed(), wait).toBe(true);
    await then();
    await x.engine();
  };

const SAVED = "refs/istack/saved/7-1";
/** The first look at what the clone still holds: right after the note, and before the clone goes. */
const NOTED = "init .*/[.]checking-";

describe("the next run goes on from where a run was killed", { timeout: 90_000 }, () => {
  it.each<[string, Parameters<typeof killedAt>[0]]>([
    ["its agent died", () => x.killAgent()],
    [
      "its engine died while it worked",
      async (engine) => {
        await x.kill(engine);
        await x.engine();
      },
    ],
    [
      "both died at once",
      async (engine) => {
        await Promise.all([x.kill(engine), x.killAgent()]);
        await x.engine();
      },
    ],
    ["the engine died as it read the commits", atStep("saving-7-1 .*refs/istack/incoming/7-1")],
    ["the engine died before the save had its name", atStep("saving-7-1 .*commit-tree")],
    ["the engine died with the save named and not yet noted", atStep(`${SAVED}:${SAVED}`)],
    ["the engine died with the save noted and the clone still there", atStep(NOTED)],
    [
      "the engine died with the save noted and the clone gone",
      atStep(NOTED, () => rm(x.attempts()[0]?.worktree as string, { recursive: true })),
    ],
    [
      "the note is there and the save it names isn't, but the clone is",
      atStep(NOTED, async () => void x.inMirror("update-ref", "-d", SAVED)),
    ],
  ])("when %s", async (_when, how) => {
    const left = await killedAt(how);
    expect(x.state(2)).toEqual(left);
    const [, second] = x.calls();
    expect(second?.args).toContain("--resume");
    expect(second?.before).toContain(MARKER);
    expect(second?.brief).toContain("It is back in your\n  clone as that run left it");
    expect(x.attempts().map(({ outcome }) => outcome)).toEqual([expect.any(String), "running"]);
    const saved = x.read((store) => store.savedBy({ repo: x.repo, number: 7, attempt: 1 }));
    expect(saved).toMatchObject({ lost: null, further: true });
    expect(x.read((store) => store.failedAttempts(x.repo, 7))).toBe(0);
  });
});

describe("two engines that find the same run left behind", { timeout: 90_000 }, () => {
  it.each([1, 2, 3])("save it once, and lose nothing of it: %i", async () => {
    const left = await killedAt(async (engine) => {
      await Promise.all([x.kill(engine), x.killAgent()]);
      await Promise.all([x.engine(), x.engine(await freePort())]);
    });
    expect(x.state(2)).toEqual(left);
    expect(x.attempts().map(({ outcome }) => outcome)).toEqual(["orphaned", "running"]);
    expect(x.log(1).match(/saved its work/g)).toHaveLength(1);
  });
});

describe("a run killed as it was being started on that work", { timeout: 90_000 }, () => {
  it.each([
    ["before its clone is there", "clone .*issue-7-2"],
    ["with the work half put back", "reset --quiet --hard"],
    ["with the work put back and the agent not started", "read-tree -m -u"],
  ])("leaves it to the next one as it was: %s", async (_when, pattern) => {
    x = await killedWorld({ does: WORK, act: "hangs" }, { does: ":", act: "hangs" });
    await x.engine();
    await expect.poll(() => x.works(1), wait).toBe(true);
    const left = x.state(1);
    await x.killAfter(pattern);
    await x.killAgent();
    await expect.poll(() => x.killed(), wait).toBe(true);
    await x.engine();
    await expect.poll(() => x.works(3, 2), wait).toBe(true);
    expect(x.state(3)).toEqual(left);
    expect(x.read((store) => store.failedAttempts(x.repo, 7))).toBe(0);
  });
});

describe("a run that keeps dying", { timeout: 180_000 }, () => {
  it("uses no try, keeps what each of them did, and waits for the user after the third time over", async () => {
    const does = (n: number) => `echo ${n} > committed-${n}.txt\n${COMMITS}echo ${n} >> loose.txt`;
    x = await killedWorld(
      ...[1, 2, 3, 4, 5].map((n) => ({ does: does(n), act: "hangs" as const })),
    );
    for (const n of [1, 2, 3, 4]) {
      const engine = await x.engine();
      await expect.poll(() => x.works(n), wait).toBe(true);
      await Promise.all([x.kill(engine), x.killAgent()]);
    }
    await x.engine();
    const state = () => x.read((store) => store.ticket(x.repo, 7)?.state);
    await expect.poll(state, wait).toBe("awaiting_approval");
    expect(x.attempts().map(({ outcome }) => outcome)).toEqual(Array(4).fill("orphaned"));
    expect(x.read((store) => store.failedAttempts(x.repo, 7))).toBe(0);
    await x.sayYes();
    await expect.poll(() => x.works(5), wait).toBe(true);
    const { commits, files } = x.state(5);
    expect(commits.match(/Its work/g)).toHaveLength(5); // each once
    const said = (path: string) =>
      Buffer.from(files[path]?.split(" ")[1] ?? "", "base64").toString();
    expect(said("loose.txt")).toBe("1\n2\n3\n4\n5\n");
    expect(Object.keys(files).filter((path) => path.startsWith("committed-"))).toHaveLength(5);
  });
});
