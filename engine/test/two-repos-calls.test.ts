// What a call hears of, with two repos on (engine/src/alfred/call-file.ts and the skill's whose.sh): the files
// the engine leaves for it are one set per repo, and the folder the call is in says which it is told of.
import { execFileSync } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { REPO } from "../../test-support/alfred-world.ts";
import { approvalsWorld } from "../../test-support/autopilot-world.ts";
import { written } from "../../test-support/problems-world.ts";
import { seedProblem } from "../../test-support/review-seed.ts";
import { callCopy } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { callFile } from "../src/alfred/call-file.ts";

const SECOND = "octo/second";
const SCRIPTS = { timeout: 60_000 };
let x: RoughWorld;
let theirs: string;
beforeEach(async () => {
  x = await roughWorld();
  theirs = await callCopy(x.file("theirs"), "Octo/Second");
  await writeFile(x.file("settings"), `repo.${SECOND}=on\n`);
});
afterEach(() => x.close());

const SEEDS: Record<string, string> = { [REPO]: "OURS", [SECOND]: "THEIRS" };
/** One draft from an agent in each repo, written for the next call. */
async function draftsInBoth() {
  await x.answer([
    { answer: written({}, { Goal: "OURS, corrected." }) },
    { answer: written({}, { Goal: "THEIRS, corrected." }) },
  ]);
  for (const [repo, words] of Object.entries(SEEDS)) {
    x.store((s) => seedProblem(s, { repo, number: 7, title: words, body: "It." }, x.w.dir, words));
    const problems = x.problemsOf({ repo, own: REPO });
    await problems.poll();
    await problems.idle();
    await problems.poll();
  }
}
/** What the script says to a call in each repo's copy. */
async function heard(name: string) {
  const said: string[] = [];
  for (const copy of [x.call.copy, theirs]) {
    const home = x.call.copy;
    x.call.copy = copy;
    said.push((await x.script(name, [])).said);
    x.call.copy = home;
  }
  return said;
}

it("keeps iStack's own files where they were, and another repo's in a folder of its own", () => {
  const settingsFile = "/home/me/.istack/settings";
  const at = (repo: string, own?: string) => callFile("rough.md", { settingsFile, repo, own });
  expect(at(REPO)).toBe("/home/me/.istack/rough.md");
  expect(at("Owner/Repo", REPO)).toBe("/home/me/.istack/rough.md");
  expect(at("Octo/Second", REPO)).toBe("/home/me/.istack/calls/octo/second/rough.md");
});

it("tells a call the drafts of its own repo, never the other's", SCRIPTS, async () => {
  await draftsInBoth();
  const [ours, others] = await heard("agent-drafts.sh");
  expect(ours).toContain("OURS, corrected.");
  expect(ours).not.toMatch(/THEIRS|octo/i);
  expect(others).toContain("THEIRS, corrected.");
  expect(others).not.toContain("OURS");
});

it(
  "tells a call the rough versions of its own repo, and opens only their pages",
  SCRIPTS,
  async () => {
    const mine = await x.ask("--build", "Our list");
    const home = x.call.copy;
    x.call.copy = theirs;
    const other = await x.ask("--build", "Their list");
    x.call.copy = home;
    expect(await x.look()).toMatchObject([{ id: mine, title: "Our list" }]);
    // What waits for the other repo is said, and not whose it is: this may be told in a public one.
    const waits =
      "What a call asked for waits until iStack is on its repo: it is for another of your repos, and iStack is on owner/repo.";
    expect(x.rough.look().left).toBe(waits);
    const second = x.engine({ repo: SECOND, own: REPO });
    await x.look(second);
    const [ours, others] = await heard("rough.sh");
    expect(ours).toContain("Our list");
    expect(ours).not.toMatch(/Their list|octo/i);
    expect(others).toContain("Their list");
    expect(others).not.toContain("Our list");
    expect(await x.say("--open", other)).toEqual({
      ...{ code: 1, said: `${other} is of another repo than this call's.` },
    });
  },
);

