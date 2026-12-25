// A question about the product beside what else a ticket waits for: the outside reviewer's word, its small
// pull requests, and the merge of the big one. One answer never stands for another.
import { afterEach, describe, expect, it } from "vitest";
import { switchOf } from "../../test-support/autopilot-world.ts";
import { KEY } from "../../test-support/cant-do-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { OUTSIDER, type OutsiderWorld, outsiderWorld } from "../../test-support/outsider-world.ts";
import { asSeven, closeWorlds, OWN, part, WHOLE } from "../../test-support/piece-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { answer, askedWorld, asks, hears } from "../../test-support/question-world.ts";
import { ROUTES } from "../src/api.ts";
import { UNANSWERED } from "../src/conductor/merges.ts";
import { pickLate } from "../src/conductor/questions.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { draftedTaste, isUnanswered } from "../src/conductor/taste.ts";

const LONG = { timeout: 60_000 };
const C2 = { ...ASKED, waits: ["C2"] };
const QUESTION = {
  ...{ question: ASKED.question, options: [ASKED.pick, "Yes, everyone"] },
  ...{ why: "All of it", waits: ["C1"] },
};
const AT = "2026-12-24T12:00:00Z";
/** The ticket's run asked the user that, of its text as they approved it. */
function asked(store: TicketStore, number = KEY.number) {
  const run = { repo: FAKE_REPO, number, attempt: 1 };
  store.askUser(run, QUESTION, store.approvedBody(FAKE_REPO, number)?.hash ?? "", AT);
  return { ...run, place: 0 };
}

let m: (MergeWorld & Partial<OutsiderWorld>) | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
  await closeWorlds();
});

describe("a question and the outside reviewer, whom the user is asked about too", LONG, () => {
  /** #7 is the user's over the outside reviewer, which left only words. */
  async function overSeat() {
    const o = await outsiderWorld();
    m = o;
    await o.set("on");
    await o.w.review();
    o.outsider.review("COMMENTED", { body: "Hm." });
    await o.look();
    expect(o.state()).toBe("needs_user");
    return o;
  }
  /** And #8's agent waits for an answer. */
  async function both() {
    const o = await overSeat();
    const db = o.w.file("conductor.db");
    sqlOn(
      db,
      `${asSeven(db, 8)} UPDATE tickets SET state = 'approved' WHERE number = 8;
        UPDATE attempts SET outcome = 'waiting', pr = NULL WHERE number = 8;`,
    );
    o.w.inStore((store) => asked(store, 8));
    /** What each waits for, as the board has it. */
    const waits = async () =>
      Object.fromEntries(
        (await o.w.board()).tickets.map(({ number, category, outside, questions }) => [
          number,
          [category, outside?.login, questions?.map((one) => one.answer ?? "open")],
        ]),
      );
    return { o, waits };
  }
  const SEAT = ["needs_yes", OUTSIDER, undefined];
  const OPEN = ["needs_yes", undefined, ["open"]];

  it("each show under Needs you, and an answer to the question settles nothing of the review", async () => {
    const { o, waits } = await both();
    expect(await waits()).toEqual({ 7: SEAT, 8: OPEN });
    const said = { repo: FAKE_REPO, number: 8, attempt: 1, place: 0, text: "Only members." };
    expect((await o.ask("POST", ROUTES.conductorAnswer, said)).status).toBe(200);
    expect(await waits()).toEqual({ 7: SEAT, 8: ["working", undefined, ["Only members."]] });
    expect((await o.catchUp()).waiting).toMatchObject([{ number: 7, for: "stopped" }]);
  });

  it.each(["without", "ask"] as const)(
    "the user's word on that review (%s) answers no question",
    async (how) => {
      const { o, waits } = await both();
      expect((await o.settle(how)).status).toBe(200);
      expect((await waits())[8]).toEqual(OPEN);
      const report = await o.catchUp();
      expect(report.waiting).toMatchObject([{ number: 8, for: "question" }]);
      expect(report.summary).toContain("1 waits for you (1 to answer)");
    },
  );

  it("on one ticket: an answer that came late waits until the review is settled, and settles none itself", async () => {
    const o = await overSeat();
    o.w.inStore((store) => {
      store.answerQuestion(asked(store), "Yes, everyone", AT);
      store.keepTastes({ ...o.w.key, attempt: 1 }, [QUESTION]);
      pickLate(store, FAKE_REPO, o.now());
    });
    expect(await o.shown()).toMatchObject({ state: "needs_user", outside: { login: OUTSIDER } });
    await o.settle("without");
    await o.look();
    // It isn't merged without that answer in it either.
    expect(await o.shown()).toMatchObject({ state: "in_review", run: { merge_wait: UNANSWERED } });
    o.w.inStore((store) => pickLate(store, FAKE_REPO, o.now()));
    expect((await o.shown())?.taste).toMatchObject([{ picked: 1, went: "queued" }]);
  });
});

