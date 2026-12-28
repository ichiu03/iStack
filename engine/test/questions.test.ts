import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import type { QuestionAnswer } from "../../engine/src/api.ts";
import {
  endQuestions,
  mayAsk,
  pickLate,
  questionWait,
  takeQuestions,
  withAnswers,
} from "../../engine/src/conductor/questions.ts";
import { changeRisk } from "../../engine/src/conductor/risk.ts";
import type { TicketStore } from "../../engine/src/conductor/store.ts";
import { keepLeft } from "../../engine/src/conductor/taste.ts";
import { ticketText } from "../../engine/src/review/claude.ts";
import { reviewTicket } from "../../engine/src/review/gather.ts";
import type { ReviewInput } from "../../engine/src/review/port.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import { asLeftByADeadEngine, sqlOn } from "../../test-support/one-owner-world.ts";
import {
  ALL_IN,
  closeWorlds,
  type PieceWorld,
  part,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { TICKET_BODY } from "../../test-support/pr-fake.ts";
import { ASKED } from "../../test-support/question-file.ts";
import {
  answer,
  askedWorld,
  askingWorld,
  asks,
  autopilotOff,
  autopilotOn,
  hears,
  questionsOf,
  until,
} from "../../test-support/question-world.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const C2 = { ...ASKED, waits: ["C2"] };
/** One that all of the ticket waits for. */
const ALL = { ...ASKED, waits: ["C1", "C2"] };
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
/** Its run, which the user answers while it works. */
async function answeredMidway(w: PieceWorld, said: QuestionAnswer) {
  const run = w.go();
  await reached(w, "on");
  answer(w, said);
  touch(w, "on");
  await run;
}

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
    await answeredMidway(w, { choice: 1 });
    expect(await readFile(w.file("heard"), "utf8")).toContain("> Yes, everyone");
    await w.settle();
    expect([w.state(), outcomes(w)]).toEqual(["in_review", ["pr"]]);
    await w.close();
  });

  it("goes on once with an answer that came too late for the run to hear", async () => {
    const w = await askingWorld(`${asks(C2)}${until("on")}${part(1)}`, WHOLE);
    await answeredMidway(w, { choice: 0 });
    await w.settle();
    await w.go();
    expect(w.brief(2)).toContain("> No, only members");
    await w.close();
  });

  it("goes on with an answer given while it worked also when its run then had nothing to hand in", async () => {
    const w = await askingWorld(`${asks(ALL)}${until("on")}`, WHOLE);
    await answeredMidway(w, { choice: 0 });
    expect(outcomes(w)).toEqual(["waiting"]);
    await w.go();
    expect(outcomes(w)).toEqual(["waiting", "pr"]);
    await w.close();
  });

  it("changes the finished work to an answer its run never heard, once", async () => {
    const w = await askedWorld(`${asks(C2)}${WHOLE}`, "echo > none");
    // As one given in the moment between that run's last look and its end.
    sqlOn(
      w.file("conductor.db"),
      "UPDATE questions SET by = 'user', answer = 'Only the cheapest'; DELETE FROM tastes",
    );
    const [run] = w.attempts();
    if (!run) throw new Error("no run");
    const how = {
      pr: true,
      well: true,
      handed: false,
      wrote: null,
      now: w.clock.now.toISOString(),
    };
    const left = w.read((s) => endQuestions(s, run, how));
    const options = ["No, only members", "Yes, everyone", "Only the cheapest"];
    expect(left).toEqual([{ question: ASKED.question, options }]);
    w.read((s) => keepLeft(s, run, left));
    expect(w.state()).toBe("in_review");
    const look = () => w.read((s) => pickLate(s, KEY.repo, w.clock.now));
    look();
    expect(w.state()).toBe("approved");
    expect((await w.shown()).taste).toMatchObject([{ current: 0, picked: 2, went: "queued" }]);
    w.hold();
    look();
    expect([w.state(), (await w.shown()).taste?.[0]?.picked]).toEqual(["in_review", undefined]);
  });

  it("leaves finished work as it is when its run heard the answer", async () => {
    const w = await askingWorld(`${asks(C2)}${until("on")}${hears("Yes, everyone")}${WHOLE}`);
    await answeredMidway(w, { choice: 1 });
    w.read((s) => pickLate(s, KEY.repo, w.clock.now));
    expect(w.state()).toBe("in_review");
    expect((await w.shown()).taste).toBeUndefined();
    await w.close();
  });

  it("is what who checks the big pull request is told too, under what the ticket decided", async () => {
    const w = await askedWorld(asks(ALL));
    answer(w, { text: WORDS });
    const told = () => {
      const body = w.read((s) => withAnswers(s, KEY, TICKET_BODY)) ?? "";
      const facts = { number: 7, title: "T", type: null, risk: "low", size: "small" };
      return ticketText({ ticket: reviewTicket({ ...facts, body }) } as ReviewInput);
    };
    expect(told()).toMatch(
      /## Decided since[\s\S]*> Should a guest[\s\S]*The user answered:\n\n> Only members\./,
    );
    expect(told()).toContain("C2. The window shows it.");
    w.hold();
    const body = `${w.github.issue.body}\nOnly members see prices.`;
    w.github.issue = { ...w.github.issue, body };
    await w.sync();
    await w.sendOn();
    expect(told()).toContain("before the ticket was changed: where they differ, the ticket counts");
  });

  it("holds back no part that got a no, and no run that was cut short or had more to hand in", async () => {
    const no = await askedWorld(`${asks(C2)}${part(1)}`, REST);
    no.answers["Title 1"] = "fix";
    await no.settle();
    expect(no.pieces()).toEqual(["1 no"]);
    await no.go();
    expect(no.brief(2)).toContain('"Title 1", got a no.');
    const secret = `echo "ghp_${"a1B2c3D4e5".repeat(4)}" >> "$box/pr-body.md"\n`;
    for (const ends of [`${part(2)}exit 1\n`, `${part(2)}${part(3)}`, `${WHOLE}${secret}`]) {
      const w = await askedWorld(`${asks(C2)}${part(1)}${ends}`, "echo > none");
      expect(outcomes(w)).toEqual(["waiting"]);
      await w.settle();
      await w.go();
      expect(outcomes(w)).toHaveLength(2);
    }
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
    answer(w, { choice: 0 });
    // Both stay where they were, so no press lands on another one.
    expect((await questionsOf(w)).map(({ place }) => place)).toEqual([0, 1]);
    await w.go();
    expect(w.brief(2)).toContain("Not answered yet. Leave what waits for it (C1)");
    expect(outcomes(w)).toEqual(["waiting", "waiting"]);
    await w.go();
    expect(outcomes(w)).toHaveLength(2);
    answer(w, { choice: 1 }, 1, 1);
    await w.go();
    await w.settle();
    expect(w.state()).toBe("in_review");
  });

  it("isn't in the work when it came after the pull request's text: that is changed to it by itself", async () => {
    const change = `echo Everyone. > rest.md; git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'Show them'\n`;
    const w = await askingWorld(
      `${asks(C2)}${WHOLE}${until("on")}${hears("Yes, everyone")}`,
      `${change}${ALL_IN}`,
    );
    await answeredMidway(w, { choice: 1 });
    expect([w.state(), outcomes(w)]).toEqual(["in_review", ["pr"]]);
    w.read((s) => pickLate(s, "octo/another", w.clock.now));
    expect(w.state()).toBe("in_review");
    await w.engine.starts.poll();
    expect(w.state()).toBe("approved");
    expect((await w.shown()).taste).toMatchObject([{ current: 0, picked: 1, went: "queued" }]);
    await w.go();
    expect(w.brief(2)).toContain("The user picked: Yes, everyone");
    expect((await w.shown()).taste).toMatchObject([{ current: 1 }]);
    await w.close();
  });

  it("lets no run end with nothing done of what doesn't wait: that is a failed try, and it still waits", async () => {
    const w = await askedWorld(asks(C2), `${asks(C2)}echo half > page.md\n`, asks(C2));
    const reason = expect.stringContaining(
      "did nothing of what doesn't wait for the user's answer",
    );
    expect(w.attempts()).toMatchObject([{ outcome: "failed", reason }]);
    expect(await questionsOf(w)).toMatchObject([{ question: ASKED.question }]);
    expect(await start(w)).not.toMatchObject({ state: "question" });
    await w.go();
    expect(w.brief(2)).toContain("Not answered yet. Leave what waits for it (C2)");
    // That one left work, which is saved for the next.
    expect(outcomes(w)).toEqual(["failed", "waiting"]);
    expect((await start(w))?.state).toBe("question");
  });

  it("is over once the whole is handed in: its agent's own answer stands, as a question of taste", async () => {
    const w = await askedWorld(`${asks(C2)}${WHOLE}`);
    expect(await decided(w)).toEqual(ITS_OWN);
    expect(() => answer(w, { choice: 1 })).toThrow(
      "its agent went on with its own answer, “No, only members”. On the finished work you can pick another",
    );
  });

  it("is over too when the engine stops as that pull request is opened", async () => {
    const w = await askingWorld(`${asks(C2)}${WHOLE}`);
    let stopped: Promise<unknown> | undefined;
    w.github.before = (args) => {
      if (args[1] === "create") stopped = w.engine.runner.stopAll();
    };
    await w.go();
    await stopped;
    expect(outcomes(w)).toEqual(["orphaned"]);
    expect(await decided(w)).toEqual(ITS_OWN);
  });

  it("leaves it to its agent on the user's word", async () => {
    const w = await askedWorld(asks(ALL), WHOLE);
    answer(w, { decide: true });
    await w.go();
    expect(w.brief(2)).toContain("Nobody answers this one.");
    expect(await decided(w)).toEqual(ITS_OWN);
  });

  it("keeps the first of two answers, and says which it was", async () => {
    const w = await askedWorld(asks(ALL));
    answer(w, { choice: 1 });
    expect(answer(w, { choice: 1 }).questions).toMatchObject([{ answer: "Yes, everyone" }]);
    expect(() => answer(w, { text: "No" })).toThrow("you answered that already: “Yes, everyone”");
    expect((await questionsOf(w))[0]?.answer).toBe("Yes, everyone");
  });

  it("stays the user's to stop while it waits, and is still there when they say yes again", async () => {
    const w = await askedWorld(asks(ALL));
    w.stop();
    expect(w.state()).toBe("awaiting_approval");
    await w.sayYes();
    await w.go();
    expect(outcomes(w)).toEqual(["waiting"]);
    expect(await questionsOf(w)).toHaveLength(1);
  });

  it("is gone with the ticket, and with a text of it that has changed since", async () => {
    const w = await askedWorld(asks(ALL), WHOLE);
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
    asLeftByADeadEngine(w.file("conductor.db"), 1);
    const next = w.newEngine();
    const taken = await next.runner.recover();
    await next.runner.idle();
    expect(taken).toBe(1);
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

  it("is no reason to end with nothing done, and that is a failed try", async () => {
    const w = await askingWorld(asks(ALL));
    autopilotOn(w);
    await w.go();
    expect(w.attempts()).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("ended without asking for a PR") },
    ]);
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

  it("is the user's again once autopilot is off, but for one its agent has answered", async () => {
    const other = { ...ASKED, question: "May a guest write a comment?", waits: ["C2"] };
    const w = await askingWorld(asks(C2), asks(C2, other));
    autopilotOn(w);
    await w.go();
    autopilotOff(w);
    await w.go();
    const open = (await questionsOf(w)).filter((one) => one.answer === undefined);
    expect(open.map(({ question }) => question)).toEqual([other.question]);
    await w.close();
  });
});

