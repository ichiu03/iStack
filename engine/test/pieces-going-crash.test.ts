// An engine or an agent that dies while a run hands in small pull requests as it works (piece-going.ts): no
// part is lost, opened twice or landed twice, and the next run knows what is in.
import { afterEach, describe, expect, it } from "vitest";
import { become, going, goOn, partThen, until } from "../../test-support/going-world.ts";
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

afterEach(closeWorlds);
const LONG = { timeout: 120_000 };
const LEASE = `lease=refs/heads/${OWN}:`;

/** Each part is in once, by one pull request, and the big one is open. */
const all = (w: PieceWorld) => {
  expect(w.state()).toBe("in_review");
  expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
  expect(w.github.prs.map(({ head, state }) => [head, state])).toEqual([
    [pieceOf(1, 1), "MERGED"],
    [pieceOf(1, 2), "MERGED"],
    [OWN, "OPEN"],
  ]);
  expect(w.subjects(OWN).slice(0, 2)).toEqual(["Part 1", "Part 2"]);
};

describe("an engine killed as its run works", LONG, () => {
  it.each([
    ["had the run's commits apart", "git .*fetch .*saving-7-1"],
    [
      "brought a part into the mirror",
      "git .*fetch .*refs/istack/pieces/7-1:refs/istack/pieces/7-1",
    ],
    ["put the ticket's branch on GitHub", `git .*${LEASE} `],
    ["pushed a part", "git .*push .*/piece/1-1"],
    ["opened its pull request", "gh pr create --base"],
    ["was having it checked", "review"],
    ["landed it", `git .*${LEASE}[0-9a-f]`],
  ])("after it %s loses none of it and does none twice", async (_, pattern) => {
    // The agent waits for good: only the engine's end ends it.
    const w = await pieceWorld([`${part(1)}${part(2)}${until("never")}`, ALL_IN]);
    untilClosed(w);
    w.pass(60_000);
    expect(await w.other(pattern, true)).toBe(true);
    expect(w.attempts()).toMatchObject([{ outcome: "running" }]);
    expect(await w.engine.runner.recover()).toBe(1);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    w.pass(60 * 60_000);
    await w.go();
    expect(w.brief(2)).toContain("2 small parts of the work are in it already");
    await w.settle();
    all(w);
  });
});

describe("an agent that dies as it works", LONG, () => {
  it("leaves what landed in, and the next run goes on after it", async () => {
    const w = await going([`${partThen(1, "die")}${part(2)}exit 1\n`, `${part(3)}${WHOLE}`], "die");
    await become(w, ["1 landed"]);
    await goOn(w, "die");
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    w.pass(60 * 60_000);
    await w.go();
    expect(w.brief(2)).toContain("2 small parts of the work are in it already");
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "Part 3", "The rest"]);
    expect(w.github.prs).toHaveLength(4);
  });
});
