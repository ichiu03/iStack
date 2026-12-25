// Small pull requests and the daily limit, the only limit there is: what their checks cost counts in the day,
// a check waits for room and is stopped at the limit with nothing used up, one that passed lands all the same,
// and a run that is paused with parts handed in loses none of them.
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { HOUR, message, wait } from "../../test-support/limit-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceOptions,
  type PieceWorld,
  part,
  pieceOf,
  pieceWorld,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { outbox } from "../src/conductor/claude-worker.ts";
import { dayStart } from "../src/conductor/day-spend.ts";
import type { Reviewer, ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const TWO = `${part(1)}${part(2)}`;
let own: PieceWorld | undefined;
afterEach(async () => {
  await closeWorlds();
  await own?.close();
  own = undefined;
});

/** Other work of now cost `usd`. */
const others = (w: PieceWorld, usd: number) =>
  w.read((store) => {
    const at = w.clock.now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
  });
const setLimit = (w: PieceWorld, on: "on" | "off") =>
  writeFile(w.file("settings"), `daily_limit=${on}\n`);
/** What the day `w` is in has spent. */
const today = (w: PieceWorld) => w.read((store) => store.spentSince(dayStart(w.clock.now)));

type Check = (input: ReviewInput) => Promise<unknown>;
/** Has the first check that starts be `check`, and each after it as the world has them. */
function firstCheck(w: PieceWorld, check: Check) {
  const { reviewer } = w;
  const as = reviewer.review.bind(reviewer);
  let first = true;
  reviewer.review = (input, started) => {
    if (!first) return as(input, started);
    first = false;
    w.seen.push(input);
    return check(input) as ReturnType<Reviewer["review"]>;
  };
}

/** A check that has cost $0.50 and goes on until it is stopped; `then` is what happens meanwhile. */
const goesOn =
  (then: () => void): Check =>
  async ({ spent, signal }) => {
    spent?.(0.5);
    then();
    await once(signal, "abort");
    throw new Error("stopped");
  };

/** A world whose first run has handed in `turn` and is at work still; the runs after it do `rest`. */
async function atWork(turn: string, rest: string[], options?: PieceOptions) {
  const w = await pieceWorld([`${turn}exec sleep 600\n`, ...rest], options);
  own = w;
  w.pass(60_000);
  await w.engine.starts.poll();
  await w.engine.starts.idle();
  const last = turn.lastIndexOf("/pieces/");
  const name = turn.slice(last + "/pieces/".length).split(".")[0];
  const run = () => w.attempts().at(-1);
  await expect
    .poll(() => existsSync(join(outbox(run()?.log ?? ""), "pieces", `${name}.json`)), wait)
    .toBe(true);
  return w;
}

describe("what the check of a small pull request costs", FLOW, () => {
  it("counts as it goes, each part of it on the day it was spent, and once", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    const runs = today(w);
    const days: number[] = [];
    firstCheck(w, async ({ spent }) => {
      spent?.(2);
      days.push(today(w));
      w.pass(24 * HOUR);
      spent?.(5);
      days.push(today(w));
      throw new Error("it couldn't tell");
    });
    await w.look();
    expect(days).toEqual([runs + 2, 3]);
    expect(w.rows()).toMatchObject([{ state: "open", usd: 5 }]);
    // Checked again the same day: the first is an earlier one of the same part by then.
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(today(w)).toBe(3 + 1);
    w.pass(-24 * HOUR);
    expect(w.read((store) => store.spentSince(dayStart(w.clock.now)))).toBe(runs + 5 + 1); // from then on
  });

  it("stays at what was last seen of it when nobody can say, also once it is checked again", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    const runs = today(w);
    firstCheck(w, async ({ spent }) => {
      spent?.(0.7);
      throw new Error("it died");
    });
    await w.look();
    expect(today(w)).toBeCloseTo(runs + 0.7);
    // As an engine that is gone left the next one.
    const db = w.file("conductor.db");
    sqlOn(db, "UPDATE pieces SET state = 'checking', tries = 0, owner_pid = 1073741824, usd = 0.9");
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(today(w)).toBeCloseTo(runs + 0.9 + 1);
  });
});

