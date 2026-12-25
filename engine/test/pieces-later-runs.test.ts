// A no to a small pull request that its own run didn't put right (piece-rows.ts, `piece_told`): whoever checks
// what comes next on the ticket's branch is asked about it, from whatever run, until that has landed.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { failed } from "../../test-support/going-world.ts";
import { copyRows } from "../../test-support/one-owner-world.ts";
import {
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import type { PieceRow } from "../src/conductor/piece-rows.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const WRONG = "> 1. [major] part-1.md:1 It is wrong";
const FIX = part(1, { subject: "Put it right", file: "part-1.md", rights: [1] });
const OTHER = part(1, { subject: "Something else", file: "other.md" });

/** A ticket whose first run handed in a part that got a no, and whose next runs do `turns`. */
async function refused(...turns: string[]) {
  const w = await pieceWorld([part(1), ...turns], { answers: { "Title 1": "fix" } });
  await next(w);
  expect(w.pieces()).toEqual(["1 no"]);
  w.answers["Title 1"] = "ship";
  return w;
}
/** The next run to its end, and all it handed in to an answer. */
async function next(w: PieceWorld) {
  await w.go();
  await w.settle();
}
const open = (w: PieceWorld, repo = KEY.repo) =>
  w.read((store) => store.openNoes({ repo, branch: OWN })).map((one) => `${one.attempt}.${one.n}`);
/** What the last check was told of before. */
const found = (w: PieceWorld) => w.seen.at(-1)?.ticket?.found;

describe("a no that the next runs of the ticket hear of", LONG, () => {
  it("is put right by the first part of the next, which may name it as it was told to in its own run", async () => {
    const w = await refused(`${FIX}${part(2)}${WHOLE}`);
    await next(w);
    expect(w.brief(2)).toContain(WRONG);
    expect(w.brief(2)).toContain("in the first piece you hand in");
    expect(w.brief(2)).toContain("Your numbers start again at 1");
    expect(w.pieces(2)).toEqual(["1 landed", "2 landed"]);
    expect(w.state()).toBe("in_review");
    const told = w.seen.map(({ ticket }) => ticket?.found);
    expect(told).toEqual([
      undefined,
      `In part 1 of attempt 1:\n\n${told[1]?.split("\n\n")[1]}`,
      undefined,
    ]);
    expect(told[1]).toContain(WRONG);
    expect(w.seen[2]?.ticket?.criteria.some(({ own }) => own)).toBe(false);
    expect(failed(w)).toBe(0);
    expect(open(w)).toEqual([]);
  });

  it("is told to who checks the whole, when the next hands in nothing else", async () => {
    const w = await refused(WHOLE);
    await next(w);
    expect(w.state()).toBe("in_review");
    const { pr } = w.attempts().at(-1) ?? {};
    const its = w.read((store) => store.openNoes({ repo: KEY.repo, pr: Number(pr) }));
    expect(its).toMatchObject([
      { attempt: 1, n: 1, reason: expect.stringContaining(WRONG.slice(2)) },
    ]);
  });

  it("is told to the check of any part, and to each next run for as long as it is open", async () => {
    const w = await refused(OTHER, FIX, OTHER, "true\n");
    // Nobody can tell of the second run's, so it goes in with the big one.
    w.answers["Title 1"] = "block";
    await next(w);
    expect(w.pieces(2)).toEqual(["1 folded"]);
    expect(found(w)).toContain(WRONG);
    expect(open(w)).toEqual(["1.1"]);
    w.answers["Title 1"] = "ship";
    await next(w);
    expect(w.brief(3)).toContain('- 1 of attempt 1, "Title 1":');
    expect(w.brief(3)).toContain(WRONG);
    expect(found(w)).toContain("In part 1 of attempt 1:");
    expect(w.pieces(3)).toEqual(["1 landed"]);
    // What is found in a part of the same number after that is another no.
    w.answers["Title 1"] = "fix";
    await next(w);
    expect(found(w)).toBeUndefined();
    expect(open(w)).toEqual(["4.1"]);
    await next(w);
    expect(w.brief(4)).not.toContain(WRONG);
    expect(w.brief(5).split(WRONG)).toHaveLength(2);
  });

  it("is told again by the engine after one that was killed in that check", async () => {
    const w = await refused(FIX);
    await w.go();
    expect(await w.other("review")).toBe(true);
    expect(w.pieces(2)).toEqual(["1 checking"]);
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed"]);
    expect(found(w)).toContain(WRONG);
    expect(open(w)).toEqual([]);
  });

  it("isn't what iStack found as it took a part in, which no check can answer", async () => {
    const w = await pieceWorld([`mkdir -p "$box/pieces"\necho '{' > "$box/pieces/1.json"\n`, FIX]);
    await next(w);
    expect(w.pieces()).toEqual(["1 no"]);
    await next(w);
    expect(w.brief(2)).toContain("pieces/1.json isn't JSON");
    expect(w.pieces(2)).toEqual(["1 landed"]);
    expect(found(w)).toBeUndefined();
  });

  it("is its own repo's, where another has a ticket and parts of the same numbers", async () => {
    const w = await refused(FIX);
    const other = "octo/second";
    const tables = [
      "tickets",
      "attempts",
      "ticket_branches",
      "pieces",
      "piece_files",
      "piece_told",
    ];
    copyRows(w.file("conductor.db"), tables, KEY.repo, other);
    expect([open(w), open(w, other)]).toEqual([["1.1"], ["1.1"]]);
    await w.go();
    const piece = w.rows(2)[0] as PieceRow;
    w.read((store) => store.tellCheck(piece));
    w.read((store) => store.changePiece(piece, { state: "landed" }));
    expect([open(w), open(w, other)]).toEqual([[], ["1.1"]]);
  });
});
