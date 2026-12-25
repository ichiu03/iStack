// A run that hands in small pull requests and calls its change trivial is answered before iStack takes them,
// as any other is before it pushes (engine/src/conductor/trivial.ts).
import { afterEach, describe, expect, it } from "vitest";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  part,
  pieceOf,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";

afterEach(closeWorlds);

const TRIVIAL = `echo 'One word was there twice.' > "$box/trivial.md"\n`;

describe("a change called trivial that comes in parts", { timeout: 60_000 }, () => {
  it("isn't taken when it isn't trivial: nothing of it is on GitHub, and its agent does it with pstack", async () => {
    const risky = part(1, { file: "engine/src/settings.ts", text: "export const a = 1;" });
    const w = await ranWorld([`${risky}${TRIVIAL}`, ALL_IN]);
    await w.look();
    expect(w.attempts()).toMatchObject([{ outcome: "not_trivial" }]);
    expect([w.pieces(), w.github.writes]).toEqual([[], []]);
    w.pass(60 * 60_000);
    await w.go();
    expect(w.brief(2)).toContain("iStack didn't take this ticket's change as trivial");
  });

  it("goes straight through when it is trivial, with no small pull request", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}${TRIVIAL}`]);
    expect([w.pieces(), w.state()]).toEqual([[], "in_review"]);
    expect(w.github.writes).toEqual([`opens ${OWN} into main`]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "The rest"]);
    expect((await w.shown()).without_pstack).toMatch(
      /^It went without pstack: .*“One word was there twice\.”/s,
    );
  });

  it("does so as the whole when parts of its ticket are in, which don't count as trivial", async () => {
    const w = await ranWorld([part(1), `${part(2)}${WHOLE}${TRIVIAL}`]);
    await w.settle();
    await w.go();
    await w.settle();
    expect([w.pieces(1), w.pieces(2), w.state()]).toEqual([["1 landed"], [], "in_review"]);
    expect(w.github.writes).toEqual([
      `opens ${pieceOf(1, 1)} into ${OWN}`,
      `opens ${OWN} into main`,
    ]);
    expect((await w.shown()).without_pstack).toContain("Part of it went without pstack");
  });
});
