// Small pull requests of a run on GitHub's machines while its agent still works (cloud-saves.ts): each is
// opened, checked and landed by the rules of a run on this Mac, and none twice, whatever happens to the engine.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  type CloudHub,
  endRuns,
  hubRuns,
  killFile,
  lastRead,
  uploadsDir,
} from "../../test-support/cloud-github.ts";
import {
  failGit,
  going,
  goOn,
  isGoing,
  partThen,
  reaches,
  become as soon,
} from "../../test-support/going-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  pieceWorld,
  untilClosed,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { TASTE_FILE } from "../../test-support/taste-file.ts";
import { pickTaste } from "../src/conductor/taste.ts";

const OFTEN = { every: 0.2, soon: 0.1 };
const LONG = { timeout: 120_000 };
/** What it hands in goes by way of a save, an upload and a look first. */
const become = (w: PieceWorld, pieces: string[]) =>
  soon(w, pieces, 1, { timeout: 60_000, interval: 20 });

const hubs: CloudHub[] = [];
const hubOf = (w: PieceWorld) => {
  const hub = { dir: w.file("hub") } as CloudHub;
  hubs.push(hub);
  return hub;
};
/** The run's machine still works. */
const works = (w: PieceWorld) => {
  isGoing(w);
  expect(hubRuns(hubOf(w)).map(({ status }) => status)).toEqual(["in_progress"]);
};
/** Shell that waits as `until` does, and prints as it goes: a save with nothing new isn't sent. */
const talks = (name: string) =>
  `echo > "$here/at-${name}"
i=0; until [ -e "$here/${name}" ] || [ $i -ge 800 ]; do i=$((i + 1)); echo '{"type":"system"}'; sleep 0.05; done
`;
const COMMIT = "git add . && git -c user.name=w -c user.email=w@example.com commit -qm";
const kill = (w: PieceWorld) => writeFileSync(killFile(hubOf(w), 1001), "");
/** What the run has on GitHub of what it sent while it works. */
const uploads = (w: PieceWorld, run = 1001) => {
  const dir = uploadsDir(hubOf(w), run);
  const names = existsSync(dir) ? readdirSync(dir) : [];
  return names.filter((name) => !name.startsWith(".")).map((name) => join(dir, name));
};
/**
 * Waits until all the run has done by now was sent; answers that upload's id. The fourth to come has it: one may
 * have begun before, the next may be of a save made before, and the one after of a save that was being made.
 */
async function sent(w: PieceWorld, run = 1001): Promise<number> {
  const before = uploads(w, run);
  const came = new Set<string>();
  const four = () => {
    for (const name of uploads(w, run)) if (!before.includes(name)) came.add(name);
    return came.size;
  };
  await expect.poll(four, { timeout: 60_000, interval: 20 }).toBeGreaterThanOrEqual(4);
  return Math.max(...[...came].map((path) => Number.parseInt(basename(path), 10)));
}
/** The same, and until the engine has read that, and then one more: by then what came with it is taken in. */
async function sentAgain(w: PieceWorld): Promise<void> {
  const read = () => Number(lastRead(hubOf(w)));
  const wait = { timeout: 60_000, interval: 20 };
  await expect.poll(read, wait).toBeGreaterThanOrEqual(await sent(w));
  await expect.poll(read, wait).toBeGreaterThan(read());
}
const mirror = (w: PieceWorld) => ["-C", w.file(`mirrors/${KEY.repo}.git`)];
function isInMirror(w: PieceWorld, commit: string): boolean {
  return spawnSync("git", [...mirror(w), "cat-file", "-e", commit]).status === 0;
}
/** The files the run's saved work adds to what landed. */
const saved = (w: PieceWorld) => {
  const diff = ["diff", "--name-only", `refs/istack/pieces/7-1...refs/istack/saved/7-1`];
  return execFileSync("git", [...mirror(w), ...diff], { encoding: "utf8" })
    .trim()
    .split("\n");
};
const opened = (n: number) => `opens ${pieceOf(1, n)} into ${OWN}`;

afterEach(async () => {
  await closeWorlds();
  await Promise.all(hubs.splice(0).map(endRuns));
});

