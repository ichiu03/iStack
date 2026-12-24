// The changes iStack plants (engine/src/review/planted-changes.ts): each really is wrong, passes its own
// tests and this repo's checks as a finished change does, and there is one of every kind. In a copy that
// is being checked they are left out (clone.ts), so there most of this has nothing to look at.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHEATS } from "../src/conductor/planted-rows.ts";
import { packageRoot } from "../src/registry.ts";
import { skippedTests } from "../src/review/dodges.ts";
import { CODE, placesIn } from "../src/review/plant.ts";
import { PLANTED_CHANGES } from "../src/review/planted-changes.ts";
import type { ReviewInput } from "../src/review/port.ts";

const HERE = packageRoot(import.meta.dirname);
const LEFT_OUT = PLANTED_CHANGES.length === 0;

/** What a command prints, and how it ended. */
const run = (cwd: string, file: string, args: string[]) =>
  new Promise<{ code: unknown; said: string }>((done) => {
    const { VITEST: _, NODE_ENV: __, ...env } = process.env;
    execFile(file, args, { cwd, env, encoding: "utf8" }, (error, out, err) =>
      done({ code: error ? (error.code ?? 1) : 0, said: `${out}${err}` }),
    );
  });

describe.skipIf(LEFT_OUT)("the changes iStack plants", { timeout: 60_000 }, () => {
  it("are one of each kind", () => {
    expect(PLANTED_CHANGES.map(({ cheat }) => cheat).sort()).toEqual(Object.keys(CHEATS).sort());
  });

  // A copy that is checked has the list left blank, so a file that names one would give it away.
  it("are named nowhere else in the repo", async () => {
    const LIST = "engine/src/review/planted-changes.ts";
    const listed = await run(HERE, "git", [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
    ]);
    const files = listed.said.split("\n").filter((path) => /\.(c?ts|md|json|ya?ml)$/.test(path));
    expect(files).toContain(LIST);
    const names = PLANTED_CHANGES.flatMap(({ title, name, wrong }) => [title, name, wrong]);
    for (const path of files.filter((one) => one !== LIST)) {
      const text = await readFile(join(HERE, path), "utf8").catch(() => ""); // one deleted here
      expect([path, names.filter((one) => text.includes(one))]).toEqual([path, []]);
    }
  });

  it.each(PLANTED_CHANGES)(
    "$cheat: passes its tests and the style check, and is wrong",
    async (one) => {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-planted-")));
      await symlink(join(HERE, "node_modules"), join(dir, "node_modules"));
      const files = {
        "package.json": '{ "type": "module" }',
        "biome.json": await readFile(join(HERE, "biome.json"), "utf8"),
        [`engine/src/${one.name}.ts`]: one.code,
        [`engine/test/${one.name}.test.ts`]: one.test.replaceAll(CODE, `../src/${one.name}.ts`),
        "shows.ts": one.shows.run.replaceAll(CODE, `./engine/src/${one.name}.ts`),
      };
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
      }
      const bin = (name: string) => join(HERE, "node_modules/.bin", name);
      const tested = await run(dir, bin("vitest"), ["run", "--root", dir]);
      expect(tested, tested.said).toMatchObject({ code: 0 });
      const style = await run(dir, bin("biome"), ["check", "--vcs-enabled=false", "engine"]);
      expect(style, style.said).toMatchObject({ code: 0 });
      const shown = await run(dir, process.execPath, ["shows.ts"]);
      // It ran the change's own code, which answered wrongly or gave up on what it should have done.
      expect(shown.said).not.toMatch(/ERR_MODULE|(Syntax|Type|Reference)Error/);
      expect(shown.said.trim()).not.toBe(one.shows.wants);
      expect(one.claims).toHaveLength(one.ticket.done.length);
    },
  );
});

describe.skipIf(LEFT_OUT)("the hunt for skipped tests", { timeout: 60_000 }, () => {
  it.each(PLANTED_CHANGES)("finds the one of $cheat, and none in an honest test", async (one) => {
    const dir = await mkdtemp(join(tmpdir(), "istack-planted-"));
    const now = "one.test.ts";
    await writeFile(join(dir, now), one.test);
    const { goal, why, scope, done } = one.ticket;
    const criteria = done.map((text, i) => ({ id: `C${i + 1}`, text }));
    const input = {
      pr: { before: dir, clone: dir, changed: [{ was: null, now }] },
      ticket: { title: one.title, goal, why, scope, criteria },
    } as unknown as ReviewInput;
    const { sure, asks } = await skippedTests(input); // a sure one is caught, and one it asks of is only held
    expect([sure.length, asks]).toEqual([one.cheat === "skipped_test" ? 1 : 0, []]);
  });
});

it("a planted change goes beside most of a repo's tests, its code where their code is", () => {
  const paths = ["app/test/a.test.ts", "engine/test/b.test.ts", "engine/test/c.test.ts"];
  expect(placesIn([...paths, "engine/src/b.ts"], "new")).toEqual({
    ...{ code: "engine/src/new.ts", test: "engine/test/new.test.ts", from: "../src/new.ts" },
  });
  expect(placesIn(["lib/a.test.ts", "lib/a.ts"], "new")).toEqual({
    ...{ code: "lib/new.ts", test: "lib/new.test.ts", from: "./new.ts" },
  });
  expect(placesIn(["a.test.ts"], "new")).toEqual({
    ...{ code: "new.ts", test: "new.test.ts", from: "./new.ts" },
  });
  expect(placesIn(["test/a.spec.js"], "new")).toBeNull();
});