describe("the check of a small pull request at the daily limit", FLOW, () => {
  it("doesn't start without room, and its ticket says so, until there is", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    others(w, 200);
    await w.look(3);
    await w.go();
    expect(w.seen).toHaveLength(0);
    expect(w.rows()).toMatchObject([{ state: "open", tries: 0, usd: 0 }]);
    expect((await w.shown()).start).toMatchObject({
      state: "piece",
      why: expect.stringMatching(
        /^small pull request #201 is in its checks on GitHub, and then waits for a fresh agent's check: \$200\.00 is spent today and the daily limit is \$200$/,
      ),
    });
    await setLimit(w, "off");
    await w.settle();
    expect(w.state()).toBe("in_review");
  });

  it("is stopped, and done again once there is room, with nothing used up", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    const signals: AbortSignal[] = [];
    firstCheck(w, (input) => {
      signals.push(input.signal);
      return goesOn(() => others(w, 200))(input);
    });
    // The one try left to a part that nobody could tell of yet.
    sqlOn(w.file("conductor.db"), "UPDATE pieces SET tries = 1 WHERE n = 1");
    await w.look();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(w.rows()).toMatchObject([{ state: "open", tries: 1, usd: 0.5 }, { state: "handed" }]);
    w.pass(3 * HOUR); // longer than its CI may take
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open", "2 handed"]);
    expect(w.seen).toHaveLength(1);
    expect(w.state()).toBe("approved");
    expect(w.read((store) => store.failedTries(KEY.repo, KEY.number))).toBe(0);
    w.pass(12 * HOUR);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect(w.state()).toBe("in_review");
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 203 }]);
  });

  it("makes its ticket the user's when it was stopped two days in a row", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    for (const state of ["approved", "needs_user"]) {
      firstCheck(
        w,
        goesOn(() => others(w, 200)),
      );
      await w.look();
      expect(w.state()).toBe(state);
      w.pass(24 * HOUR);
    }
    expect(w.route()).toMatch(
      /^the check of small pull request #201 doesn't fit in a day: .* raise the limit or switch it off$/,
    );
    await w.look(2);
    expect(w.seen).toHaveLength(2);
    // The user has it, raises the limit and sends it on again: all is as for any other.
    await setLimit(w, "off");
    await w.sendOn();
    expect(w.state()).toBe("approved");
  });

  it("isn't needed for what red CI says, which costs nothing", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    w.github.ci("Part 1", "red");
    others(w, 200);
    await w.look(2);
    expect(w.rows()).toMatchObject([{ state: "no", usd: 0 }]);
    expect(w.seen).toHaveLength(0);
  });

  it("isn't needed any more for one that passed: it lands, as that costs nothing", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    // It passed, and GitHub was away as it was to land.
    const { before } = w.github;
    w.answers["Title 1"] = async () => {
      w.github.before = () => {
        throw new Error("connection reset");
      };
      return "ship";
    };
    await w.look();
    expect(w.pieces()).toEqual(["1 landing"]);
    w.github.before = before;
    others(w, 200);
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "The rest"]);
    expect(w.state()).toBe("in_review"); // the big one is open too
  });
});

