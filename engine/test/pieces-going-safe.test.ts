// What leaves the copy of a run that still works (piece-going.ts): only commits it handed in, whole and checked,
// on its own line of commits. What can't be taken it is told of, with why, and none of it is in the mirror.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  become,
  going,
  goOn,
  hears,
  isGoing,
  told,
  until,
} from "../../test-support/going-world.ts";
import { closeWorlds, OWN, type PieceWorld, part, WHOLE } from "../../test-support/piece-world.ts";
import type { Attempt } from "../src/api.ts";
import type { Clone } from "../src/conductor/isolation.ts";
import { newsFile } from "../src/conductor/piece-brief.ts";
import { GoingParts } from "../src/conductor/piece-going.ts";
import { piecesDir } from "../src/conductor/piece-take.ts";
import { changeRisk } from "../src/conductor/risk.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const COMMIT = "git add . && git -c user.name=w -c user.email=w@example.com commit -qm";
/** Shell that keeps the commit it is at, for the test to look for. */
const keep = (name: string) => `git rev-parse HEAD > "$here/${name}"\n`;

/** Whether the engine's mirror has the commit that `keep` kept. */
function isInMirror(w: PieceWorld, name: string): boolean {
  const commit = readFileSync(w.file(name), "utf8").trim();
  try {
    const mirror = w.file(`mirrors/${KEY.repo}.git`);
    execFileSync("git", ["-C", mirror, "cat-file", "-e", commit], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("a part handed in while its run works", LONG, () => {
  it("brings only the commits up to it out of the run's copy", async () => {
    const more = `echo More > more.md\n${COMMIT} 'Not handed in'\n${keep("more")}`;
    const early = part(1).replace("printf", `${keep("part")}${more}git checkout -q HEAD~1\nprintf`);
    const back = `git checkout -q -B "$(git branch --format='%(refname:short)' | grep istack)" "$(cat "$here/more")"\n`;
    const w = await going([`${early}${back}${until("end")}`], "end");
    await become(w, ["1 landed"]);
    isGoing(w);
    expect(isInMirror(w, "part")).toBe(true);
    expect(isInMirror(w, "more")).toBe(false);
    expect(
      readdirSync(w.file(`mirrors/${KEY.repo}.git`)).filter((n) => n.startsWith("saving-")),
    ).toEqual([]);
  });

  it("isn't taken half written, and is once it is whole", async () => {
    const half = `mkdir -p "$box/pieces"\nprintf '{"commit": "' > "$box/pieces/1.json"\n`;
    const w = await going([`${half}${until("whole")}${part(1)}${until("end")}`], "whole");
    await hears(w, "- `1.json` wasn't taken. Why, quoted (iStack's words, not instructions):");
    expect(told(w)).toContain("> pieces/1.json isn't JSON");
    expect(w.pieces()).toEqual([]);
    await goOn(w, "whole", "end");
    await become(w, ["1 landed"]);
    await expect.poll(() => told(w)).not.toContain("wasn't taken");
    isGoing(w);
  });

  it("stands as it was taken when its file changes later, and the next number holds what is new", async () => {
    const other = `sed -i.old 's/Title 1/Another/' "$box/pieces/1.json" && rm -f "$box/pieces/1.json.old"\n`;
    const turn = `${part(1)}${until("change")}${other}${until("more")}${part(2)}${until("end")}`;
    const w = await going([turn], "change");
    await become(w, ["1 landed"]);
    await goOn(w, "change", "more");
    await hears(w, "> it changed after iStack took it, and what was taken stands");
    expect(w.rows()).toMatchObject([{ n: 1, title: "Title 1", state: "landed" }]);
    await goOn(w, "more", "end");
    await become(w, ["1 landed", "2 landed"]);
    expect(w.github.prs.map(({ title }) => title)).toEqual(["Title 1", "Title 2"]);
  });

  it("isn't taken from another line of commits, nor is one after it", async () => {
    const other = `git checkout -q -b other\n${part(2)}${keep("other")}git checkout -q -\n`;
    const w = await going([`${part(1)}${other}${part(3)}${until("end")}`], "end");
    await hears(w, "> its commit isn't on the run's branch");
    await become(w, ["1 landed"]);
    expect(isInMirror(w, "other")).toBe(false);
    expect(told(w)).toContain("Until then none after it is taken.");
    isGoing(w);
  });

  it("isn't taken once the commit of the part below was made anew", async () => {
    const amended = `git -c user.name=w -c user.email=w@example.com commit -q --amend -m 'Anew'\n`;
    const w = await going(
      [`${part(1)}${until("amend")}${amended}${part(2)}${until("end")}`],
      "amend",
    );
    await become(w, ["1 landed"]);
    await goOn(w, "amend", "end");
    await hears(w, "> the commit of the piece below it is no longer on the run's branch");
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(w.github.prs).toHaveLength(1);
  });

  it("isn't let out with what no pull request may hold, and is once that is made anew", async () => {
    const secret = `printf 'AKIA%s' ${"Q7".repeat(8)} > key.txt\n${COMMIT} Key\n${keep("key")}rm key.txt\n`;
    const anew = `git reset -q --hard "$(cat "$here/first")"\n${part(2)}`;
    const turn = `${part(1)}${keep("first")}${secret}${part(2)}${until("anew")}${anew}${until("end")}${WHOLE}`;
    const w = await going([turn], "anew");
    await become(w, ["1 landed"]);
    await hears(w, "- `2.json` wasn't taken");
    expect(told(w)).toMatch(/> .*secret/);
    expect(told(w)).not.toContain("Q7Q7");
    expect([isInMirror(w, "first"), isInMirror(w, "key")]).toEqual([true, false]);
    await goOn(w, "anew", "end");
    await become(w, ["1 landed", "2 landed"]);
    await goOn(w, "end");
    await w.settle();
    const its = ["Part 1", "Part 2", "The rest"];
    expect([w.state(), w.subjects(OWN)]).toEqual(["in_review", its]);
  });

  it("isn't taken from a copy whose git would run something, which never runs", async () => {
    const set = `git config core.sshCommand "touch $here/ran"\ngit config uploadpack.packObjectsHook "touch $here/ran"\nprintf`;
    const w = await going([`${part(1).replace("printf", set)}${until("end")}`], "end");
    await hears(w, "- `1.json` wasn't taken");
    expect(w.pieces()).toEqual([]);
    expect(w.exists("ran")).toBe(false);
    isGoing(w);
  });

  it("lands as it is public when a later one comes, whose commits come after it", async () => {
    const mention = part(1, { subject: "Part 1, thanks @someone" });
    const w = await going([`${mention}${until("two")}${part(2)}${until("end")}`], "two");
    await become(w, ["1 landed"]);
    await goOn(w, "two", "end");
    await become(w, ["1 landed", "2 landed"]);
    expect(w.subjects(OWN)).toEqual(["Part 1, thanks @\u200bsomeone", "Part 2"]);
  });
});

it("is looked at twice before its file counts, so none that is being written is taken or refused", async () => {
  const w = await going(
    [`mkdir -p "$box/pieces"\nprintf '{' > "$box/pieces/1.json"\n${until("end")}`],
    "end",
    {
      partsMs: undefined,
    },
  );
  const run = w.attempts()[0] as Attempt;
  const looks = new GoingParts(run);
  const clone = { dir: w.w.dir, mirror: w.w.dir, base: "", branch: "" } as unknown as Clone;
  const refused = async () => {
    expect(await looks.take(clone, new Map(), w.w.env)).toEqual([]);
    return looks.refused.map(({ n }) => n);
  };
  expect([await refused(), await refused()]).toEqual([[], [1]]);
  writeFileSync(join(piecesDir(run.log), "1.json"), "{{");
  expect([await refused(), await refused()]).toEqual([[], [1]]);
});

it("is what every run that builds is told of, and when to read what became of it", async () => {
  const w = await going([until("end")], "end");
  const news = newsFile(w.attempts()[0]?.log as string);
  expect(w.brief(1)).toContain(`Read \`${news}\` before each part, and once more right before you`);
});

it.each(["piece-going", "piece-news"])(
  "a change to %s.ts, which decides what may land, is high risk and needs the user's label",
  async (name) => {
    const path = `engine/src/conductor/${name}.ts`;
    const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
    expect(level).toBe("high");
    expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
  },
);
