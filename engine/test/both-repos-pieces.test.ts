// Small pull requests (engine/src/conductor/pieces.ts) with iStack on two repos: each has a watch of its own,
// and what waits in one takes no place of the other's.
import { afterEach, expect, it, vi } from "vitest";
import { bothGoing, closeAll, FLOW, looksOf, SOON } from "../../test-support/both-repos-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { byTitle, closeWorlds, part, ranWorld, WHOLE } from "../../test-support/piece-world.ts";
import { OWN, SECOND } from "../../test-support/repo-pair.ts";
import { Pieces, type PiecesDeps } from "../src/conductor/pieces.ts";

afterEach(closeWorlds);
afterEach(closeAll);

it("each repo has a watch for them, which takes no step there while it is off", FLOW, async () => {
  const looks = looksOf(Pieces); // which waits for two watches
  const b = await bothGoing();
  await looks();
  const watches = vi.mocked(Pieces.prototype.poll).mock.contexts as unknown as {
    deps: PiecesDeps;
  }[];
  const held = async (of: string) =>
    !!(await watches.find(({ deps }) => deps.repo === of)?.deps.holds?.());
  expect([await held(OWN), await held(SECOND)]).toEqual([false, false]);
  await b.settings(`repo.${SECOND}=off\n`);
  await expect.poll(() => held(SECOND), SOON).toBe(true);
  expect(await held(OWN)).toBe(false);
});

it("those that stay open in one repo take no place of the other's", FLOW, async () => {
  const w = await ranWorld([`${part(1)}${WHOLE}`]);
  // As many as may be open at once, on a GitHub that answers nothing about them.
  for (const number of [8, 9]) {
    w.another(number);
    for (const table of ["routes", "yeses", "bodies", "attempts", "pieces", "ticket_branches"])
      sqlOn(w.file("conductor.db"), theirs(table, number));
    sqlOn(w.file("conductor.db"), theirs("tickets", number));
  }
  await w.look();
  expect(w.pieces()).toEqual(["1 open"]);
});
const theirs = (table: string, number: number) =>
  `PRAGMA foreign_keys = OFF; UPDATE ${table} SET repo = '${SECOND}' WHERE number = ${number};`;

it(
  "a repo that goes off has its check go on to its end, and lands nothing until it is on",
  FLOW,
  async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    let off: string | null = null;
    const yes = Promise.withResolvers<"ship">();
    const asked = Promise.withResolvers<void>();
    const reviewer = byTitle({
      "Title 1": () => {
        asked.resolve();
        return yes.promise;
      },
    });
    const { runner } = w.engine;
    const pieces = new Pieces({ runner, repo: OWN, reviewers: [reviewer], holds: async () => off });
    await pieces.poll(); // opens it
    await pieces.poll(); // and has it checked
    await asked.promise;
    off = "it is off";
    await pieces.poll();
    yes.resolve("ship");
    await pieces.idle();
    await pieces.poll();
    expect(w.pieces()).toEqual(["1 landing"]);
    off = null;
    await pieces.poll();
    expect(w.pieces()).toEqual(["1 landed"]);
  },
);
