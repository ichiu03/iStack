// A finished PR that clashes with what has merged since is settled by its own agent, in the same PR: as
// one of its tries, one ticket at a time, and never with a rewritten branch. One that is only behind
// starts no run, and one the user has commits on waits for them.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { COMMITS, ends, KEY } from "../../test-support/cant-do-world.ts";
import {
  CHANGES,
  type ClashWorld,
  clashWorld,
  GOES_ON,
  HALF,
  LEAVES_IT,
  SETTLES,
  SHARED,
} from "../../test-support/clash-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, switchReviews } from "../../test-support/review-world.ts";
import { TASTE_FILE } from "../../test-support/taste-file.ts";
import type { Ticket, TicketState } from "../src/api.ts";
import { settles } from "../src/conductor/clash-turns.ts";
import { pickTaste } from "../src/conductor/taste.ts";
import type { WatchRow } from "../src/conductor/undo-rows.ts";
import { toReview } from "../src/conductor/verdict.ts";

let w: ClashWorld;
afterEach(() => w?.close());

const CLASHES = /clashes with what has merged since: 1 file/;
/** The commits a branch had are all still there: nothing was rebased or forced. */
const holds = (ticket: number, commit: string, of = "main") =>
  w.github.of(ticket).git("merge-base", commit, of) === commit;

const someones = (what: string) => `one\ntwo of ${what}\nthree\n`;

/** Ticket 7's PR finished, and then someone else's change of the same line merged. */
async function clashing(acts: Record<string, string>) {
  w = await clashWorld(acts, [7]);
  await w.finish(7);
  await w.reviews.poll();
  await w.reviews.idle();
  expect(w.seen).toHaveLength(1);
  await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
  return w.github.of(7).head;
}

