// Small pull requests while the run that hands them in still works (piece-going.ts): the part is taken in,
// opened, checked and landed, and the agent never waits for any of it.
import { afterEach, describe, expect, it } from "vitest";
import { become, going, goOn, hears, isGoing, partThen } from "../../test-support/going-world.ts";
import { closeWorlds, OWN, part, pieceOf, WHOLE } from "../../test-support/piece-world.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };

describe("a small pull request of a run that still works", LONG, () => {
  it("is taken in, opened, checked and landed while its agent builds the third", async () => {
    const w = await going(
      [`${partThen(1, "two")}${partThen(2, "three")}${part(3)}${WHOLE}`],
      "two",
    );
    await become(w, ["1 landed"]);
    isGoing(w);
    expect(w.subjects(OWN)).toEqual(["Part 1"]);
    await hears(w, '- 1, "Title 1", passed its check and is in the ticket\'s branch.');
    await goOn(w, "two", "three");
    await become(w, ["1 landed", "2 landed"]);
    isGoing(w);
    await hears(w, '- 2, "Title 2", passed its check');
    await goOn(w, "three");
    await w.settle();
    expect([w.state(), w.attempts().map(({ outcome, pr }) => [outcome, pr])]).toEqual([
      "in_review",
      [["pr", 204]],
    ]);
    // One run, each part's pull request once, and one big one of them all.
    const parts = [1, 2, 3].map((n) => `opens ${pieceOf(1, n)} into ${OWN}`);
    expect(w.github.writes).toEqual([...parts, `opens ${OWN} into main`]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "Part 3", "The rest"]);
  });
});