describe("a small pull request of a run in the cloud", LONG, () => {
  it("is opened, checked and landed while its job works, and the next one too", async () => {
    const w = await going(
      [`${partThen(1, "two")}${partThen(2, "three")}${part(3)}${WHOLE}`],
      "two",
      { cloud: OFTEN },
    );
    await become(w, ["1 landed"]);
    works(w);
    expect(w.subjects(OWN)).toEqual(["Part 1"]);
    await goOn(w, "two", "three");
    await become(w, ["1 landed", "2 landed"]);
    works(w);
    await goOn(w, "three");
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 204 }]);
    expect(w.github.writes).toEqual([1, 2, 3].map(opened).concat(`opens ${OWN} into main`));
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "Part 3", "The rest"]);
  });

  it("is taken once it is whole, and none after one that isn't", async () => {
    const half = `mv "$box/pieces/1.json" "$here/1"\nprintf '{"commit": "' > "$box/pieces/1.json"\n`;
    const whole = `mv "$here/1" "$box/pieces/1.json"\n`;
    const turn = `${part(1)}${half}${part(2)}${talks("whole")}${whole}${talks("end")}`;
    const w = await going([turn], "whole", { cloud: OFTEN });
    await sentAgain(w);
    await w.look();
    expect(w.pieces()).toEqual([]);
    await goOn(w, "whole", "end");
    await become(w, ["1 landed", "2 landed"]);
    works(w);
  });

  it("isn't taken while it is being written, though each time it could be read", async () => {
    const retitles = `sed "s/Title 1/Title $i/" "$here/1" > "$here/2" && cp "$here/2" "$box/pieces/1.json"`;
    const turn = `${part(1)}cp "$box/pieces/1.json" "$here/1"
${talks("enough").replace("; sleep", `; ${retitles}; sleep`)}${talks("end")}`;
    const w = await going([turn], "enough", { cloud: OFTEN });
    await sentAgain(w);
    await w.look();
    expect(w.pieces()).toEqual([]);
    await goOn(w, "enough", "end");
    await become(w, ["1 landed"]);
    works(w);
  });

  it("handed in after a no, which its run can't be told of, waits for the next run, which hears why", async () => {
    const turn = `${part(1)}${talks("two")}${part(2)}${talks("end")}`;
    const w = await going([turn, ALL_IN], "two", {
      ...{ cloud: OFTEN, answers: { "Title 1": "fix" } },
    });
    await become(w, ["1 no"]);
    await goOn(w, "two", "end");
    await sentAgain(w);
    await w.look(3);
    works(w);
    await goOn(w, "end");
    await w.settle();
    expect(w.pieces()).toEqual(["1 no", "2 stopped"]);
    expect(w.github.writes).toEqual([opened(1), "closes #201"]);
    expect(w.seen).toHaveLength(1);
    w.pass(60 * 60_000);
    await w.go();
    expect(w.brief(2)).toContain('- 1, "Title 1", got a no.');
    expect(w.brief(2)).toContain("It is wrong");
  });

  it("goes nowhere when it holds what looks like a password, and no more does its commit", async () => {
    const text = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
    const kept = `git rev-parse HEAD > "$here/bad"\n`;
    const w = await going([`${part(1, { text })}${kept}${talks("end")}`], "end", { cloud: OFTEN });
    await sentAgain(w);
    await w.look(3);
    expect(w.pieces()).toEqual([]);
    expect(w.github.writes).toEqual([]);
    expect(isInMirror(w, readFileSync(w.file("bad"), "utf8").trim())).toBe(false);
    works(w);
  });
});