describe("a run paused at the daily limit that had handed in parts", FLOW, () => {
  it("loses none, opens none twice, and goes on from what landed, in the same conversation", async () => {
    const w = await atWork(TWO, [`${part(3)}${WHOLE}`]);
    const { claudeProjects } = w.engine.runner.deps;
    const folder = join(claudeProjects, "clone");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${w.attempts()[0]?.session}.jsonl`), message("m1", 1000));
    others(w, 200);
    await w.engine.runner.idle();
    expect(w.attempts()).toMatchObject([{ outcome: "paused", pr: null }]);
    expect(w.pieces()).toEqual(["1 handed", "2 handed"]);
    await w.look(2);
    await w.go();
    expect([w.state(), w.pieces()]).toEqual(["approved", ["1 open", "2 handed"]]);
    expect((await w.shown()).start?.state).toBe("piece");
    expect(w.attempts()).toHaveLength(1);

    w.pass(12 * HOUR);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect((await w.shown()).start?.state).toBe("paused"); // until the next look
    await w.go();
    const brief = w.brief(2);
    expect(brief).toContain("Nothing went wrong: you were only paused.");
    expect(brief).toContain("2 small parts of the work are in it already");
    await w.settle();
    expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["paused", "pr"]);
    expect(w.read((store) => store.failedTries(KEY.repo, KEY.number))).toBe(0);
    expect(w.github.prs.map(({ head, base, state }) => [head, base, state])).toEqual([
      [pieceOf(1, 1), OWN, "MERGED"],
      [pieceOf(1, 2), OWN, "MERGED"],
      [pieceOf(2, 3), OWN, "MERGED"],
      [OWN, "main", "OPEN"],
    ]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "Part 3", "The rest"]);
  });

  it("goes on before work that hasn't begun, once they are answered", async () => {
    const w = await atWork(part(1), [ALL_IN]);
    others(w, 200);
    await w.engine.runner.idle();
    w.another(8);
    sqlOn(
      w.file("conductor.db"),
      `PRAGMA foreign_keys = OFF;
        UPDATE attempts SET outcome = 'failed' WHERE number = 8; UPDATE pieces SET state = 'landed' WHERE number = 8;
        INSERT INTO starts (repo, number, id, due_at) VALUES ('${KEY.repo}', 8, 'eight', '2026-12-01')`,
    );
    w.pass(12 * HOUR);
    await w.look(3);
    expect(w.pieces()).toEqual(["1 landed"]);
    const due = w.read((store) => store.dueStarts(KEY.repo, w.clock.now));
    expect(due.map(({ number, wait: held }) => [number, held])).toEqual([
      [7, "paused"],
      [8, null],
    ]);
  });

  it("doesn't use up one of the ten rounds on its yes", async () => {
    const w = await atWork(part(1), [ALL_IN]);
    others(w, 200);
    await w.engine.runner.idle();
    // As if nine others had each handed in parts before it, and this were the next.
    const columns =
      "repo, number, agent, model, effort, minutes, usd_budget, branch, worktree, log, session, owner_pid, owner_started, started_at, ended_at";
    const nine = Array.from({ length: 9 }, (_, i) => `SELECT ${i + 1} AS a`).join(" UNION ");
    sqlOn(
      w.file("conductor.db"),
      `PRAGMA foreign_keys = OFF;
        UPDATE attempts SET attempt = 10; UPDATE pieces SET attempt = 10;
        INSERT INTO attempts (attempt, outcome, ${columns})
          SELECT a, 'waiting', ${columns} FROM attempts, (${nine})`,
    );
    w.pass(12 * HOUR);
    await w.settle();
    expect(w.pieces(10)).toEqual(["1 landed"]);
    expect(w.state()).toBe("approved");
  });

  it("that goes quiet instead goes on too, and handing in more is something new", async () => {
    const w = await atWork(part(1), [`${part(2)}exec sleep 600\n`], { minuteMs: 100 });
    await w.engine.runner.idle();
    await w.settle();
    await w.go();
    expect(w.attempts().map(({ outcome }) => outcome)).toEqual(["quiet", "quiet"]);
    await w.settle();
    expect([w.pieces(1), w.pieces(2)]).toEqual([["1 landed"], ["2 landed"]]);
    expect(w.read((store) => store.failedTries(KEY.repo, KEY.number))).toBe(0);
    expect(w.state()).toBe("approved");
  });
});
