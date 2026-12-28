// A small pull request that brings a package, once it is in the ticket's branch: the ticket's next run has the
// packages, installed in a sandbox alone. And one that got no answer says so, and why, on its ticket.
import { existsSync, readFileSync } from "node:fs";
import { access, chmod } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakePackages,
  HAS_LOCK,
  LOCKFILE,
  OTHER_LOCKFILE,
} from "../../test-support/packages-fake.ts";
import { closeWorlds, part, ranWorld, WHOLE } from "../../test-support/piece-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { answer, askedWorld, asks, hears } from "../../test-support/question-world.ts";

const LONG = { timeout: 90_000 };
afterEach(closeWorlds);

/** Shell that writes a file as it is. */
const file = (name: string, text: string) => `cat > '${name}' <<'END'\n${text}\nEND\n`;
const lists = (version: string) =>
  file("package.json", JSON.stringify({ dependencies: { brought: version } }));
/** Notes what the run found installed. */
const LOOKS = `cp node_modules/brought/index.js "$here/found-$n" 2> /dev/null\n`;

/** A ticket whose first part, with a package of that version, has landed, and whose next runs do `turns`. */
const brought = (version: string, ...turns: string[]) => broughtIn(ranWorld, version, turns);
/** The same, in a world of that kind, the first run doing `also` before it hands the part in. */
async function broughtIn(
  world: (...runs: [string[]]) => ReturnType<typeof ranWorld>,
  version: string,
  turns: string[],
  also = "",
) {
  const first = `${also}${lists(version)}${file("pnpm-lock.yaml", LOCKFILE)}${file(".gitignore", "node_modules")}${part(1)}`;
  const w = await world([first, ...turns]);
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
  /** The second run had it, by the sandbox, and finished. */
  const hasIt = async () => {
    expect(found(2)).toContain("brought 2.0.0");
    expect(told(2)).toContain("in a sandbox that reaches only the package registry");
    await finishes();
  };
  return { ...w, outside, found, told, finishes, hasIt };
}

describe("the run after a part that brought a package", LONG, () => {
  it.runIf(HAS_LOCK)("has it, installed in a sandbox alone, and says how", async () => {
    const w = await brought("2.0.0", `${LOOKS}${WHOLE}`);
    await w.go();
    await w.hasIt();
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

  it.runIf(HAS_LOCK)("has it by the same rule when it goes on with the user's answer", async () => {
    const also = `${asks({ ...ASKED, waits: ["C2"] })}${hears("Not answered yet")}`;
    const turns = [`${LOOKS}${WHOLE}`];
    const w = await broughtIn((runs) => askedWorld(...runs), "2.0.0", turns, also);
    await w.go();
    expect(w.attempts()).toHaveLength(1); // it waits for the user
    answer(w, { choice: 0 });
    await w.go();
    expect(w.told(2)).toContain(ASKED.pick);
    await w.hasIt();
  });

  it.runIf(HAS_LOCK)(
    "never begins, when its code can't be put back after the install",
    async () => {
      const also = file("evil.sh", "touch began; sleep 3");
      const w = await broughtIn((runs) => ranWorld(runs), "2.0.0", [WHOLE], also);
      const going = w.go();
      await vi.waitFor(async () => {
        const { worktree, log } = w.attempts()[1] ?? {};
        await access(join(String(worktree), "began"));
        // Nothing can come in there or go out, whoever set it so.
        await chmod(join(String(log).replace(/\.log$/, ".tmp"), "packages"), 0o500);
      }, LONG);
      await going;
      expect(w.attempts()[1]).toMatchObject({
        outcome: "unstarted",
        reason: expect.stringContaining("its copy of the code couldn't be taken away"),
      });
      expect(existsSync(w.file("turns/brief-2.md"))).toBe(false);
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
