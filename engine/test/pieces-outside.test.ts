// The outside reviewer the user named (engine/src/conductor/outside-review.ts) on a ticket whose work goes in
// as small pull requests: only the big one waits for its word.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { OUTSIDER, reviewsOnGitHub } from "../../test-support/outsider-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  part,
  pieceOf,
  ranWorld,
} from "../../test-support/piece-world.ts";
import { readiness } from "../src/conductor/merges.ts";
import { openStore } from "../src/conductor/store.ts";
import { writeOutsideReviewer } from "../src/settings.ts";

const BIG = 202;
const WAITS = `it waits for ${OUTSIDER}'s own review of its newest commit`;

afterEach(closeWorlds);

describe("the outside reviewer of a ticket with small pull requests", { timeout: 60_000 }, () => {
  /** A ticket whose first run handed in one part, with a reviewer named. */
  async function named(...later: string[]) {
    const w = await ranWorld([`${part(1)}${ALL_IN}`, ...later]);
    await writeOutsideReviewer(w.file("settings"), OUTSIDER);
    let pr = BIG;
    const base = () => w.github.prs.find(({ number }) => number === pr)?.base ?? "";
    const head = () => w.github.prs.find(({ number }) => number === pr)?.sha ?? "";
    const outsider = reviewsOnGitHub(head, () => w.clock.now);
    const asked: string[] = [];
    w.github.before = (args) => {
      if (args[1] === "graphql") asked.push(args.join(" "));
    };
    w.github.outside = () => {
      outsider.on.into = base();
      return outsider.answer();
    };
    /** What keeps a pull request from being merged, by its seat alone. */
    const waits = async (of = BIG) => {
      pr = of;
      const store = openStore(w.file("conductor.db"));
      const terms = { now: () => w.clock.now, outside: OUTSIDER };
      const { outside } = await readiness(store, w.github.gh, KEY, of, terms).finally(() =>
        store.close(),
      );
      return outside.waits;
    };
    return { w, outsider, asked, waits };
  }

  it("isn't asked about a small one, which lands without its word", async () => {
    const { w, asked, waits } = await named();
    await w.look();
    expect(w.github.prs).toMatchObject([{ number: 201, head: pieceOf(1, 1), base: OWN }]);
    expect(await waits(201)).toBeNull();
    asked.length = 0;
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(asked).toEqual([]);
  });

  it("holds the big one until it approves its newest commit", async () => {
    const { w, outsider, waits } = await named();
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.github.prs.at(-1)).toMatchObject({ number: BIG, head: OWN, base: "main" });
    expect(await waits()).toBe(WAITS);
    // Its yes to what landed as the small one is none to the big one, whose commit is another.
    outsider.review("APPROVED", { head: w.rows()[0]?.tip ?? "" });
    expect(await waits()).toBe(WAITS);
    outsider.review("APPROVED", { head: w.github.at(OWN) });
    expect(await waits()).toBeNull();
  });

  it("never has a small one land under the user's word to go on without, which is for that big one alone", async () => {
    const { w, waits } = await named(`${part(2)}${ALL_IN}`);
    await w.settle();
    const head = w.github.at(OWN);
    w.read((s) => s.putOutsideSkip({ ...KEY, pr: BIG, login: OUTSIDER, head, attempt: 1 }));
    expect(await waits()).toBeNull();
    // Done afresh, with that one still open: its small ones go into a branch of their own.
    w.read((s) => s.setState(FAKE_REPO, KEY.number, "needs_user", w.clock.now));
    await w.sendOn();
    await w.go();
    await w.settle();
    expect(w.pieces(2)).toEqual(["2 landed"]);
    const [small, next] = w.github.prs.slice(-2);
    expect(small).toMatchObject({ head: pieceOf(2, 2), base: "istack/7/claude-code/2" });
    expect(next).toMatchObject({ head: "istack/7/claude-code/2", base: "main", state: "OPEN" });
    expect([w.github.at(OWN), await waits()]).toEqual([head, null]);
    expect(await waits(next?.number)).toBe(WAITS);
  });
});
