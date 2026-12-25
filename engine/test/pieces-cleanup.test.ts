// Cleaning up (cleanup.ts) beside a ticket whose small pull requests are on their way: what still waits for
// its turn, or went into the big one, is nowhere else, so it stays until the ticket is over, and goes then.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { answer, askedWorld, asks } from "../../test-support/question-world.ts";
import { CLOSED_MS, Cleanups } from "../src/conductor/cleanup.ts";
import { UNNAMED } from "../src/conductor/isolation.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const DAY_MS = 24 * 60 * 60_000;
const HANDED = "refs/istack/pieces/7-1";

const mirrorOf = (w: PieceWorld) => w.file(`mirrors/${KEY.repo}.git`);
/** What the mirror still names of the ticket's runs. */
const kept = (w: PieceWorld) =>
  execFileSync("git", ["-C", mirrorOf(w), "for-each-ref", "--format=%(refname)", "refs/istack"])
    .toString()
    .split("\n")
    .filter(Boolean);
/** The clean-up looks twice, the second time once all that was no longer named may be freed too. */
async function cleans(w: PieceWorld) {
  const cleanups = new Cleanups({ runner: w.engine.runner, temp: w.file("no-temp") });
  await cleanups.look();
  const unnamed = join(mirrorOf(w), UNNAMED);
  if (existsSync(unnamed)) utimesSync(unnamed, new Date(0), new Date(0));
  await cleanups.look();
}
const isIn = async (w: PieceWorld, subjects: string[]) => {
  await w.settle();
  expect(w.state()).toBe("in_review");
  expect(w.subjects(OWN)).toEqual(subjects);
};
/** The user closes its issue, which the engine then reads and routes by. */
async function closes(w: PieceWorld) {
  const closedAt = new Date(w.clock.now.getTime() - CLOSED_MS - 60_000).toISOString();
  w.github.issue = { ...w.github.issue, state: "CLOSED", closedAt };
  await w.sync();
  await w.look(2);
}
const asked = (w: PieceWorld) => w.read((store) => store.keptSaved(KEY));

describe("the clean-up leaves alone", LONG, () => {
  it("what was handed in, while a part waits for its check, and takes the run's copy", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}${WHOLE}`]);
    await cleans(w);
    await w.look();
    expect(w.pieces()).toEqual(["1 open", "2 handed"]);
    await cleans(w);
    expect(kept(w)).toContain(HANDED);
    expect(readdirSync(w.file(`work/${KEY.repo}`))).toEqual([]);
    await isIn(w, ["Part 1", "Part 2", "The rest"]);
  });

  it("the same of a ticket that waits a week for the user's yes", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}${WHOLE}`]);
    await w.look(2);
    w.hold();
    w.pass(7 * DAY_MS);
    await cleans(w);
    expect(kept(w)).toContain(HANDED);
    await w.sayYes();
    await isIn(w, ["Part 1", "Part 2", "The rest"]);
  });

  it("the same of a ticket that waits a week for the user's answer to its agent", async () => {
    const w = await askedWorld(`${asks({ ...ASKED, waits: ["C2"] })}${part(1)}${part(2)}`, WHOLE);
    // Its conversation, and a copy that holds work nothing else has, as an engine that died would leave it.
    const talk = w.file("talk.jsonl");
    writeFileSync(talk, "{}\n");
    const { conversations } = w.engine.runner;
    await conversations.save({ ...KEY, attempt: 1 }, talk);
    const copy = w.file(`work/${KEY.repo}/issue-7-1`);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=w", "-c", "user.email=w@example.com", ...args]);
    git("clone", "-q", w.github.origin, copy);
    git("-C", copy, "commit", "-q", "--allow-empty", "-m", "Only here");
    const all = async () => {
      await cleans(w);
      await w.engine.runner.dropConversations();
      expect(kept(w)).toEqual(expect.arrayContaining([HANDED, "refs/istack/saved/7-1"]));
      expect(existsSync(copy)).toBe(true);
      expect(asked(w)).toBeUndefined();
      expect(await conversations.tickets()).toEqual([KEY]);
    };
    w.pass(7 * DAY_MS);
    await all();
    await w.settle();
    await all();
    answer(w, { choice: 1 });
    await w.go();
    expect(w.brief(2)).toContain(ASKED.others[0]);
    await isIn(w, ["Part 1", "Part 2", "The rest"]);
  });

  it("a part that goes in with the big pull request", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    w.github.ci("Part 1", "cancelled");
    await w.look();
    await w.look();
    expect(w.rows()).toMatchObject([{ state: "folded" }]);
    await cleans(w);
    expect(kept(w)).toContain(HANDED);
    await isIn(w, ["Part 1", "The rest"]);
  });

  it("the ticket's own branch, between two of its runs", async () => {
    const w = await ranWorld([part(1), ALL_IN]);
    await w.settle();
    await cleans(w);
    await w.go();
    await isIn(w, ["Part 1", "Put the ticket's small pull requests in one"]);
  });
});

describe("the clean-up takes them", LONG, () => {
  it("once the ticket has merged", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.settle();
    await cleans(w);
    expect(kept(w)).toContain(HANDED);
    w.read((store) => store.setState(KEY.repo, 7, "merged", w.clock.now));
    await cleans(w);
    expect(kept(w)).toEqual([]);
  });

  it("once its issue was closed, and first asks about what GitHub never got", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}`]);
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed", "2 handed"]);
    // Whatever else was saved of it.
    execFileSync("git", ["-C", mirrorOf(w), "update-ref", "-d", "refs/istack/saved/7-1"]);
    await closes(w);
    await cleans(w);
    expect(asked(w)).toMatchObject({ what: "1 commit", choice: null });
    expect(kept(w)).toContain(HANDED);
    w.read((store) => store.answerSaved(KEY, asked(w)?.print ?? "", "delete"));
    await cleans(w);
    expect(kept(w)).toEqual([]);
  });

  it("without asking, when GitHub has all of it in small pull requests", async () => {
    const w = await ranWorld([part(1)]);
    await w.look();
    expect(w.pieces()).toEqual(["1 open"]);
    await closes(w);
    // Their branches may be gone by then: GitHub keeps what was in a pull request.
    w.github.git("update-ref", "-d", "refs/heads/istack/7/piece/1-1");
    await cleans(w);
    expect(asked(w)).toBeUndefined();
    expect(kept(w)).toEqual([]);
  });
});
