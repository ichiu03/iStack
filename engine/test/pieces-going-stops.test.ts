// What holds for small pull requests after their run holds while it works too (piece-going.ts): the user's
// stop, their hand on GitHub, a changed ticket, the daily limit, questions, a trivial change, the clean-up.
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  become,
  failed,
  going,
  goOn,
  hears,
  isGoing,
  nextKnowsTwo,
  partThen,
  told,
  until,
} from "../../test-support/going-world.ts";
import { HOUR, wait } from "../../test-support/limit-world.ts";
import { others, pause } from "../../test-support/piece-limit.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { TICKET_BODY } from "../../test-support/pr-fake.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { answer, asks, questionsOf } from "../../test-support/question-world.ts";
import { AutopilotWatch } from "../src/conductor/autopilot-watch.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";
import type { PieceRow } from "../src/conductor/piece-rows.ts";
import type { PiecesDeps } from "../src/conductor/pieces.ts";
import { NEEDS_USER_LABEL } from "../src/conductor/run.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
// Put together here, so that no scan of this file takes it for one.
const SECRET = `AKIA${"Q7".repeat(8)}`;
const opens = (w: PieceWorld) => w.github.writes.filter((one) => one.startsWith("opens"));
/** Looks a few times, which changes nothing. */
const stays = async (w: PieceWorld, pieces: string[]) => {
  await w.look(3);
  expect(w.pieces()).toEqual(pieces);
};

describe("a run the user stops with parts out", LONG, () => {
  it("lands nothing more until their next yes, and then goes on from what is in", async () => {
    const w = await going([`${partThen(1, "two")}${part(2)}`, ALL_IN], "two");
    w.github.ci("Part 1", "pending");
    await become(w, ["1 open"]);
    await w.engine.runner.stopRun(KEY);
    expect(w.attempts()).toMatchObject([{ outcome: "stopped" }]);
    expect(w.state()).toBe("awaiting_approval");
    w.github.ci("Part 1", "green");
    await stays(w, ["1 open"]);
    await w.sayYes();
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    await w.go();
    expect(w.brief(2)).toContain("1 small part of the work is in it already");
  });

  it("hands in none that wasn't taken yet", async () => {
    // It looks as rarely as for real, so not before the stop.
    const w = await going([`${part(1)}${until("end")}`], "end", { partsMs: undefined });
    await w.engine.runner.stopRun(KEY);
    await stays(w, []);
    expect(opens(w)).toEqual([]);
  });
});

describe("a ticket that may not go on as its run works", LONG, () => {
  it("has nothing landed once its text changed, and is asked for a new yes after the run", async () => {
    const w = await going([partThen(1, "end")], "end");
    w.github.before = () => {
      throw new Error("connection reset");
    };
    await expect.poll(() => w.pieces(), { timeout: 20_000 }).toEqual(["1 handed"]);
    w.github.before = () => {};
    w.github.issue = { ...w.github.issue, body: "Something else now." };
    await w.sync();
    await stays(w, ["1 handed"]);
    expect(opens(w)).toEqual([]);
    expect(w.state()).toBe("running");
    await goOn(w, "end");
    await w.look();
    expect(w.state()).toBe("awaiting_approval");
    expect(opens(w)).toEqual([]);
  });

  it.each([
    {
      ...{ how: "pushed to a part", is: "theirs", why: "someone else pushed to small pull" },
      does: (w: PieceWorld) => w.github.push(pieceOf(1, 1)),
    },
    {
      ...{ how: "closed one", is: "theirs", why: "someone else closed small pull request #201" },
      does: (w: PieceWorld) => w.github.change(201, { state: "CLOSED" }),
    },
    {
      ...{
        how: "put a secret in one",
        is: "no",
        why: "its PR #201 holds what looks like a secret",
      },
      does: (w: PieceWorld) => w.github.change(201, { body: SECRET }),
    },
  ])(
    "is the user's when someone $how: its run hears so, and no more goes in",
    async ({ is, why, does }) => {
      const w = await going([`${partThen(1, "two")}${partThen(2, "end")}${WHOLE}`], "two");
      // Before its check, which the test then lets run.
      w.github.ci("Part 1", "pending");
      await become(w, ["1 open"]);
      does(w);
      w.github.ci("Part 1", "green");
      await become(w, [`1 ${is}`]);
      await hears(w, "Commit all you have and end your run now.");
      expect(told(w)).not.toContain(SECRET);
      expect([w.state(), w.seen]).toEqual(["running", []]);
      await goOn(w, "two", "end");
      await become(w, [`1 ${is}`, "2 stopped"]);
      await goOn(w, "end");
      await w.look(2);
      expect(w.state()).toBe("needs_user");
      expect(w.route()).toContain(why);
      expect(opens(w)).toHaveLength(1);
      expect(w.github.writes.at(-1)).toBe(`labels 7 --add-label ${NEEDS_USER_LABEL}`);
    },
  );
});

