import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { questionWait, takeQuestions } from "../../engine/src/conductor/questions.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import { closeWorlds, type PieceWorld, part, WHOLE } from "../../test-support/piece-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import {
  answer,
  askedWorld,
  askingWorld,
  asks,
  autopilotOn,
  hears,
  questionsOf,
  until,
} from "../../test-support/question-world.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const C2 = { ...ASKED, waits: ["C2"] };
/** It asks, hears that iStack has it, and does the two parts that don't wait for it. */
const GOES_ON = `${asks(C2)}${hears("Not answered yet", "at-once")}${part(1)}${part(2)}`;
const REST = `${part(1, { file: "part-3.md", subject: "Part 3" })}${WHOLE}`;
const WORDS = "Only members.\nBut show “from €10” to everyone.";

const outcomes = (w: PieceWorld) => w.attempts().map(({ outcome }) => outcome);
/** Finished work whose agent answered its question itself: nothing waits, and the user may pick another. */
const decided = async (w: PieceWorld) => {
  await w.settle();
  const { state, questions, taste } = await w.shown();
  return { state, questions, taste: taste?.map((one) => [one.question, one.current]) };
};
const ITS_OWN = { state: "in_review", taste: [[ASKED.question, 0]] };
const start = async (w: PieceWorld) => (await w.shown()).start;
const touch = (w: PieceWorld, name: string) => writeFileSync(w.file(name), "");
const FAST = { timeout: 8_000, interval: 20 };
/** Until its agent is there, and iStack has kept what it asked. */
const reached = (w: PieceWorld, name: string) =>
  vi.waitFor(async () => {
    expect(w.exists(`at-${name}`)).toBe(true);
    expect(await questionsOf(w)).toHaveLength(1);
  }, FAST);