it("takes nothing asked in a copy of both repos for iStack's own", SCRIPTS, async () => {
  const both = x.call.copy;
  execFileSync("git", ["-C", both, "remote", "add", "from", `git@github.com:${SECOND}.git`]);
  execFileSync("git", ["-C", both, "remote", "add", "too", "git@github.com:octo/third.git"]);
  // As an older script leaves it, which knows of no other repo.
  await x.look();
  const ask = { id: "rough-0000000a", does: "make", kind: "sketch", title: "It", ask: "Which?" };
  await writeFile(x.file("ask"), JSON.stringify({ ...ask, repo: `${REPO}\n${SECOND}` }));
  execFileSync("mkdir", ["-p", x.file("rough-asked")]);
  execFileSync("mv", [x.file("ask"), x.file("rough-asked/1.json")]);
  expect(await x.look()).toEqual([]);
  expect(await x.claude.calls()).toEqual([]);
  await access(x.file("rough-asked/1.json"));
});

it(
  "hears nothing of iStack's own autopilot in another repo's copy, or a doubtful one, which can still turn it off",
  SCRIPTS,
  async () => {
    const w = await approvalsWorld();
    x.call.port = `${w.port}`;
    const autopilot = async (...args: string[]) => {
      const { code, said } = await x.script("autopilot.sh", args);
      return [code, said];
    };
    try {
      await w.approve(7);
      const [, ours] = await autopilot();
      expect(ours).toContain("Say this back, and wait for their yes:");
      const version = /^Version: (\w+)$/m.exec(String(ours))?.[1] ?? "";
      x.call.copy = theirs;
      const refused = async (why: string, ...calls: string[][]) => {
        for (const args of calls) {
          const [code, said] = await autopilot(...args);
          expect([code, said]).toEqual([1, expect.stringContaining(why)]);
          expect(said).not.toMatch(/#7|Autopilot is o/);
        }
      };
      const asks = [[], ["--on", version, "I'm going to bed"]];
      // This engine knows no second repo, and never takes what is asked for that one as asked for its own.
      await w.turnOn({ bed: false });
      await refused(`this engine works on ${REPO}, not ${SECOND}`, ...asks, ["--off"]);
      expect((await w.view()).on).toMatchObject({ bed: false });
      await writeFile(x.file("settings"), "repo.octo=on\n");
      await refused("line 1 of the settings file", ...asks);
      expect((await w.view()).on).toMatchObject({ bed: false });
      await w.start(7); // it goes on once autopilot is off, which only a call known to be iStack's own hears
      const [code, said] = await autopilot("--off");
      expect([code, said]).toEqual([0, expect.stringMatching(/^Autopilot is off\.$/m)]);
      expect(said).toContain("That is for iStack's own tickets alone.");
      expect(said).not.toContain("#7");
      expect((await w.view()).on).toBeNull();
    } finally {
      await w.close();
    }
  },
);

it(
  "says nothing in a copy of two of the repos, or while the settings can't be read",
  SCRIPTS,
  async () => {
    await writeFile(x.file("agent-drafts.md"), "OURS\n");
    await writeFile(x.file("rough.md"), "OURS\n");
    const both = async (why: string) => {
      for (const name of ["agent-drafts.sh", "rough.sh"]) {
        const { code, said } = await x.script(name, []);
        expect([name, code, said]).toEqual([name, 1, expect.stringContaining(why)]);
        expect(said).not.toContain("OURS");
      }
      const asked = await x.script("rough.sh", ["--build", "It", x.file("drafts")], "Which?");
      expect([asked.code, asked.said]).toEqual([1, expect.stringContaining(why)]);
    };
    await writeFile(x.file("settings"), `repo.${SECOND}=on\nrepo.octo/third=off\n`);
    execFileSync("git", ["-C", theirs, "remote", "add", "too", "git@github.com:octo/third.git"]);
    x.call.copy = theirs;
    await both("a copy of two of your repos");
    await writeFile(x.file("settings"), `voice=on\nrepo.${SECOND}=yes\n`);
    await both("line 2 of the settings file is not one iStack can read");
    expect(await readFile(x.file("drafts/rough.txt"), "utf8").catch(() => "")).toBe("");
  },
);