describe("the check of a part as its run works", LONG, () => {
  it("is stopped once its ticket's text changed, and says nothing", async () => {
    const w = await going([partThen(1, "end")], "end");
    const { reviewer } = w;
    let stopped = false;
    reviewer.review = async ({ signal }) => {
      const aborted = once(signal, "abort");
      w.github.issue = { ...w.github.issue, body: "Something else now." };
      await w.sync();
      void w.engine.pieces.poll();
      await aborted;
      stopped = true;
      throw new Error("stopped");
    };
    const looked = () => w.look().then(() => stopped);
    await expect.poll(looked, { timeout: 20_000 }).toBe(true);
    expect(w.pieces()).toEqual(["1 open"]);
    expect(w.subjects(OWN)).toEqual([]);
    isGoing(w);
  });
});

describe("the daily limit as a run works", LONG, () => {
  it("pauses it with nothing lost, and opens no part twice once it goes on", async () => {
    const w = await going([`${partThen(1, "two")}${partThen(2, "end")}`, ALL_IN], "two");
    await become(w, ["1 landed"]);
    w.github.ci("Part 2", "pending");
    await goOn(w, "two", "end");
    await become(w, ["1 landed", "2 open"]);
    await pause(w);
    w.github.ci("Part 2", "green");
    await stays(w, ["1 landed", "2 open"]);
    expect(w.seen).toHaveLength(1);
    w.pass(12 * HOUR);
    await nextKnowsTwo(w);
    expect(opens(w)).toEqual([
      `opens ${pieceOf(1, 1)} into ${OWN}`,
      `opens ${pieceOf(1, 2)} into ${OWN}`,
      `opens ${OWN} into main`,
    ]);
    expect(failed(w)).toBe(0);
  });

  it("stops a check that goes on then, for no try, and begins none while it is reached", async () => {
    const w = await going([`${part(1)}${until("end")}`], "end");
    let begun = 0;
    let stopped = 0;
    w.reviewer.review = async ({ signal }) => {
      begun++;
      const aborted = once(signal, "abort");
      others(w, 200);
      await aborted;
      stopped++;
      throw new Error("stopped");
    };
    await expect.poll(() => w.look().then(() => stopped), wait).toBe(1);
    await w.engine.runner.idle();
    expect(w.attempts()).toMatchObject([{ outcome: "paused" }]);
    const { started_at } = w.rows()[0] as PieceRow;
    w.pass(60_000);
    await stays(w, ["1 open"]);
    expect(begun).toBe(1);
    // Not claimed either, for the limit to stop it again.
    expect(w.rows()).toMatchObject([{ tries: 0, started_at }]);
    expect(failed(w)).toBe(0);
  });

  it("lands a part whose yes was noted before it was reached", async () => {
    const w = await going([`${part(1)}${until("end")}`], "end");
    // Its yes is noted, and no step is taken after that until the limit is reached.
    let isReached = false;
    const { deps } = w.engine.pieces as unknown as { deps: PiecesDeps };
    deps.holds = async () => (w.pieces()[0] === "1 landing" && !isReached ? "it waits" : null);
    await become(w, ["1 landing"]);
    others(w, 200);
    isReached = true;
    await become(w, ["1 landed"]);
    await w.engine.runner.idle();
    expect(w.attempts()).toMatchObject([{ outcome: "paused" }]);
  });
});

