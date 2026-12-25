// A small pull request that brings a package, once it is in the ticket's branch: the ticket's next run has the
// packages, installed in a sandbox alone. And one that got no answer says so, and why, on its ticket.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  fakePackages,
  HAS_LOCK,
  LOCKFILE,
  OTHER_LOCKFILE,
} from "../../test-support/packages-fake.ts";
import { closeWorlds, part, ranWorld, WHOLE } from "../../test-support/piece-world.ts";

const LONG = { timeout: 90_000 };
afterEach(closeWorlds);

/** Shell that writes a file as it is. */
const file = (name: string, text: string) => `cat > '${name}' <<'END'\n${text}\nEND\n`;
const lists = (version: string) =>
  file("package.json", JSON.stringify({ dependencies: { brought: version } }));
/** Notes what the run found installed. */
const LOOKS = `cp node_modules/brought/index.js "$here/found-$n" 2> /dev/null\n`;

/** A ticket whose first part, with a package of that version, has landed, and whose next runs do `turns`. */
async function brought(version: string, ...turns: string[]) {
  const first = `${lists(version)}${file("pnpm-lock.yaml", LOCKFILE)}${file(".gitignore", "node_modules")}${part(1)}`;
  const w = await ranWorld([first, ...turns]);
  const outside = await fakePackages(w.w.bin);
  await w.settle();
  expect(w.pieces()).toEqual(["1 landed"]);
  const found = (run: number) => readFileSync(w.file(`found-${run}`), "utf8");
  /** The brief without its line ends. */
  const told = (run: number) => w.brief(run).replace(/\s+/g, " ");
  /** Nothing ran outside a sandbox, and the big one opened. */
  const finishes = async () => {
    expect(await outside()).toEqual([]);
    await w.settle();
    expect(w.state()).toBe("in_review");
  };
  return { ...w, outside, found, told, finishes };
}

describe("the run after a part that brought a package", LONG, () => {
  it.runIf(HAS_LOCK)("has it, installed in a sandbox alone, and says how", async () => {
    const w = await brought("2.0.0", `${LOOKS}${WHOLE}`);
    await w.go();
    expect(w.found(2)).toContain("brought 2.0.0");
    expect(w.told(2)).toContain("in a sandbox that reaches only the package registry");
    await w.finishes();
  });

  it.runIf(HAS_LOCK)(
    "has it too after a killed one, whose own change isn't installed",
    async () => {
      const other = `${lists("3.0.0")}${file("pnpm-lock.yaml", OTHER_LOCKFILE)}git add . && git -c user.name=w -c user.email=w@example.com commit -qm More\nexit 1\n`;
      const w = await brought("2.0.0", other, `${LOOKS}cp package.json "$here/json"\n${WHOLE}`);
      await w.go();
      w.pass(60 * 60_000);
      await w.go();
      expect(readFileSync(w.file("json"), "utf8")).toContain("3.0.0");
      expect(w.found(3)).toContain("brought 2.0.0");
      expect(w.told(3)).toContain("The work put back changes package.json");
      expect(await w.outside()).toEqual([]);
    },
  );

  it("goes on without it, and is told why, when that fails", async () => {
    const w = await brought("none", WHOLE);
    await w.go();
    expect(w.told(2)).toContain(
      "the engine couldn't install the packages in a sandbox, where they have to be",
    );
    await w.finishes();
  });
});

describe("a part that got no answer", LONG, () => {
  it("is named on the ticket with why, also once the big one is open", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}${WHOLE}`], { answers: { "Title 2": "block" } });
    await w.settle();
    expect([w.pieces(), w.state()]).toEqual([["1 landed", "2 folded"], "in_review"]);
    expect((await w.shown()).unchecked_part).toBe(
      "Its small part “Title 2” couldn't be checked by itself, so it goes in with the one big pull request, with any part after it. Why: “The fake says block.”",
    );
  });

  it("isn't, where there was none", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.settle();
    expect((await w.shown()).unchecked_part).toBeUndefined();
  });
});
