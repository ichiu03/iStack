// What a ticket's small pull requests can't lose or repeat for ever: a no until the big one's check has answered it,
// whatever lands or is sent back meanwhile (piece-rows.ts, `openNoes`), and a part whose check or run is cut off.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { atWork } from "../../test-support/piece-limit.ts";
import {
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const WRONG = "> 1. [major] part-1.md:1 It is wrong";
const OTHER = part(1, { subject: "Something else", file: "other.md" });

/** A ticket whose first run handed in a part that got a no, and whose next runs do `turns`. */
async function refused(...turns: string[]) {
  const w = await ranWorld([part(1), ...turns], { answers: { "Title 1": "fix" } });
  await w.settle();
  expect(w.pieces()).toEqual(["1 no"]);
  w.answers["Title 1"] = "ship";
  return w;
}
/** Has GitHub open no big pull request, or open them again. */
const opensBig = (w: PieceWorld, on: boolean) => {
  w.github.before = (args) => {
    if (!on && args[1] === "create" && !args.includes("--base")) throw new Error("not allowed");
  };
};
/** The user sends the ticket back once its whole is on its branch, for which no pull request opens, and on again. */
async function sentOn(w: PieceWorld, meanwhile = () => {}) {
  opensBig(w, false);
  await w.go();
  await w.settle();
  expect(w.subjects(OWN)).toContain("The rest");
  meanwhile();
  opensBig(w, true);
  w.hold();
  await w.sendOn();
  await w.go();
}
/** The noes the check of the big pull request is asked about, once that is open. */
async function askedOfBig(w: PieceWorld) {
  await w.settle();
  expect(w.state()).toBe("in_review");
  const pr = Number(w.attempts().at(-1)?.pr);
  const noes = w.read((store) => store.openNoes({ repo: KEY.repo, pr }));
  return noes.map(({ attempt, n, reason }) => [`${attempt}.${n}`, reason?.includes("wrong")]);
}
const NO = [["1.1", true]];

describe("the check of the big pull request", LONG, () => {
  it("is asked about a no that came back in a part above one whose check only said it isn't in there", async () => {
    const again = part(2, { file: "part-1.md" });
    const w = await refused(`git reset -q --hard origin/main\n${OTHER}${again}${WHOLE}`);
    await w.go();
    expect(w.brief(2)).toContain(WRONG);
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed", "2 landed"]);
    expect(w.seen.map(({ ticket }) => ticket?.found?.includes(WRONG))).toEqual([
      undefined,
      true,
      undefined,
    ]);
    expect(await askedOfBig(w)).toEqual(NO);
  });
});

describe("a no in a ticket the user sends back and on again", LONG, () => {
  it("stays one, though its part is in the branch below the whole that was pushed", async () => {
    const w = await refused(WHOLE, WHOLE);
    await sentOn(w);
    expect(w.github.git("merge-base", "--is-ancestor", pieceOf(1, 1), OWN)).toBe("");
    expect(w.pieces()).toEqual(["1 no"]);
    expect(w.brief(3)).toContain(WRONG);
    expect(await askedOfBig(w)).toEqual(NO);
  });

  it("stays one when GitHub shows its pull request as merged by that push alone", async () => {
    const w = await refused(WHOLE, WHOLE);
    w.github.change(201, { state: "OPEN" }); // as when it couldn't be closed in time
    await sentOn(w, () => expect(w.github.prs[0]?.state).toBe("MERGED"));
    expect(w.pieces()).toEqual(["1 no"]);
    expect(w.brief(3)).toContain(WRONG);
  });

  it("stays open too when a part above it that nobody could answer is in that way", async () => {
    const w = await refused(`${OTHER}${WHOLE}`, WHOLE);
    w.answers["Title 1"] = "block";
    await sentOn(w);
    expect([w.pieces(1), w.pieces(2)]).toEqual([["1 no"], ["1 landed"]]);
    expect(w.brief(3)).toContain(WRONG);
    expect(await askedOfBig(w)).toEqual(NO);
  });

  it("is overruled by the user, who merged that small pull request themselves", async () => {
    const w = await refused(WHOLE);
    const at = w.github.at(pieceOf(1, 1));
    w.github.git("update-ref", `refs/heads/${OWN}`, at);
    w.github.push(OWN, "Merge pull request #201");
    w.github.change(201, { state: "MERGED" });
    w.hold();
    await w.sendOn();
    await w.go();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(w.brief(2)).not.toContain(WRONG);
    expect(await askedOfBig(w)).toEqual([]);
  });
});

describe("a part whose check an engine died in", { timeout: 120_000 }, () => {
  it("is checked once more, and after the second goes in with the big one", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    for (const tries of [0, 1]) {
      expect(await w.other("review")).toBe(true);
      expect(w.rows()).toMatchObject([{ state: "checking", tries }]);
    }
    await w.settle();
    expect(w.rows()).toMatchObject([
      { state: "folded", reason: expect.stringContaining("cut off") },
    ]);
    expect(w.seen).toEqual([]); // no third check
    expect(w.state()).toBe("in_review");
  });

  it("isn't one that was cut off by an engine that quit", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    for (let quit = 0; quit < 3; quit++) {
      const { reviewer } = w;
      const { review } = reviewer;
      const asked = Promise.withResolvers<void>();
      reviewer.review = ({ signal }) => {
        asked.resolve();
        return new Promise((_, no) =>
          signal?.addEventListener("abort", () => no(new Error("quit"))),
        );
      };
      const engine = w.newEngine();
      const looks = async () => {
        for (let look = 0; look < 4; look++) await engine.pieces.poll();
      };
      await Promise.all([looks(), asked.promise]);
      await engine.pieces.stop();
      reviewer.review = review;
      expect(w.rows()).toMatchObject([{ state: "open", tries: 0 }]);
    }
  });
});

describe("a run that goes quiet right after one that did", LONG, () => {
  it("keeps that end when all it did was to hand in, and its part is seen to", async () => {
    const [work = "", handIn = ""] = part(1).split(/(?=printf)/);
    const w = await atWork(work, [`mkdir -p "$box/pieces"\n${handIn}exec sleep 600\n`], {
      minuteMs: 100,
    });
    await w.engine.runner.idle();
    await w.go();
    expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["quiet", "quiet"]);
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed"]);
    expect(w.github.prs.map(({ state }) => state)).toEqual(["MERGED"]);
    expect(w.state()).toBe("approved");
  });
});