describe("a question for the user as parts land", LONG, () => {
  /** A run with a question, whose three parts were answered `ago` before it ended, once its ticket was looked at. */
  async function endedAfter(ago: number) {
    const turn = `${asks({ ...ASKED, waits: ["C2"] })}${part(1)}${part(2)}${partThen(3, "end")}`;
    const w = await going([turn, ALL_IN], "end", { body: TICKET_BODY });
    await become(w, ["1 landed", "2 landed", "3 landed"]);
    w.pass(ago);
    await goOn(w, "end");
    await w.settle();
    expect(await questionsOf(w)).toHaveLength(1);
    await w.go();
    return w;
  }

  it("has no wait when the run may have ended before it heard of all three", async () => {
    const w = await endedAfter(110_000);
    expect(w.attempts()).toHaveLength(2);
  });

  it("goes its own way: the parts land, and the ticket waits for the answer at the end", async () => {
    // It ended for the question, not to hear of its part.
    const w = await endedAfter(HOUR);
    expect(w.attempts()).toHaveLength(1);
    expect((await w.shown()).start?.state).toBe("question");
    answer(w, { choice: 0 });
    await w.go();
    expect(w.attempts()).toHaveLength(2);
  });
});

describe("what its agent says of the whole while it works", LONG, () => {
  it.each([
    ["is trivial", "trivial.md", "in_review", [`opens ${OWN} into main`]],
    ["has a problem in its ticket", "ticket-problem.md", "needs_user", []],
  ])("has no small pull request when it %s", async (_, file, state, opened) => {
    const says = `echo 'One word was there twice.' > "$box/${file}"\n`;
    const bad = `printf '{' > "$box/pieces/2.json"\n`;
    const turn = `${says}${part(1)}${bad}${until("end")}rm "$box/pieces/2.json"\n${WHOLE}`;
    const w = await going([turn], "end");
    // The look that saw the second was at the first too.
    await hears(w, "`2.json` wasn't taken");
    expect(w.pieces()).toEqual([]);
    await goOn(w, "end");
    expect([w.pieces(), w.state(), opens(w)]).toEqual([[], state, opened]);
  });
});

describe("autopilot on a ticket whose run hands in parts", LONG, () => {
  it("stays on as they land, and is over once the ticket is the user's", async () => {
    const w = await going([`${partThen(1, "two")}${partThen(2, "end")}`], "two");
    const { repo, number } = KEY;
    const on_at = w.clock.now.toISOString();
    w.read((store) =>
      store.startAutopilot({ id: "a", repo, on_at, bed: false, words: null }, [number]),
    );
    const night = new AutopilotWatch({ runner: w.engine.runner, repo });
    const isOn = async () => {
      await night.poll();
      return w.read((store) => store.autopilot(repo)) !== undefined;
    };
    await become(w, ["1 landed"]);
    expect(await isOn()).toBe(true);
    w.github.ci("Part 2", "pending");
    await goOn(w, "two", "end");
    await become(w, ["1 landed", "2 open"]);
    w.github.push(pieceOf(1, 2));
    await become(w, ["1 landed", "2 theirs"]);
    expect(await isOn()).toBe(true); // its run is still at it
    await goOn(w, "end");
    expect([w.state(), await isOn()]).toEqual(["needs_user", false]);
  });
});

describe("the clean-up beside a run that works", LONG, () => {
  it("leaves what it handed in, and its copy", async () => {
    const w = await going([`${part(1)}${part(2)}${until("end")}${WHOLE}`], "end");
    w.github.ci("Part 1", "pending");
    await become(w, ["1 open", "2 handed"]);
    w.pass(8 * 24 * HOUR);
    const cleanups = new Cleanups({ runner: w.engine.runner, temp: w.file("no-temp") });
    await cleanups.look();
    await cleanups.look();
    w.pass(-8 * 24 * HOUR);
    w.github.ci("Part 1", "green");
    await become(w, ["1 landed", "2 landed"]);
    isGoing(w);
    await goOn(w, "end");
    await w.settle();
    expect(w.state()).toBe("in_review");
  });
});
