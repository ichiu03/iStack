// The end of a run whose small pull requests were taken in while it worked (piece-going.ts): what it hands in
// last, why that wasn't taken, what counts as a failed try, and what it may hand in at most.
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  become,
  failed,
  going,
  goOn,
  isGoing,
  partThen,
  toFix,
  told,
  until,
} from "../../test-support/going-world.ts";
import { wait } from "../../test-support/limit-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  WHOLE,
  wholeRights,
} from "../../test-support/piece-world.ts";
import { triesOf } from "../src/conductor/last-try.ts";
import { goingNews } from "../src/conductor/piece-news.ts";
import type { PieceRow } from "../src/conductor/piece-rows.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const COMMIT = "git add . && git -c user.name=w -c user.email=w@example.com commit -qm";
// Put together by the shell, so that no scan of this file takes it for one.
const SECRET = `printf 'AKIA%s' ${"Q7".repeat(8)} > key.txt\n${COMMIT} Key\n`;
const opens = (w: PieceWorld) => w.github.writes.filter((one) => one.startsWith("opens"));

describe("a last hand-in that can't be taken, after a part that was", LONG, () => {
  it.each([
    ["it holds a secret", `${WHOLE}${SECRET}`, /what looks like a secret/],
    [
      "it no longer holds that part",
      `git reset -q --hard HEAD~1\n${WHOLE}`,
      /the commit of the piece below it is no longer on the run's branch/,
    ],
    ["its branch has another name", `${WHOLE}git branch -m other\n`, /couldn't find remote ref/],
  ])("says why, for the user and the next run, when %s", async (_, last, why) => {
    const w = await going([`${partThen(1, "last")}${last}`, ALL_IN], "last");
    await become(w, ["1 landed"]);
    await goOn(w, "last");
    const [run] = w.attempts();
    expect(run?.outcome).toBe("waiting");
    expect(run?.reason).toMatch(why);
    expect(failed(w)).toBe(0);
    await w.settle();
    expect(opens(w)).toHaveLength(1);
    await w.go();
    expect(w.brief(2)).toContain("asked for the big pull request too, which couldn't go in");
    expect(w.brief(2)).toMatch(why);
  });

  it("says why when iStack couldn't look at it, which is no failed try", async () => {
    const w = await going([`${partThen(1, "last")}${part(2)}`], "last", { partsMs: undefined });
    w.read((store) => {
      const piece = { n: 1, tip: "a".repeat(40), title: "T", body: "", checks: ["Works"] };
      const from = { branch: OWN, base: "b".repeat(40) };
      store.takePieces({ ...KEY, attempt: 1 }, from, [piece], null, "2026-12-21T12:00:00Z");
    });
    Object.defineProperty(w.github, "others", {
      get() {
        throw new Error("connection reset");
      },
    });
    await goOn(w, "last");
    expect(w.attempts()).toMatchObject([
      { outcome: "waiting", reason: expect.stringContaining("connection reset") },
    ]);
    expect(failed(w)).toBe(0);
  });
});

it(
  "a no that was put right and a later failure of the same run are two failed tries",
  LONG,
  async () => {
    const turn = `${partThen(1, "fix")}${WHOLE}${wholeRights(1)}`;
    const w = await toFix([turn, "true\n"]);
    w.github.before = (args) => {
      if (args[1] === "create") throw new Error("body is too long");
    };
    await goOn(w, "fix");
    await w.settle();
    const reason = expect.stringContaining("body is too long");
    expect(w.attempts()[0]).toMatchObject({ outcome: "failed", reason });
    expect(failed(w)).toBe(2);
    expect(w.read((store) => triesOf(store, KEY))).toEqual([
      "One of its small parts was sent back.",
      "It ended with an error.",
    ]);
    expect(w.route()).toContain("2 failed attempts, the most before it comes back to you");
  },
);

describe("a moment's broken agents.yaml as a run hands in", LONG, () => {
  /** What the file held is written back by the answer. */
  const breaks = (w: PieceWorld) => {
    const file = w.file("agents.yaml");
    const was = readFileSync(file, "utf8");
    writeFileSync(file, ": [");
    return () => writeFileSync(file, was);
  };

  it("loses nothing at the end of one that had no no", async () => {
    const w = await going([partThen(1, "end")], "end", { partsMs: undefined });
    const mend = breaks(w);
    writeFileSync(w.file("end"), "");
    await expect.poll(() => w.attempts()[0]?.outcome, wait).not.toBe("running");
    mend();
    await w.engine.runner.idle();
    expect(w.pieces()).toEqual(["1 handed"]);
    expect(w.attempts()).toMatchObject([{ outcome: "waiting" }]);
  });

  it("goes by the limit it had before while one puts a no right", async () => {
    const right = partThen(2, "end", { rights: [1] });
    const w = await toFix([`${partThen(1, "fix")}${right}`]);
    const mend = breaks(w);
    await goOn(w, "fix", "end");
    await expect.poll(() => w.pieces(), wait).toEqual(["1 no", "2 handed"]);
    mend();
    isGoing(w);
  });
});

describe("what a run hands in while it works", LONG, () => {
  it("is 20 parts at most, however many looks they came over", async () => {
    const parts = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => part(from + i)).join("");
    const gone = `rm "$box/pieces/21.json"\n${until("end")}`;
    const turn = `${parts(1, 12)}${until("more")}${parts(13, 21)}${until("gone")}${gone}`;
    const w = await going([turn], "more");
    await expect.poll(() => w.pieces().length, wait).toBe(12);
    await goOn(w, "more", "gone");
    await expect.poll(() => told(w), wait).toContain("- `21.json` wasn't taken");
    expect(w.pieces()).toHaveLength(20);
    expect(told(w)).toContain("delete the file above those, and put its work in the big pull");
    expect(told(w)).not.toContain("write it again");
    await goOn(w, "gone", "end");
    await expect.poll(() => told(w), wait).not.toContain("21.json");
    isGoing(w);
  });

  it("stands when it says later that all of its change is trivial: it goes on as it began", async () => {
    const says = `echo 'One word was there twice.' > "$box/trivial.md"\n`;
    const w = await going([`${partThen(1, "says")}${says}${part(2)}${WHOLE}`], "says");
    await become(w, ["1 landed"]);
    await goOn(w, "says");
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect(w.state()).toBe("in_review");
    // Not looked at as trivial, so never said to have gone without pstack.
    expect(w.read((store) => store.trivials(KEY.repo, KEY.number))).toEqual([]);
    expect((await w.shown()).without_pstack).toBeUndefined();
  });

  it("is taken once when an engine from before their files were kept had noted it", async () => {
    const w = await going([`${partThen(1, "two")}${partThen(2, "end")}`], "two");
    await become(w, ["1 landed"]);
    sqlOn(w.file("conductor.db"), "DELETE FROM piece_files");
    await goOn(w, "two", "end");
    await become(w, ["1 landed", "2 landed"]);
    expect(told(w)).not.toContain("wasn't taken");
    isGoing(w);
  });
});