describe("the big pull request of a ticket with a question open", LONG, () => {
  it("isn't opened, while the parts that don't wait go in as usual", async () => {
    const first = `${asks(C2)}${hears("Not answered yet")}${part(1)}${part(2)}`;
    const w = await askedWorld(first, WHOLE); // what a run that starts over the open question would do
    await w.settle();
    await w.go();
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect(w.github.prs.map(({ base }) => base)).toEqual([OWN, OWN]);
    expect([w.state(), w.attempts().length]).toEqual(["approved", 1]);
  });

  it("hears an answer given while its parts wait to go in, in the next run", async () => {
    const w = await askedWorld(`${asks(C2)}${hears("Not answered yet")}${part(1)}`, WHOLE);
    await w.look();
    expect(w.pieces()).toEqual(["1 open"]);
    answer(w, { text: "Only <!-- members" });
    await w.settle();
    await w.go();
    expect(w.brief(2)).toContain("> Only < !-- members");
    await w.settle();
    expect([w.state(), w.read((s) => isUnanswered(s, KEY))]).toEqual(["in_review", false]);
  });

  it("stands on its agent's own answer when that asked for it all the same, which the user is told", async () => {
    const w = await askedWorld(`${asks(C2)}${hears("Not answered yet")}${part(1)}${WHOLE}`);
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.read((s) => isUnanswered(s, KEY))).toBe(true);
  });
});

describe("finished work whose agent went on without the user's answer", LONG, () => {
  /** Its pull request is reviewed and merging by itself is on; the question was over as said. */
  async function finished(over: (store: TicketStore, key: ReturnType<typeof asked>) => void) {
    m = await mergeWorld();
    await m.set("on");
    m.w.inStore((store) => {
      over(store, asked(store));
      store.keepTastes({ ...KEY, attempt: 1 }, [QUESTION]);
    });
    await m.w.review();
    await m.merges.poll();
    return m;
  }
  const passed = (store: TicketStore, key: ReturnType<typeof asked>) =>
    store.settleQuestion(key, AT, true);

  it("is the user's to merge, and says so", async () => {
    const { w, state, asked: merges, catchUp } = await finished(passed);
    expect([state(), merges()]).toEqual(["in_review", []]);
    const [ticket] = (await w.board()).tickets;
    expect(ticket).toMatchObject({
      ...{ state: "in_review", run: { merge_wait: UNANSWERED } },
      taste: [{ question: ASKED.question, current: 0, asked: true }],
    });
    expect((await catchUp()).waiting).toMatchObject([
      { number: 7, for: "check", not_merged: `Not merged: ${UNANSWERED}.` },
    ]);
  });

  it("isn't merged either when that shows only while its merge is being decided", async () => {
    m = await mergeWorld();
    const { w, github, merges, state } = m;
    await m.set("on");
    const key = w.inStore((store) => {
      store.keepTastes({ ...KEY, attempt: 1 }, [QUESTION]);
      return asked(store);
    });
    await w.review();
    let shows = 0;
    github.before = async (args) => {
      if (!args.some((arg) => arg.includes("/files"))) return;
      shows += 1;
      w.inStore((store) => passed(store, key));
    };
    await merges.poll();
    expect([shows > 0, state(), m.asked()]).toEqual([true, "in_review", []]);
  });

  it("merges by itself when the user had its agent decide", async () => {
    const { state } = await finished((store, key) => store.settleQuestion(key, AT));
    expect(state()).toBe("merged");
  });

  it("merges by itself once autopilot covers it, which waits for no answer", async () => {
    const world = await finished(passed);
    await switchOf(world).press();
    world.pass(60 * MINUTE);
    await world.merges.poll();
    expect(world.state()).toBe("merged");
  });

  it("puts neither its words nor the user's into a new ticket so that they hide what follows", async () => {
    const { w } = await finished(passed);
    const options = ["No <!--", "Yes --> <!-- all"];
    w.inStore((store) => {
      store.keepTastes({ ...KEY, attempt: 1 }, []);
      sqlOn(
        w.file("conductor.db"),
        `UPDATE tastes SET question = 'Who? <!--', options = '${JSON.stringify(options)}'`,
      );
      const { draft } = draftedTaste(store, KEY, { attempt: 1, place: 0, choice: 1 });
      expect(draft.body).not.toMatch(/<!--|-->/);
      expect(draft.body).toContain("Who? < !--");
    });
  });
});