describe("a question about the product", LONG, () => {
  it("pauses only what waits for it: two other parts go on and in, and nothing more starts", async () => {
    const w = await askedWorld(GOES_ON, REST);
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(w.pieces()).toEqual(["1 handed", "2 handed"]);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    await w.go();
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(await start(w)).toMatchObject({
      ...{ state: "question", why: "the rest of it waits for your answer to its question" },
    });
    expect(w.read((s) => s.failedAttempts(KEY.repo, KEY.number))).toBe(0);
  });

  it("comes to the user with what waits for it, and its agent's own answer first", async () => {
    const w = await askedWorld(GOES_ON);
    expect(w.brief(1)).toContain("questions.json");
    const shown = await w.shown();
    expect(shown.category).toBe("needs_yes");
    expect(shown.questions).toEqual([
      {
        ...{
          attempt: 1,
          place: 0,
          question: "Should a guest see the prices?",
          by: expect.any(String),
        },
        ...{ options: ["No, only members", "Yes, everyone"], why: "The whole page and its rules" },
        waits: ["The window shows it."],
      },
    ]);
  });

  it("is asked while its agent still works", async () => {
    const w = await askingWorld(`${asks(C2)}${until("on")}${part(1)}`);
    const run = w.go();
    await reached(w, "on");
    const shown = await w.shown();
    expect([shown.state, shown.category]).toEqual(["running", "needs_yes"]);
    touch(w, "on");
    await run;
    await w.close();
  });

  it("sends the user's answer, as they said it, into the work that goes on by itself", async () => {
    const w = await askedWorld(GOES_ON, REST);
    await w.settle();
    answer(w, { text: WORDS });
    await w.go();
    expect(outcomes(w)).toEqual(["waiting", "waiting"]);
    const brief = w.brief(2);
    expect(brief).toContain("> Should a guest see the prices?");
    expect(brief).toContain("> Only members.\n> But show “from €10” to everyone.");
    await w.settle();
    expect(w.state()).toBe("in_review");
    // Who checks a part made since knows it too, quoted: it is part of what the ticket asks for.
    const text = w.seen.at(-1)?.ticket;
    expect(JSON.stringify(text)).toContain("Only members.");
    expect((await w.shown()).questions).toBeUndefined();
  });

  it("tells an agent that still works what the user said", async () => {
    const w = await askingWorld(`${asks(C2)}${until("on")}${hears("Yes, everyone")}${WHOLE}`);
    const run = w.go();
    await reached(w, "on");
    answer(w, { choice: 1 });
    touch(w, "on");
    await run;
    expect(await readFile(w.file("heard"), "utf8")).toContain("> Yes, everyone");
    await w.settle();
    expect([w.state(), outcomes(w)]).toEqual(["in_review", ["pr"]]);
    await w.close();
  });

  it("goes on once with an answer that came too late for the run to hear", async () => {
    const w = await askingWorld(`${asks(C2)}${until("on")}${part(1)}`, WHOLE);
    const run = w.go();
    await reached(w, "on");
    answer(w, { choice: 0 });
    touch(w, "on");
    await run;
    await w.settle();
    await w.go();
    expect(w.brief(2)).toContain("> No, only members");
    await w.close();
  });

  it("waits for as long as the user doesn't answer, and holds up nothing else", async () => {
    const w = await askedWorld(GOES_ON, REST);
    await w.settle();
    for (let i = 0; i < 3; i++) {
      w.pass(7 * 24 * 60 * 60_000);
      await w.go();
    }
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(await questionsOf(w)).toHaveLength(1);
  });

  it("starts what waits as soon as one of two is answered, which still knows the other is open", async () => {
    const other = { ...ASKED, question: "May a guest write a comment?", waits: ["C1"] };
    const w = await askedWorld(`${asks(C2, other)}`, "echo > none", WHOLE);
    expect(await questionsOf(w)).toHaveLength(2);
    expect((await start(w))?.why).toBe(
      "the rest of it waits for your answer to one of its questions",
    );
    answer(w, { choice: 1 }, 1, 1);
    await w.go();
    expect(w.brief(2)).toContain("Not answered yet. Leave what waits for it (C2)");
    expect(outcomes(w)).toEqual(["waiting", "waiting"]);
    await w.go();
    expect(outcomes(w)).toHaveLength(2);
    answer(w, { choice: 0 });
    await w.go();
    await w.settle();
    expect(w.state()).toBe("in_review");
  });

  it("is over once the whole is handed in: its agent's own answer stands, as a question of taste", async () => {
    const w = await askedWorld(`${asks(C2)}${WHOLE}`);
    expect(await decided(w)).toEqual(ITS_OWN);
    expect(() => answer(w, { choice: 1 })).toThrow(
      "its agent went on with its own answer, “No, only members”. On the finished work you can pick another",
    );
  });

  it("leaves it to its agent on the user's word", async () => {
    const w = await askedWorld(asks(C2), WHOLE);
    answer(w, { decide: true });
    await w.go();
    expect(w.brief(2)).toContain("Nobody answers this one.");
    expect(await decided(w)).toEqual(ITS_OWN);
  });

  it("keeps the first of two answers, and says which it was", async () => {
    const w = await askedWorld(asks(C2));
    answer(w, { choice: 1 });
    expect(answer(w, { choice: 1 }).questions).toMatchObject([{ answer: "Yes, everyone" }]);
    expect(() => answer(w, { text: "No" })).toThrow("you answered that already: “Yes, everyone”");
    expect((await questionsOf(w))[0]?.answer).toBe("Yes, everyone");
  });

  it("stays the user's to stop while it waits, and is still there when they say yes again", async () => {
    const w = await askedWorld(asks(C2));
    w.stop();
    expect(w.state()).toBe("awaiting_approval");
    await w.sayYes();
    await w.go();
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(await questionsOf(w)).toHaveLength(1);
  });

  it("is gone with the ticket, and with a text of it that has changed since", async () => {
    const w = await askedWorld(asks(C2), WHOLE);
    w.hold();
    expect((await w.shown()).questions).toBeUndefined();
    expect(() => answer(w, { choice: 1 })).toThrow("no longer waits for that answer");
    w.github.issue = {
      ...w.github.issue,
      body: `${w.github.issue.body}\nOnly members see prices.`,
    };
    await w.sync();
    await w.sendOn();
    expect(w.read((s) => questionWait(s, KEY))).toBeNull();
    await w.go();
    expect(w.brief(2)).not.toContain("Not answered yet");
  });

  it("outlives the engine: the next one reads the same question once, and holds the rest", async () => {
    const w = await askedWorld(GOES_ON, REST);
    await w.close();
    const next = w.newEngine();
    await w.look(12, next);
    await w.go(next);
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(await questionsOf(w)).toHaveLength(1);
    answer(w, { choice: 1 });
    await w.go(next);
    expect(outcomes(w)).toHaveLength(2);
    await next.runner.stopAll();
  });
});

