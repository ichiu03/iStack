// A question about the product (questions.ts) and the daily limit: a pause loses no question and no answer, an
// answer starts nothing over the limit, and neither wait is taken for the other.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { HOUR } from "../../test-support/limit-world.ts";
import { atWork, others, pause } from "../../test-support/piece-limit.ts";
import { closeWorlds, type PieceWorld, part, WHOLE } from "../../test-support/piece-world.ts";
import { TICKET_BODY } from "../../test-support/pr-fake.ts";
import { ASKED } from "../../test-support/question-file.ts";
import {
  answer,
  askedWorld,
  asks,
  autopilotOn,
  hears,
  questionsOf,
} from "../../test-support/question-world.ts";
import { isUnanswered } from "../src/conductor/taste.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const BODY = { body: TICKET_BODY };
/** One that all of the ticket waits for, and one more. */
const ALL = { ...ASKED, waits: ["C1", "C2"] };
const MORE = { ...ASKED, question: "May a guest write a comment?", waits: ["C2"] };
const WAITS_FOR_ANSWER = "the rest of it waits for your answer to its question";
const TOLD = "Not answered yet";

const outcomes = (w: PieceWorld) => w.attempts().map(({ outcome }) => outcome);
const start = async (w: PieceWorld) => (await w.shown()).start;
const failures = (w: PieceWorld) => w.read((s) => s.failedTries(KEY.repo, KEY.number));
/** What the user is asked still. */
const open = async (w: PieceWorld) =>
  (await questionsOf(w)).filter((one) => one.answer === undefined).map(({ question }) => question);
/** Its first run has asked `all`, been told that iStack has them, and is at work on the rest. */
const askedAtWork = (all: object[], more: string, ...rest: string[]) =>
  atWork(`${asks(...all)}${hears(TOLD)}${more}`, rest, BODY);

describe("a run paused at the daily limit with questions open", LONG, () => {
  it("keeps them, and its next run is told what was answered meanwhile, and what wasn't", async () => {
    const w = await askedAtWork([ALL, MORE], "", WHOLE);
    await pause(w);
    expect(await open(w)).toEqual([ASKED.question, MORE.question]);
    // It is with the user, who can answer; and what is said of the start is the limit alone.
    expect(await w.shown()).toMatchObject({ category: "needs_yes", state: "approved" });
    answer(w, { text: "Only members." });
    await w.go();
    expect(await start(w)).toMatchObject({
      state: "paused",
      why: expect.stringMatching(/^it is paused: \$200\.\d\d of the daily limit of \$200 is spent/),
    });
    expect(outcomes(w)).toEqual(["paused"]);

    w.pass(12 * HOUR);
    // One is open still, but the run was cut short, so it has more to do than what waits for that.
    await w.go();
    const brief = w.brief(2);
    expect(brief).toContain("Nothing went wrong: you were only paused.");
    expect(brief).toContain("> Only members.");
    expect(brief).toContain(`> ${MORE.question}\n\n${TOLD}. Leave what waits for it (C2)`);
    expect(failures(w)).toBe(0);
  });

  it("goes on by itself while nothing is answered, and only then may wait for the user", async () => {
    const w = await askedAtWork([ALL], "", "exit 0\n");
    await pause(w);
    w.pass(12 * HOUR);
    await w.go();
    expect(outcomes(w)).toEqual(["paused", "waiting"]);
    expect(await start(w)).toMatchObject({ state: "question", why: WAITS_FOR_ANSWER });
    expect(failures(w)).toBe(0);
  });

  it("keeps them while the parts it handed in land, until a run hands in the whole without an answer", async () => {
    const w = await askedAtWork([MORE], part(1), WHOLE);
    await pause(w);
    w.pass(12 * HOUR);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(await open(w)).toEqual([MORE.question]);
    await w.go();
    await w.settle();
    expect([w.state(), outcomes(w)]).toEqual(["in_review", ["paused", "pr"]]);
    expect(w.read((s) => isUnanswered(s, KEY))).toBe(true);
  });

  it("goes on with its agent's own answer when autopilot has come to cover it", async () => {
    const w = await askedAtWork([ALL], "", WHOLE);
    await pause(w);
    autopilotOn(w);
    expect(await questionsOf(w)).toEqual([]);
    await w.go();
    expect((await start(w))?.state).toBe("paused");
    w.pass(12 * HOUR);
    await w.go();
    expect(w.brief(2)).toMatch(/^Nobody answers this one\./m);
    expect(w.brief(2)).toContain(`> ${ASKED.pick}`);
  });
});

describe("an answer that comes while the daily limit is reached", LONG, () => {
  it("waits for room, and then goes into the work, whose run has no limit of its own", async () => {
    const w = await askedWorld(asks(ALL), WHOLE);
    others(w, 200);
    await w.go();
    // Until then it is the answer that holds it, which the user can give.
    expect(await start(w)).toMatchObject({ state: "question", why: WAITS_FOR_ANSWER });
    answer(w, { text: "Only members." });
    await w.go();
    await w.go();
    expect(await start(w)).toMatchObject({
      state: "daily_limit",
      why: expect.stringMatching(/^\$200\.\d\d is spent today and the daily limit is \$200;/),
    });
    expect(outcomes(w)).toEqual(["waiting"]); // which is no pause: it goes on in its turn
    w.pass(12 * HOUR);
    await w.go();
    expect(w.brief(2)).toContain("> Only members.");
    expect(w.brief(2)).toContain("The run has no time or money limit of its own.");
    expect(failures(w)).toBe(0);
  });

  it("isn't needed for room: a day with room still waits for the user", async () => {
    const w = await askedWorld(asks(ALL), WHOLE);
    others(w, 200);
    await w.go();
    w.pass(24 * HOUR);
    await w.go();
    expect((await start(w))?.state).toBe("question");
    expect(w.attempts()).toHaveLength(1);
  });
});