describe("a job that is killed by force", LONG, () => {
  const LEFT = `${part(1)}echo 'More' > more.md\n${COMMIT} 'More'\necho 'Half done' > half.md\n`;

  it.each(["cloud", "Mac"])(
    "leaves its commits, uncommitted files and small part, and the next run on the %s goes on from there",
    async (where) => {
      const next = `git show saved-work:half.md > "$here/next-half"\ngit show saved-work:more.md > "$here/next-more"\n`;
      const w = await going([`${LEFT}${talks("never")}`, `${next}${ALL_IN}`], "never", {
        cloud: OFTEN,
      });
      await become(w, ["1 landed"]);
      await sentAgain(w);
      if (where === "Mac") writeFileSync(w.file("settings"), "cloud=off\n");
      kill(w);
      await w.engine.runner.idle();
      expect(w.attempts()).toMatchObject([
        { outcome: expect.stringMatching(/^(outside|waiting)$/), reason: expect.any(String) },
      ]);
      w.pass(60 * 60_000);
      await w.settle();
      await w.go();
      expect(readFileSync(w.file("next-half"), "utf8")).toBe("Half done\n");
      expect(readFileSync(w.file("next-more"), "utf8")).toBe("More\n");
      expect(hubRuns(hubOf(w))).toHaveLength(where === "cloud" ? 2 : 1);
      expect(w.github.writes.filter((one) => one === opened(1))).toHaveLength(1);
    },
  );

  it("in the middle of an upload has the one before it still", async () => {
    const w = await going([`${LEFT}${talks("never")}`], "never", { cloud: OFTEN });
    await become(w, ["1 landed"]);
    writeFileSync(w.file("hub/upload-stuck"), "");
    await expect.poll(() => w.exists("hub/upload-stuck-now"), { timeout: 15_000 }).toBe(true);
    kill(w);
    await w.engine.runner.idle();
    expect(saved(w)).toEqual(["half.md", "more.md"]);
  });

  it("and leaves nothing to fetch at its end has what the engine saved on the way", async () => {
    const w = await going([`${LEFT}${talks("never")}`], "never", { cloud: OFTEN });
    await become(w, ["1 landed"]);
    await sentAgain(w);
    expect((await w.engine.runner.saveNow(KEY))?.saved).toBeTruthy(); // as it does every five minutes
    writeFileSync(w.file("hub/upload-stuck"), "");
    kill(w);
    for (const file of uploads(w)) rmSync(file);
    await w.engine.runner.idle();
    expect(w.attempts()[0]?.reason).toContain("couldn't be fetched from GitHub");
    expect(saved(w)).toEqual(["half.md", "more.md"]);
  });

  it("before anything of it was sent says that nothing came back", async () => {
    const w = await going([`${LEFT}${talks("never")}`], "never", {
      cloud: { every: 60, soon: 60 },
    });
    await expect.poll(() => uploads(w), { timeout: 15_000 }).toHaveLength(1);
    for (const file of uploads(w)) rmSync(file);
    kill(w);
    await w.engine.runner.idle();
    expect(w.attempts()[0]?.reason).toContain("its work couldn't be fetched from GitHub");
  });
});