it("a change to what checkers are told of an answer is high risk and needs the user's label", async () => {
  const path = "engine/src/conductor/questions.ts";
  const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
  expect([level, protectedChanges(`M\0${path}\0`).length]).toEqual(["high", 1]);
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
      ...[
        "Move app/src/window?",
        "Should docs/plans hold it?",
        "Rename notes.md?",
        "Keep start.js?",
      ],
    ];
    for (const question of technical) expect(why({ ...ASKED, question })).toMatch(/names code/);
    expect(why({ ...ASKED, pick: "Yes, in `price`" })).toMatch(/names code/);
    for (const part of ["question", "pick", "others", "why"]) {
      expect(why({ ...ASKED, [part]: undefined })).toMatch(/needs a question, your pick/);
    }
    expect(why({ ...ASKED, waits: [] })).toMatch(/must name the done criteria .* \(C1, C2\)/);
    expect(why({ ...ASKED, waits: ["C9"] })).toMatch(/must name the done criteria/);
    expect(why({ ...ASKED, why: `ghp_${"a1B2c3D4e5".repeat(4)}` })).toMatch(/password or a key/);
    // Only as the user would read it.
    expect(why({ ...ASKED, why: `AKIA${"Q7ZP"}**${"4LMN8RST2VWX"}**` })).toMatch(
      /password or a key/,
    );
    const long = /may have 300 characters and an answer 120/;
    expect(why({ ...ASKED, question: `${"Is it so ".repeat(34)}?` })).toMatch(long);
    expect(why({ ...ASKED, pick: "Yes, ".repeat(25) })).toMatch(long);
    expect(why({ ...ASKED, others: ["No", "Yes, ".repeat(25)] })).toMatch(long);
    const before = process.cpuUsage();
    expect(why({ ...ASKED, question: "a-".repeat(30_000) })).toMatch(long);
    expect(why({ ...ASKED, why: `src/price.ts ${"a-".repeat(30_000)}` })).toMatch(/names code/);
    expect(process.cpuUsage(before).user / 1_000).toBeLessThan(1_000);
    expect(w.read((s) => s.questions(KEY))).toEqual([]);
    const fine = [
      "Does it run on macOS and/or iPhone?",
      "Is €5 the limit?",
      "Does Next.js export it?",
    ];
    for (const question of fine) expect(why({ ...ASKED, question })).toBeUndefined();
    expect(why({ ...ASKED, question: "Does next.js export it" })).toBeUndefined(); // the same one again
    expect(why({ ...ASKED, question: "Who pays?" })).toMatch(/gets 3 questions/);
    expect(w.read((s) => s.questions(KEY))).toHaveLength(3);
  });

  it("is for a run that builds the ticket alone", async () => {
    const w = await askedWorld(asks());
    const [run] = w.attempts();
    if (!run) throw new Error("no run");
    expect(w.read((s) => mayAsk(s, run))).toBe(true);
    expect(w.read((s) => mayAsk(s, { ...run, fix_pr: 9 }))).toBe(false);
    const only: ((s: TicketStore) => void)[] = [
      (s) => s.noteTasteRun(run),
      (s) => s.startPlan(run),
      (s) => {
        s.keepLastLook(run, "It passed.");
        s.claimLastLook(run);
      },
    ];
    for (const note of only) {
      const its = await askedWorld(asks());
      its.read(note);
      expect(its.read((s) => mayAsk(s, run))).toBe(false);
    }
  });

  it.each([
    ["one question", JSON.stringify(C2)],
    ["a comma too many", `[${JSON.stringify(C2)},]`],
    ["a fence", `\`\`\`json\n[${JSON.stringify(C2)}]\n\`\`\``],
  ])(
    "is no file that isn't a list, such as %s: its agent is told, and the next run too",
    async (_, text) => {
      const put = `cat > "$box/questions.json" <<'ASKS'\n${text}\nASKS\n`;
      const w = await askedWorld(`${put}${hears("it isn't a JSON list")}${part(1)}`, WHOLE);
      expect(await questionsOf(w)).toEqual([]);
      await w.settle();
      await w.go();
      expect(w.brief(2)).toContain("> (the whole file)\n\nWhy: it isn't a JSON list");
    },
  );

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
