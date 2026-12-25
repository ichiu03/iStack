// Small pull requests of a run on GitHub's machines while its agent still works (cloud-saves.ts): each is
// opened, checked and landed by the rules of a run on this Mac, and none twice, whatever happens to the engine.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudHub, endRuns, hubRuns, killFile } from "../../test-support/cloud-github.ts";
import {
  become,
  going,
  goOn,
  isGoing,
  partThen,
  reaches,
  until,
} from "../../test-support/going-world.ts";
import { wait } from "../../test-support/limit-world.ts";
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

const OFTEN = { every: 0.2, soon: 0.1 };
const LONG = { timeout: 120_000 };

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
});