describe("the advice on a file that wasn't taken", () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const is = { n: i + 1, title: `Title ${i + 1}`, state: "landed", by: null, righted: false };
      return is as PieceRow;
    });
  const news = (taken: number, n: number) => goingNews(rows(taken), [{ n, why: "Why" }], null);
  const [AGAIN, DELETE] = ["write it again", "delete the file"];

  it("is to write it again only above the newest one taken, and within the most", () => {
    expect(news(2, 3)).toContain(AGAIN);
    expect(news(2, 2)).not.toContain(AGAIN);
    expect(news(20, 21)).not.toContain(AGAIN);
    expect([news(2, 3), news(2, 2), news(20, 20)].join()).not.toContain(DELETE);
    expect(news(20, 21)).toContain(DELETE);
  });
});

describe("a part whose checks GitHub didn't start while its run worked on", LONG, () => {
  const unstarted = async (last: string) => {
    const w = await going([`${partThen(1, "last")}${last}`, ALL_IN], "last", {
      partsMs: undefined,
    });
    w.github.ci("Part 1", "unstarted");
    return w;
  };

  it("leaves the ticket to the user once the run ends with nothing else, and pays for no other", async () => {
    const w = await unstarted("true\n");
    await become(w, ["1 folded"]);
    expect(w.state()).toBe("running");
    await goOn(w, "last");
    await w.settle();
    expect([w.state(), w.attempts().length]).toEqual(["needs_user", 1]);
    expect(w.route()).toMatch(
      /^small pull request #\d+ can't be checked: GitHub didn't start its checks: https:\/\/github\.com\/\S+\/actions\/runs\/\d+$/,
    );
  });

  it("goes into the big one when the run hands that in", async () => {
    const w = await unstarted(WHOLE);
    await become(w, ["1 folded"]);
    await goOn(w, "last");
    await w.settle();
    expect([w.state(), opens(w).at(-1)]).toEqual(["in_review", `opens ${OWN} into main`]);
  });
});