describe("what a job at work has done, saved here", LONG, () => {
  const more = `echo 'More' > more.md\n${COMMIT} 'More'\n`;
  const secret = `echo 'token = ghp_${"b".repeat(36)}' > leak.txt\n`;
  const wait = { timeout: 30_000, interval: 50 };
  /** Has it saved, as it is every five minutes; answers whether anything of it is. */
  const saves = async (w: PieceWorld) => !!(await w.engine.runner.saveNow(KEY))?.saved;
  const log = (w: PieceWorld) => readFileSync(w.attempts()[0]?.log ?? "", "utf8");

  /** Which of its files are in the saved work. */
  const kept = (w: PieceWorld) => {
    const list = ["ls-tree", "--name-only", "refs/istack/saved/7-1", "more.md", "leak.txt"];
    return execFileSync("git", [...mirror(w), ...list], { encoding: "utf8" })
      .trim()
      .split("\n");
  };

  it.each([
    ["it failed", more, "refs/istack/saved/7-1", 1, "couldn't save its work while it goes on"],
    [
      "its commits alone couldn't be read, which the log says and not what is wrong with the rest",
      ...[
        `${more}${secret}`,
        "saving-7-1.* index-pack",
        2,
        "it sent while it works: .*index-pack failed",
      ],
    ],
  ] as [string, string, string, number, string][])(
    "is tried again, though the agent did nothing since, when %s",
    async (_, turn, call, from, why) => {
      const w = await going([`${turn}${talks("never")}`], "never", { cloud: OFTEN });
      await sentAgain(w);
      const letGo = failGit(w, call, from);
      expect(await saves(w)).toBe(false);
      expect(log(w)).toMatch(new RegExp(why));
      letGo();
      await expect.poll(() => saves(w), wait).toBe(true);
      expect(kept(w)).toEqual(["more.md"]);
    },
  );

  it("is said once in the run's log when none of it may be saved, and why", async () => {
    const turn = `${secret}${COMMIT} 'Leak'\n${talks("never")}`;
    const w = await going([turn], "never", { cloud: OFTEN });
    await sentAgain(w);
    for (let i = 0; i < 2; i += 1) {
      expect(await saves(w)).toBe(false);
      await sentAgain(w);
    }
    expect(log(w).match(/couldn't save what it sent while it works: .*leak\.txt/g)).toHaveLength(1);
  });

  it("is its commits alone when a file it hadn't committed is refused", async () => {
    const w = await going([`${more}${secret}${talks("never")}`], "never", { cloud: OFTEN });
    await sentAgain(w);
    expect(await saves(w)).toBe(true);
    expect(kept(w)).toEqual(["more.md"]);
    kill(w);
    await w.engine.runner.idle();
    expect(kept(w)).toEqual(["more.md"]);
  });
});

it("a run in the cloud that changes a pull request hands in no small one, at work or at its end", async () => {
  const taste = `printf '%s' '${TASTE_FILE.replaceAll("'", "'\\''")}' > "$box/taste.json"\n`;
  const fix = `${part(2)}${talks("end")}${ALL_IN}`;
  const w = await pieceWorld([`${WHOLE}${taste}`, fix], { cloud: OFTEN, partsMs: 20 });
  await w.go();
  await w.settle();
  w.read((store) => pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, w.clock.now));
  untilClosed(w);
  const before = lastRead(hubOf(w));
  w.pass(60 * 60_000);
  await w.engine.starts.poll();
  await w.engine.starts.idle();
  await reaches(w, "end");
  expect(w.attempts()[1]).toMatchObject({ outcome: "running", fix_pr: expect.any(Number) });
  // Its part is on GitHub, and the engine has had many looks at it by now: it asks for none of it.
  await sent(w, 1002);
  expect(lastRead(hubOf(w))).toBe(before);
  await w.look();
  expect(w.pieces(2)).toEqual([]);
  await goOn(w, "end");
  expect(w.pieces(2)).toEqual([]);
  expect(w.github.prs).toHaveLength(1);
}, 120_000);

describe("an engine killed while a job works", LONG, () => {
  it.each([
    ["had a save's commits apart", "git .*saving-7-1.* index-pack"],
    ["brought a part into the mirror", "git .*fetch .*pieces/7-1:refs/istack/pieces/7-1"],
    ["pushed a part", "git .*push .*/piece/1-1"],
    ["opened its pull request", "gh pr create --base"],
    ["was having it checked", "review"],
    ["landed it", `git .*lease=refs/heads/${OWN}:[0-9a-f]`],
  ])("after it %s: the next one lands each part once, with the job still at it", async (_, at) => {
    const w = await pieceWorld([`${part(1)}${partThen(2, "end")}${ALL_IN}`], {
      ...{ cloud: OFTEN, partsMs: 20 },
    });
    untilClosed(w);
    w.pass(60_000);
    expect(await w.other(at, true)).toBe(true);
    works(w);
    expect(await w.engine.runner.recover()).toBe(1);
    await become(w, ["1 landed", "2 landed"]);
    works(w);
    await goOn(w, "end");
    await w.settle();
    expect(w.state()).toBe("in_review");
    const prs = w.github.prs.map(({ head, state }) => `${head} ${state}`);
    expect(prs).toEqual([`${pieceOf(1, 1)} MERGED`, `${pieceOf(1, 2)} MERGED`, `${OWN} OPEN`]);
    expect(w.subjects(OWN).slice(0, 2)).toEqual(["Part 1", "Part 2"]);
  });
});