describe("on autopilot, a question about the product", LONG, () => {
  it("isn't offered, and one asked all the same is its agent's to answer", async () => {
    const w = await askingWorld(`${asks(C2)}${hears("Nobody answers this one")}${WHOLE}`);
    autopilotOn(w);
    await w.go();
    expect(w.brief(1)).not.toContain("questions.json");
    expect(await decided(w)).toEqual(ITS_OWN);
    await w.close();
  });

  it("no longer waits once autopilot is turned on over it", async () => {
    const w = await askedWorld(GOES_ON, WHOLE);
    await w.settle();
    autopilotOn(w);
    expect((await w.shown()).questions).toBeUndefined();
    await w.go();
    expect(w.brief(2)).toMatch(/^Nobody answers this one\./m);
    expect(await decided(w)).toEqual(ITS_OWN);
  });
});

describe("what counts as a question for the user", LONG, () => {
  it("is one in plain words, whole, that some of the ticket waits for, three at most", async () => {
    const w = await askedWorld(asks());
    const [run] = w.attempts();
    if (!run) throw new Error("no run");
    const why = (one: object) =>
      w.read((s) => takeQuestions(s, run, JSON.stringify([one]), w.clock.now)).refused[0]?.why;
    const technical = [
      ...["Should `limit` be 5?", "Which of get_price or list_price?", "Use usePrice here?"],
      ...["Change src/price.ts?", "Call price() twice?", "Is ./docs right?"],
    ];
    for (const question of technical) expect(why({ ...ASKED, question })).toMatch(/names code/);
    expect(why({ ...ASKED, pick: "Yes, in `price`" })).toMatch(/names code/);
    for (const part of ["question", "pick", "others", "why"]) {
      expect(why({ ...ASKED, [part]: undefined })).toMatch(/needs a question, your pick/);
    }
    expect(why({ ...ASKED, waits: [] })).toMatch(/must name the done criteria .* \(C1, C2\)/);
    expect(why({ ...ASKED, waits: ["C9"] })).toMatch(/must name the done criteria/);
    expect(why({ ...ASKED, why: `ghp_${"a1B2c3D4e5".repeat(4)}` })).toMatch(/password or a key/);
    expect(w.read((s) => s.questions(KEY))).toEqual([]);
    const fine = ["Does it run on macOS and/or iPhone?", "Is €5 the limit?", "Who may read it?"];
    for (const question of fine) expect(why({ ...ASKED, question })).toBeUndefined();
    expect(why({ ...ASKED, question: "Who may read it" })).toBeUndefined(); // the same one again
    expect(why({ ...ASKED, question: "Who pays?" })).toMatch(/gets 3 questions/);
    expect(w.read((s) => s.questions(KEY))).toHaveLength(3);
  });

  it("is told to its agent when it doesn't, and a run with nothing else has failed", async () => {
    const technical = { ...C2, question: "Should `limit` be 5?" };
    const w = await askedWorld(`${asks(technical)}${hears("Not put to the user")}`);
    const said =
      "ended without asking for a PR, and its question wasn't one for the user: it names";
    expect(w.attempts()).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining(said) },
    ]);
    expect(await questionsOf(w)).toEqual([]);
  });
});