describe("a finished PR that clashes with what merged since", { timeout: 60_000 }, () => {
  it("is settled by its agent in the same PR, checked and reviewed again, and merges", async () => {
    const before = await clashing({ "7/2": SETTLES });
    await w.look();
    expect(w.state(7)).toBe("approved");
    expect((await w.shown(7))?.again?.why).toMatch(CLASHES);
    await w.look();
    expect(w.runs(7)).toEqual([
      ["pr", null],
      ["pr", 107],
    ]);
    const [first, second] = w.attempts(7);
    expect(second).toMatchObject({
      agent: first?.agent,
      model: first?.model,
      branch: first?.branch,
    });
    expect(w.tries(7)).toBe(0); // others' merge is no failure of its work
    expect(w.seen.map(({ pr }) => pr.head)).toEqual([before, w.github.of(7).head]);
    await w.look();
    expect(w.state(7)).toBe("merged");
    expect(w.onMain(SHARED)).toBe("one\ntwo of 7\ntwo of someone\nthree");
    expect(holds(7, before)).toBe(true);
    const brief = w.brief(7, 2) ?? "";
    expect(brief).toMatch(/> shared\.md\n> Changed on main by PR #55\./);
    expect(brief).toMatch(/pull request, #107/);
  });

  it("goes on with what a try that didn't hand it in had settled", async () => {
    await clashing({ "7/2": HALF, "7/3": GOES_ON });
    await w.looks(4);
    expect(w.runs(7)).toEqual([
      ["pr", null],
      ["failed", 107],
      ["pr", 107],
    ]);
    expect(w.tries(7)).toBe(1); // a run that came to nothing is one of its two
    expect(w.state(7)).toBe("merged");
    expect(w.onMain(SHARED)).toBe("one\ntwo of 7\ntwo of someone\nthree");
    expect(w.brief(7, 3)).toContain("`git diff newest-base...saved-work`");
  });

  /** What is asked about of the copy its second run left, and whether that is still there. */
  const leftOf = () => {
    const kept = w.read((store) => store.keptCopies({ repo: FAKE_REPO, number: 7 }));
    const copy = w.attempts(7)[1]?.worktree as string;
    return [w.runs(7)[1]?.[0], kept.map(({ what }) => what), existsSync(copy)];
  };

  it.each([
    ["was cut off with it half settled", HALF],
    ["was cut off with it half settled, and staged", HALF.replace(ends(), `git add -A\n${ends()}`)],
    ["was cut off with a new file too", `echo more > new.md\n${ends()}`],
    ["was cut off as it changed a file that didn't clash", `echo more >> theirs.md\n${ends()}`],
    ["did nothing", ends()],
    ["settled it, and didn't hand it in", HALF.replace(ends(), COMMITS + ends())],
  ])("leaves a copy that goes unasked, as any other run's, when its agent %s", async (_, act) => {
    await clashing({ "7/2": act });
    await w.push("theirs.md", "one\n", "Say more (#56)");
    await w.looks(2);
    expect(leftOf()).toEqual(["failed", [], false]);
  });

  const AS = "git -c user.name=w -c user.email=w@example.com";
  const merges = "git merge --abort\ngit checkout -q -b own HEAD~1\necho own > own.md\n";
  it.each([
    [
      "staged words that its files don't have any more",
      `echo mine > ${SHARED}\ngit add ${SHARED}\necho other > ${SHARED}\n${ends()}`,
      `1 changed or new file (${SHARED}) and an unfinished merge`,
    ],
    [
      "put words of its own among those that clash in git's index, and left its files",
      `mine=$(echo mine | git hash-object -w --stdin)
printf "100644 $mine 2\\t${SHARED}\\n" | git update-index --index-info\n${ends()}`,
      `1 changed or new file (${SHARED})`,
    ],
    [
      "began another merge instead",
      `${merges}${COMMITS}git checkout -q -\n${AS} merge -q --no-ff --no-commit own\n${ends()}`,
      "1 commit, 1 changed or new file (own.md) and an unfinished merge",
    ],
  ])("leaves a copy that is asked about when its agent %s", async (_, act, what) => {
    await clashing({ "7/2": act });
    await w.looks(2);
    expect(leftOf()).toEqual(["failed", [what], true]);
  });

  it("names a file git left no markers in, and takes it as it was left only with a reason", async () => {
    const picture = (what: string) => `\u0000${what}`;
    const draws = `printf '\\000ours' > a.png\n${LEAVES_IT}`;
    const why = `echo 'Kept a.png: ours is the newer picture' >> "$box/pr-body.md"\n`;
    w = await clashWorld(
      { "7/1": draws, "7/2": LEAVES_IT, "7/3": LEAVES_IT.replace(ends(), why + ends()) },
      [7],
      {
        "a.png": picture("one"),
      },
    );
    await w.finish(7);
    await w.push("a.png", picture("theirs"), "A better picture (#55)");
    await w.looks(3);
    expect(w.brief(7, 2)).toMatch(/> a\.png\n> Changed on main by PR #55\. It has no markers: /);
    expect(w.brief(7, 2)).toContain("`Kept <file>: <why>`");
    expect(w.runs(7)).toHaveLength(3);
    expect(w.attempts(7)[1]?.reason).toMatch(/a\.png is as the merge left it, and its PR doesn't/);
    await w.looks(2);
    expect(w.runs(7).at(-1)).toEqual(["pr", 107]);
    expect(w.onMain("a.png")).toBe(picture("ours"));
  });

  it("comes to the user after its agent couldn't settle it twice", async () => {
    const before = await clashing({ "7/2": LEAVES_IT, "7/3": LEAVES_IT });
    await w.looks(6);
    expect(w.runs(7)).toEqual([
      ["pr", null],
      ["failed", 107],
      ["failed", 107],
      ["looked", 107],
    ]);
    expect(w.state(7)).toBe("needs_user");
    expect((await w.shown(7))?.last_look?.tries).toEqual(
      Array(2).fill(
        expect.stringMatching(/^It didn't settle what clashes with the changes merged since\./),
      ),
    );
    expect(w.github.of(7).head).toBe(before); // nothing half settled is on GitHub
  });

  it("is the user's to update once its agent couldn't, and says so", async () => {
    await clashing({ "7/2": LEAVES_IT, "7/3": LEAVES_IT });
    await w.looks(6);
    const [one] = (await w.report()).waiting;
    expect(one).toMatchObject({
      ...{ number: 7, for: "stopped" },
      todo: "Settle its conflicts on GitHub, then ask for another review.",
      recommended: {
        pick: "Update its branch on GitHub.",
        why: expect.stringMatching(/^Its agent couldn't settle its conflicts/),
      },
    });
  });

  it("waits for the user when it holds commits of their own", async () => {
    await clashing({ "7/2": SETTLES });
    await w.push("mine.md", "the user's own\n", "Mine", w.github.of(7).branch);
    await w.looks(3);
    expect(w.runs(7)).toEqual([["pr", null]]);
    const { state, yes_again } = (await w.shown(7)) ?? {};
    expect([state, yes_again]).toEqual([
      "awaiting_approval",
      expect.stringMatching(/holds commits iStack didn't put there/),
    ]);
    expect(w.tries(7)).toBe(0);
  });

  it("goes back to review with no run when the clash is gone before one starts", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    expect(w.state(7)).toBe("approved");
    await w.push(SHARED, "one\ntwo\nthree\n", "Take it back");
    await w.looks(3); // it is checked again, on what main is now, before it goes in
    expect(w.runs(7)).toHaveLength(1);
    expect(w.state(7)).toBe("merged");
    // No agent had judged that commit wrong, so one is enough: nobody's word stands against another's.
    expect(w.read((store) => store.latestReview(FAKE_REPO, 7))).toMatchObject({ verdict: "ship" });
    expect(w.read((store) => store.failedHeads(FAKE_REPO, 7, "main"))).toEqual([]);
    expect(w.seen.every(({ angle }) => angle === undefined)).toBe(true);
  });
});

describe("the clash of a finished PR", { timeout: 60_000 }, () => {
  const again = async () => {
    const { state, yes_again } = (await w.shown(7)) ?? {};
    return [state, yes_again];
  };

  const said = () =>
    w.github.of(7).comments.filter(({ body }) => body.includes("1 file clashes")).length;

  it.each([
    [
      "is high risk",
      "mkdir -p engine/src && echo x > engine/src/settings.ts",
      /settings\.ts, which is high risk/,
    ],
    ["changes a test", "echo changed > test/old.test.ts", /changes .*test/],
  ])("waits for the user when the PR %s", async (_name, act, why) => {
    w = await clashWorld({ "7/1": `${act}\n${CHANGES}`, "7/2": SETTLES }, [7], {
      "test/old.test.ts": "old\n",
    });
    await w.finish(7);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.look(); // not first approved, and then held as its run would start
    expect(await again()).toEqual(["awaiting_approval", expect.stringMatching(why)]);
    await w.looks(2);
    expect(w.runs(7)).toHaveLength(1);
  });

  it("is settled on the user's yes with no plan first, and still merges only by the user", async () => {
    const act = `mkdir -p engine/src && echo x > engine/src/settings.ts\n${CHANGES}`;
    w = await clashWorld({ "7/1": act, "7/2": SETTLES }, [7]);
    await w.finish(7);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.look();
    expect(w.read((store) => store.raisedRisk(FAKE_REPO, 7))).toMatch(/settings\.ts/);
    await w.finish(7); // says yes
    expect(w.runs(7)).toEqual([
      ["pr", null],
      ["pr", 107],
    ]);
    await w.looks(3);
    expect([w.state(7), w.runs(7).length]).toEqual(["in_review", 2]);
  });

  it("comes after an answer the user picked, which is no clash", async () => {
    const asks = `cat > "$box/taste.json" <<'EOF'\n${TASTE_FILE}\nEOF\n${CHANGES}`;
    const picked = `echo picked > picked.md\n${LEAVES_IT}`;
    w = await clashWorld({ "7/1": asks, "7/2": SETTLES, "7/3": picked, "7/4": SETTLES }, [7]);
    await w.finish(7);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.look();
    expect(w.read((store) => settles(store, KEY))).toBe(true);
    await w.run();
    expect([w.state(7), w.runs(7).length]).toEqual(["in_review", 2]);
    w.read((store) => {
      pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, w.clock.now);
      expect(settles(store, KEY)).toBe(false);
    });
    await w.push(SHARED, someones("someone else"), "Say it another way (#56)");
    await w.look();
    expect(w.brief(7, 3)).toMatch(/The change this run makes/);
    expect(w.brief(7, 3)).not.toMatch(/The clash this run settles/);
    await w.looks(3);
    expect(w.brief(7, 4)).toMatch(/The clash this run settles/);
    expect(w.state(7)).toBe("merged");
    expect(w.onMain("picked.md")).toBe("picked");
  });

  it("waits for the user when the PR became theirs to settle just before the run", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    expect(w.state(7)).toBe("approved");
    w.github.of(7).pr.body += "\nOne-way door: it deletes the old records.\n";
    await w.look();
    expect(await again()).toEqual(["awaiting_approval", expect.stringMatching(/can't be undone/)]);
    expect(w.runs(7)).toHaveLength(1);
  });

  it("has the checks on the newest main counted anew once it is settled", async () => {
    const before = await clashing({ "7/2": SETTLES });
    const tip = w.github.of(7).git("merge-base", "main", before);
    w.read((store) => {
      const at = w.clock.now.toISOString();
      const kept = { repo: FAKE_REPO, number: 7, pr: 107, attempt: 1, at };
      const heads = [before, "1".repeat(40), "2".repeat(40)];
      for (const head of heads) store.keepRetest({ ...kept, head, tip, why: "main gained more" });
    });
    await w.look();
    await w.run();
    expect(w.runs(7)).toHaveLength(2);
    await w.push("setup.js", "// reaches everything\n", "Set it up (#56)");
    await w.look();
    expect(w.updates()).toEqual([107]);
    await w.looks(2);
    expect(w.state(7)).toBe("merged");
  });

  it("starts no run until GitHub has worked out whether it is still there", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    w.github.unsure.add(107);
    await w.look();
    expect(w.runs(7)).toHaveLength(1);
    expect((await w.shown(7))?.start?.why).toMatch(/still working out whether PR #107 clashes/);
    w.github.unsure.clear();
    await w.look();
    expect(w.runs(7)).toHaveLength(2);
  });

  const pause = () =>
    w.read((store) =>
      store.pauseReviews(FAKE_REPO, "a login was refused", w.clock.now.toISOString()),
    );
  const switchOff = async () => {
    const registry = w.file("agents.yaml");
    await writeFile(registry, switchReviews(await readFile(registry, "utf8"), false));
  };

  it("is left to the user when reviews are paused as it is looked at", async () => {
    await clashing({ "7/2": SETTLES });
    w.github.of(7).fail = (args) => {
      if (args.at(-1)?.includes("pulls/107/files")) pause();
    };
    await w.looks(3);
    expect([w.state(7), w.runs(7), said()]).toEqual(["in_review", [["pr", null]], 0]);
  });

  it.each([
    ["off", "before"],
    ["off", "after"],
    ["paused", "before"],
    ["paused", "after"],
  ])("is the user's while reviews are %s, %s its first review", async (how, when) => {
    w = await clashWorld({ "7/2": SETTLES }, [7]);
    const off = async () => (how === "off" ? switchOff() : pause());
    await w.finish(7);
    if (when === "before") w.github.of(7).ci = "pending";
    else await w.reviews.poll();
    await w.reviews.idle();
    await off();
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.looks(3);
    expect([w.state(7), w.runs(7), said()]).toEqual(["in_review", [["pr", null]], 0]);
    if (when === "before") expect(w.waits(7)).toMatch(/the PR has conflicts/);
  });

  it("still starts, as any fix does, when reviews are paused once it had been taken on", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    expect(w.state(7)).toBe("approved");
    pause();
    await w.run();
    expect(w.runs(7)).toHaveLength(2);
    await w.looks(2);
    expect([w.state(7), w.seen.length]).toEqual(["in_review", 1]); // checked again once they go on
  });

  it("is the user's when only GitHub still finds it, ten minutes on", async () => {
    const union = { ".gitattributes": `${SHARED} merge=union\n` };
    w = await clashWorld({ "7/2": SETTLES }, [7], union);
    await w.finish(7);
    await w.reviews.poll();
    await w.reviews.idle();
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    const reported = async () => {
      const { ready, waiting } = await w.report();
      return [ready.length, waiting.map((one) => [one.for, one.recommended.pick])];
    };
    await w.look();
    expect(await reported()).toEqual([1, []]);
    w.clock.now = new Date(w.clock.now.getTime() + 60_000);
    await w.reviews.poll();
    expect(await reported()).toEqual([1, []]);
    await w.look();
    expect([w.state(7), w.runs(7).length]).toEqual(["in_review", 1]);
    // Meanwhile it can't have the turn to go in, which would hold up all others.
    const row = w.read((store) => store.merge(FAKE_REPO, 107));
    expect(row).toMatchObject({ held: true, ready: false });
    const yours = [0, [["clash", "Update its branch on GitHub."]]];
    expect(await reported()).toEqual(yours);
    // Another commit on main is another chance for it.
    await w.push("other.md", "one\n", "Say more (#56)");
    await w.look();
    expect(await reported()).toEqual([1, []]);
    await w.look();
    expect(await reported()).toEqual(yours);
  });

  it("goes to the user once it has come back more than three times", async () => {
    const acts = Object.fromEntries([2, 3, 4, 5].map((attempt) => [`7/${attempt}`, SETTLES]));
    await clashing(acts);
    await writeFile(w.file("settings"), "daily_limit=off\nauto_merge=off\n");
    for (const nth of [1, 2, 3]) {
      await w.looks(2);
      expect([w.state(7), w.runs(7).length]).toEqual(["in_review", 1 + nth]);
      await w.push(SHARED, someones(`someone, ${nth}`), "Say it another way");
    }
    await w.looks(2);
    expect(await again()).toEqual([
      "awaiting_approval",
      expect.stringMatching(/clashed with what others merged, 4 times/),
    ]);
    expect(w.runs(7)).toHaveLength(4);
  });

  it("is looked for only once a review that found problems has had its agent told of them", async () => {
    w = await clashWorld({}, [7], {}, [answer("fix", ["major"])]);
    await w.finish(7);
    await w.checks();
    // The review stands on the PR's commit, with the ticket still in review.
    w.read((store) => toReview(store, KEY, w.clock.now));
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.checks();
    expect([w.state(7), said()]).toEqual(["approved", 0]);
    await w.run();
    expect(w.brief(7, 2)).toMatch(/A review asked for fixes\..*Problem 1/s);
    expect(w.brief(7, 2)).not.toContain("The clash this run settles");
  });

  it("is said on the PR only once iStack has taken it on", async () => {
    await clashing({ "7/2": SETTLES });
    // The ticket moves on while GitHub is asked about the PR.
    w.github.of(7).fail = (args) => {
      if (!args.at(-1)?.includes("pulls/107/files")) return;
      w.read((store) => store.setState(FAKE_REPO, 7, "needs_user", w.clock.now));
    };
    await w.reviews.poll();
    await w.reviews.idle();
    expect([w.state(7), said()]).toEqual(["needs_user", 0]);
  });

  it.each([
    ["", ""],
    [", also where its path looks like a mention", "app/@modal/"],
  ])(
    "tells the user, the reviewer and the pull request what its agent handed in as it was left%s",
    async (_name, folder) => {
      const file = `${folder}pic.bin`;
      const why = `printf '\\nKept ${file}: ours is newer than theirs\\n' >> "$here/pr-body-7.md"\n`;
      const acts = {
        "7/1": `printf '\\0ours' > ${file}\n${LEAVES_IT}`,
        "7/2": `${why}${LEAVES_IT}`,
        "7/3": LEAVES_IT,
      };
      w = await clashWorld(acts, [7], { [file]: "\0one" });
      await w.finish(7);
      await w.push(file, "\0theirs", "Draw it better (#55)");
      await writeFile(w.file("settings"), "daily_limit=off\nauto_merge=off\n");
      await w.looks(4);
      const told = 'Its agent says why: "ours is newer than theirs"';
      expect(w.seen.at(-1)?.pr.settled).toEqual([expect.stringContaining(told)]);
      const notes = (await w.shown(7))?.run?.review?.notes;
      expect(notes).toContainEqual(
        expect.stringMatching(new RegExp(`^${folder}pic\\.bin was handed in as the merge left it`)),
      );
      expect(notes?.join()).toContain(told);
      expect(w.github.of(7).comments.at(-1)?.body).toMatch(
        /pic\\\.bin was handed in as the merge left it/,
      );
      // The same words again are no reason for the next time.
      await w.push(file, "\0theirs again", "Draw it again (#56)");
      await w.looks(2);
      expect(w.runs(7).at(-1)).toEqual(["failed", 107]);
      expect(w.attempts(7).at(-1)?.reason).toContain(
        `${file} is as the merge left it, and its PR doesn't say why`,
      );
    },
  );

  it("is told to the reviewer of the PR that settled it, with the files, and to no other", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    expect(said()).toBe(1); // until the next review says otherwise
    await w.look();
    const files = w.seen.map(({ pr }) => pr.settled);
    expect(files).toEqual([undefined, [`${SHARED}: Changed on main by PR #55.`]]);
  });
});

describe("a clash while main is broken", { timeout: 60_000 }, () => {
  const FIRST = /main has to pass its checks first/;
  const NINE = { repo: FAKE_REPO, number: 9, pr: 109 };
  const watched = (change: Partial<WatchRow>) =>
    w.read((store) => {
      const row = store.mainWatch(FAKE_REPO, NINE.pr);
      if (!row) throw new Error("not watched");
      store.putWatch({ ...row, ...change });
    });
  /** iStack merged ticket 9's PR, since which main fails its checks. */
  const breaks = () => {
    w.read((store) => {
      seedInReview(store, FAKE_REPO, w.w.dir, NINE.number, "Before it");
      store.watchMerge(NINE, w.clock.now);
      store.setState(FAKE_REPO, NINE.number, "merged", w.clock.now);
    });
    watched({ state: "broke", red: true });
  };
  const passes = () => watched({ state: "returned", red: false });

  it("isn't settled until main passes again", async () => {
    await clashing({ "7/2": SETTLES });
    breaks();
    await w.looks(2);
    expect([w.state(7), w.runs(7).length]).toEqual(["in_review", 1]);
    expect(w.waits(7)).toMatch(FIRST);
    const { ready } = await w.report();
    expect(ready[0]?.next).toMatch(/its agent settles that next.*main has to pass its checks/);
    passes();
    await w.looks(3);
    expect(w.state(7)).toBe("merged");
  });

  it("starts no run when main broke once it had been taken on", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    expect(w.state(7)).toBe("approved");
    breaks();
    await w.looks(2);
    expect(w.runs(7)).toHaveLength(1);
    expect((await w.shown(7))?.start?.why).toMatch(FIRST);
  });

  it("isn't merged when main broke after it was settled", async () => {
    await clashing({ "7/2": SETTLES });
    await w.look();
    await w.run();
    expect(w.runs(7)).toHaveLength(2);
    breaks();
    await w.looks(3);
    expect(w.state(7)).toBe("in_review");
    expect(w.seen).toHaveLength(2);
    passes();
    await w.looks(2);
    expect(w.state(7)).toBe("merged");
  });
});

describe("PRs that would redo each other's work", { timeout: 60_000 }, () => {
  it("are settled one at a time, the oldest first, once the one before has merged", async () => {
    w = await clashWorld({ "7/2": SETTLES, "8/2": SETTLES });
    await w.finish(7, 8);
    await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
    const going: number[] = [];
    const said = new Set<string | null>();
    for (let i = 0; i < 12 && w.state(8) !== "merged"; i++) {
      await w.look();
      const now = [7, 8].filter((one) => ["approved", "running"].includes(w.state(one) ?? ""));
      expect(now.length).toBeLessThan(2);
      if (w.state(8) === "approved") expect(w.state(7)).toBe("merged");
      going.push(...now);
      said.add(w.waits(8));
    }
    expect([w.state(7), w.state(8)]).toEqual(["merged", "merged"]);
    expect([w.runs(7), w.runs(8)]).toEqual([
      [
        ["pr", null],
        ["pr", 107],
      ],
      [
        ["pr", null],
        ["pr", 108],
      ],
    ]);
    expect([...said].join("\n")).toMatch(/PR #107 \(ticket #7\) was opened first/);
    expect(w.onMain(SHARED).split("\n").sort()).toEqual(
      ["one", "three", "two of 7", "two of 8", "two of someone"].sort(),
    );
    expect(w.brief(8, 2)).toMatch(/Changed on main by PR #107 and PR #55\./);
  });

  it("hold up no other, and go in only once checked on what the others brought", async () => {
    w = await clashWorld({ "7/2": SETTLES, "8/1": `echo eight > eight.md\n${LEAVES_IT}` });
    await w.finish(7, 8);
    await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
    await w.look();
    // #8 is brought up to date first, though #7 was opened before it.
    expect(w.state(7)).toBe("approved");
    expect(w.updates()).toEqual([108]);
    for (let looks = 0; looks < 6 && w.state(8) !== "merged"; looks++) {
      expect(w.state(7)).not.toBe("merged");
      await w.look();
    }
    expect([w.state(7), w.state(8)]).toEqual(["in_review", "merged"]);
    const git = (...args: string[]) => w.github.of(7).git(...args);
    const main = git("rev-parse", "main");
    await w.looks(3);
    expect([w.state(7), w.updates()]).toEqual(["merged", [108, 107]]);
    const last = w.seen.filter(({ pr }) => pr.number === 107).at(-1)?.pr.head ?? "";
    expect(git("rev-parse", "main^2")).toBe(last);
    expect(git("merge-base", main, last)).toBe(main);
    expect(git("show", `${last}:eight.md`)).toBe("eight");
  });

  it("doesn't start a run for one that is only behind", async () => {
    const elsewhere = `echo eight > eight.md\n${LEAVES_IT}`;
    w = await clashWorld({ "7/2": SETTLES, "8/1": elsewhere });
    await w.finish(7, 8);
    await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
    await w.looks(6);
    expect([w.runs(7).length, w.runs(8)]).toEqual([2, [["pr", null]]]);
    expect([w.state(7), w.state(8)]).toEqual(["merged", "merged"]);
  });

  /** Tickets 7 and 8 finished, and #8's PR, on a file of its own, taken on to be settled. */
  async function youngerClashes() {
    const eight = (what: string) => `echo '${what}' > eight.md\n${LEAVES_IT}`;
    w = await clashWorld({ "7/2": SETTLES, "8/1": eight("8"), "8/2": eight("both") });
    await w.finish(7, 8);
    await w.push("eight.md", "someone\n", "Say eight (#55)");
    await w.checks();
    expect([w.state(7), w.state(8)]).toEqual(["in_review", "approved"]);
  }

  it("are settled one at a time, also when the younger one clashed first", async () => {
    await youngerClashes();
    await w.push(SHARED, someones("someone"), "Say it better (#56)");
    await w.checks();
    expect([w.state(7), w.waits(7)]).toEqual([
      "in_review",
      expect.stringMatching(/ticket #8's clash is being settled, and iStack settles one at a time/),
    ]);
    await w.looks(6);
    expect([w.state(7), w.state(8)]).toEqual(["merged", "merged"]);
  });

  /** Both PRs clash, on a file each; #7's was taken on before, and its yes taken back since. */
  async function bothClash() {
    const eight = `echo 8 > eight.md\n${LEAVES_IT}`;
    w = await clashWorld({ "7/2": SETTLES, "8/1": eight, "8/2": eight });
    await w.finish(7, 8);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.checks();
    put(7, "awaiting_approval");
    await w.push("eight.md", "someone\n", "Say eight (#56)");
  }
  const put = (number: number, ...states: TicketState[]) =>
    w.read((store) => {
      for (const state of states) store.setState(FAKE_REPO, number, state, w.clock.now);
    });
  /** What another engine does while this one asks GitHub what #8's PR changes. */
  function meanwhile(act: () => void) {
    let done = false;
    w.github.of(8).fail = (args) => {
      if (done || !args.at(-1)?.includes("pulls/108/files")) return;
      done = true;
      act();
    };
    return () => expect(done).toBe(true);
  }

  it("are settled one at a time, also when two engines take one on at once", async () => {
    await bothClash();
    const did = meanwhile(() => put(7, "approved"));
    await w.checks();
    did();
    expect([w.state(7), w.state(8)]).toEqual(["approved", "in_review"]);
    expect(w.waits(8)).toMatch(/ticket #7's clash is being settled/);
  });

  it("start one at a time, also when two engines start one at once", async () => {
    await bothClash();
    await w.checks();
    expect(w.state(8)).toBe("approved");
    const did = meanwhile(() => put(7, "approved", "running"));
    await w.run();
    did();
    expect(w.runs(8)).toEqual([["pr", null]]);
    expect((await w.shown(8))?.start?.why).toMatch(/ticket #7's clash is being settled/);
  });

  it("wait for one that nobody works on any more, until the user closes it", async () => {
    w = await clashWorld({ "8/2": SETTLES });
    await w.finish(7, 8);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    w.read((store) => {
      const {
        state: _,
        created_at: __,
        updated_at: ___,
        ...facts
      } = store.ticket(FAKE_REPO, 7) as Ticket;
      for (const state of ["needs_user", "new"] as const)
        store.setState(FAKE_REPO, 7, state, w.clock.now);
      store.upsert({ ...facts, github: "closed" }, w.clock.now);
    });
    await w.looks(2);
    expect([w.state(8), w.runs(8).length]).toEqual(["in_review", 1]);
    expect(w.waits(8)).toMatch(
      /^PR #107 .* though nobody works on it any more, so close or merge it/,
    );
    expect((await w.report()).waiting).toMatchObject([
      {
        number: 8,
        for: "clash",
        first: { pr: 107 },
        recommended: { pick: "Close or merge #107 first." },
      },
    ]);
    w.github.of(7).pr.state = "CLOSED";
    await w.looks(3);
    expect(w.state(8)).toBe("merged");
  });

  it("don't wait for one that waits for the user's yes", async () => {
    const risky = `mkdir -p engine/src && echo x > engine/src/settings.ts\n${CHANGES}`;
    w = await clashWorld({ "7/1": risky, "7/2": SETTLES, "8/2": SETTLES });
    await w.finish(7, 8);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.looks(4);
    expect([w.state(7), w.runs(7).length]).toEqual(["awaiting_approval", 1]);
    expect([w.state(8), w.runs(8).length]).toEqual(["in_review", 2]);
  });

  it("don't wait for one that the daily limit holds back", async () => {
    w = await clashWorld({ "7/2": SETTLES, "8/2": SETTLES });
    await w.finish(7, 8);
    await w.push(SHARED, someones("someone"), "Say it better (#55)");
    await w.checks();
    await w.checks();
    expect([w.state(7), w.state(8)]).toEqual(["approved", "in_review"]);
    w.read((store) => {
      const { id = "" } = store.start(FAKE_REPO, 7) ?? {};
      store.setStartWait(id, { wait: "daily_limit", why: "no room today" });
    });
    await w.checks();
    expect([w.state(7), w.state(8)]).toEqual(["approved", "approved"]);
  });
});
