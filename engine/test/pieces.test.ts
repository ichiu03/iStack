import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import {
  ALL_IN,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { type Known, ticketPick } from "../src/conductor/catch-up-picks.ts";

afterEach(closeWorlds);
/** As it is on GitHub: a character of no width keeps the mention from calling anyone. */
const PART_2 = "Part 2, thanks @\u200bsomeone";
const LONG = { timeout: 60_000 };
const THREE = `${part(1)}${part(2, { subject: "Part 2, thanks @someone" })}${part(3)}`;

describe("a run's small pull requests", LONG, () => {
  it("land in order in the ticket's branch, then become one big pull request", async () => {
    const w = await ranWorld([`${THREE}${WHOLE}`]);
    expect(w.pieces()).toEqual(["1 handed", "2 handed", "3 handed"]);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed", "3 landed"]);
    expect(w.state()).toBe("in_review");
    expect(w.github.writes).toEqual([
      `opens ${pieceOf(1, 1)} into ${OWN}`,
      `opens ${pieceOf(1, 2)} into ${OWN}`,
      `opens ${pieceOf(1, 3)} into ${OWN}`,
      `opens ${OWN} into main`,
    ]);
    // Only the big one is the run's, so only it goes on to the review, the merge and the ledger's page.
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 204 }]);
    expect(w.github.prs.map(({ state }) => state)).toEqual(["MERGED", "MERGED", "MERGED", "OPEN"]);
    const [first, second, third, big] = w.github.prs.map(({ sha }) => sha);
    // The mention is out of the public commit, and the next piece is still built on that very one.
    expect(w.subjects(OWN)).toEqual(["Part 1", PART_2, "Part 3", "The rest"]);
    expect(w.github.git("rev-parse", `${third}^`, `${second}^`).split("\n")).toEqual([
      second,
      first,
    ]);
    expect([first, second, third]).not.toContain(big);
  });

  it("are asked about one at a time, each by an agent told what it says works and the whole ticket", async () => {
    const w = await ranWorld([`${THREE}${WHOLE}`]);
    await w.settle();
    expect(w.seen.map(({ pr }) => [pr.title, pr.baseRef])).toEqual([
      ["Title 1", OWN],
      ["Title 2", OWN],
      ["Title 3", OWN],
    ]);
    expect(w.seen[1]?.ticket?.criteria.map(({ text }) => text)).toEqual([
      "Part 2 works",
      "The change does what its title says, all of it.",
      "Nothing that worked before the change stops working.",
    ]);
    // The ticket's own title, for a rule goes by it: a piece called a refactor makes none of the ticket.
    expect(w.seen[1]?.ticket?.title).toBe(w.read((s) => s.ticket(FAKE_REPO, 7)?.title));
    expect(w.seen[1]?.ticket?.known).toContain("> ### Done criteria");
    expect(w.seen[1]?.transcript).toBeNull(); // so it judges the work, not what its author said of it
    const [small, , , big] = w.github.prs;
    expect(small?.body).toContain("Part of #7.");
    expect(small?.body).not.toMatch(/(close|fix|resolve)[sd]?\s+#/i);
    expect(big?.body).toContain("Closes #7");
  });

  it("don't land before CI is green, nor before the agent's yes", async () => {
    let yes = () => {};
    const asked = Promise.withResolvers<void>();
    const w = await ranWorld([`${part(1)}${WHOLE}`], {
      answers: {
        "Title 1": () =>
          new Promise((done) => {
            yes = () => done("ship");
            asked.resolve();
          }),
      },
    });
    w.github.ci("Part 1", "pending");
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open"]);
    expect(w.seen).toEqual([]);
    w.github.ci("Part 1", "green");
    await w.engine.pieces.poll();
    await asked.promise;
    await w.engine.pieces.poll();
    expect(w.pieces()).toEqual(["1 checking"]);
    expect(w.subjects(OWN)).toEqual([]);
    yes();
    await w.engine.pieces.idle();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(w.subjects(OWN)).toEqual(["Part 1"]);
  });

  it("have the run's last commit for the big one too, under a commit of its own", async () => {
    const w = await ranWorld([`${part(1)}${ALL_IN}`]);
    await w.settle();
    const [small, big] = w.github.prs;
    expect(big).toMatchObject({ head: OWN, base: "main", title: "The whole", state: "OPEN" });
    expect(big?.sha).not.toBe(small?.sha);
    expect(w.github.git("rev-parse", `${big?.sha}^`)).toBe(small?.sha);
    expect(w.github.git("diff", `${small?.sha}..${big?.sha}`)).toBe("");
  });

  it("are at most two in all, and one for each ticket", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}${WHOLE}`]);
    w.github.ci("Part 1", "pending");
    w.another(8);
    w.another(9);
    await w.look(3);
    expect(w.pieces()).toEqual(["1 handed", "2 handed"]);
    // One the user holds may never go on, so it keeps nobody waiting.
    w.read((s) => s.setState(FAKE_REPO, 9, "awaiting_approval", w.clock.now));
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open", "2 handed"]);
  });

  it("count what their checks cost in the day, and wait while it has no room for one", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    const day = () => w.read((s) => s.spentSince("2000-01-01"));
    sqlOn(w.file("conductor.db"), "UPDATE attempts SET usd = 100000");
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open"]);
    expect(w.seen).toEqual([]);
    sqlOn(w.file("conductor.db"), "UPDATE attempts SET usd = 2");
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(day()).toBe(2 + 1);
  });
});

describe("a no to a small pull request", LONG, () => {
  it("stops it and those above it, and its reason is in the next run's brief, which goes on", async () => {
    const again = `test -e part-1.md && test -e part-3.md && echo Right >> part-2.md\n${part(1, {
      ...{ subject: "Put part 2 right", file: "part-2.md" },
    })}${ALL_IN}`;
    const w = await ranWorld([`${THREE}${WHOLE}`, again], { answers: { "Title 2": "fix" } });
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 no", "3 stopped"]);
    expect(w.subjects(OWN)).toEqual(["Part 1"]);
    // The big one of that run isn't opened: what it holds got a no.
    expect(w.github.prs.map(({ head, state }) => [head, state])).toEqual([
      [pieceOf(1, 1), "MERGED"],
      [pieceOf(1, 2), "CLOSED"],
    ]);
    await w.go();
    expect(w.brief(2)).toContain('- 2, "Title 2", got a no.');
    expect(w.brief(2)).toContain("> 1. [major] part-1.md:1 It is wrong");
    expect(w.brief(2)).toContain('- 1, "Title 1", is in the ticket\'s branch.');
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed"]);
    expect(w.attempts().map(({ outcome, pr }) => [outcome, pr])).toEqual([
      ["waiting", null],
      ["pr", 204],
    ]);
    expect(w.subjects(OWN)).toEqual([
      ...["Part 1", PART_2, "Part 3", "The rest", "Put part 2 right"],
      "Put the ticket's small pull requests in one",
    ]);
  });

  it("is what red CI is, with the job that failed, and no agent is asked", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, WHOLE]);
    w.github.ci("Part 1", "red");
    await w.settle();
    expect(w.pieces()).toEqual(["1 no"]);
    expect(w.seen).toEqual([]);
    await w.go();
    expect(w.brief(2)).toContain("CI job check ended failure");
  });

  it("is a failed try, and none from before something landed counts any more", async () => {
    const turn = `${part(1)}${ALL_IN}`;
    const w = await ranWorld([turn, turn], { answers: { "Title 1": "fix" } });
    const tries = (of: PieceWorld) => of.read((s) => s.failedTries(FAKE_REPO, 7));
    await w.settle();
    expect(tries(w)).toBe(1);
    w.answers["Title 1"] = "ship";
    await w.go();
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed"]);
    expect(tries(w)).toBe(0);

    const failed = await ranWorld(["echo half > half.md\n", part(1)]);
    expect(tries(failed)).toBe(1);
    await failed.go();
    expect(tries(failed)).toBe(1);
    await failed.settle();
    expect(failed.pieces(2)).toEqual(["1 landed"]);
    expect(tries(failed)).toBe(0);
  });
});

describe("a run that goes on after small pull requests", LONG, () => {
  it("has its ticket's branch as it stands and all that was saved, and lands no part twice", async () => {
    const half = "echo 'Half a page.' > half.md\n"; // never committed
    const w = await ranWorld(
      [`${part(1, { subject: "Part 1, thanks @someone" })}${part(2)}${half}`, WHOLE],
      {
        answers: { "Title 2": "fix" },
      },
    );
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 no"]);
    await w.go();
    await w.settle();
    expect(w.subjects(OWN)).toEqual([PART_2.replace("2", "1"), "Part 2", "The rest"]);
    expect(w.github.git("show", `${OWN}:half.md`)).toBe("Half a page.");
    expect(w.github.writes).toEqual([
      `opens ${pieceOf(1, 1)} into ${OWN}`,
      `opens ${pieceOf(1, 2)} into ${OWN}`,
      expect.stringContaining("clos"),
      `opens ${OWN} into main`,
    ]);
  });
});

describe("no answer to a small pull request", LONG, () => {
  const inTheBig = async (w: PieceWorld) => {
    await w.settle();
    await w.look();
    expect(w.pieces()).toEqual(["1 landed", "2 folded", "3 folded"]);
    expect(w.subjects(OWN)).toEqual(["Part 1", PART_2, "Part 3", "The rest"]);
    const states = w.github.prs.map(({ head, state }) => [head, state]);
    expect(states).toEqual([
      [pieceOf(1, 1), "MERGED"],
      [pieceOf(1, 2), "CLOSED"],
      [OWN, "OPEN"],
    ]);
    expect(w.state()).toBe("in_review");
  };

  it("sends the rest on into the big one when the agent can't say, twice", async () => {
    const w = await ranWorld([`${THREE}${WHOLE}`], { answers: { "Title 2": "block" } });
    await inTheBig(w);
    expect(w.seen.filter(({ pr }) => pr.title === "Title 2")).toHaveLength(2);
  });

  it("does so too when GitHub starts no CI on it for 20 minutes", async () => {
    const w = await ranWorld([`${THREE}${WHOLE}`]);
    w.github.ci(PART_2, "missing");
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 open", "3 handed"]);
    w.pass(20 * 60_000);
    await inTheBig(w);
  });

  it("does so too when GitHub ended its CI before the first step, which is no answer to it", async () => {
    const w = await ranWorld([`${THREE}${WHOLE}`]);
    w.github.ci(PART_2, "unstarted");
    await inTheBig(w);
    expect(w.read((s) => s.ticketPieces(KEY))[1]?.reason).toMatch(
      /^GitHub didn't start its checks: /,
    );
  });

  it("is the user's then when nothing else is to come of its run, and no other run is paid", async () => {
    const w = await ranWorld([part(1), part(1)]);
    w.github.ci("Part 1", "unstarted");
    await w.settle();
    expect([w.state(), w.attempts().length, w.seen.length]).toEqual(["needs_user", 1, 0]);
    const reason = w.read((s) => s.routedTicket(FAKE_REPO, 7))?.route?.reason ?? "";
    expect(reason).toMatch(
      /^small pull request #\d+ can't be checked: GitHub didn't start its checks: https:\/\/github\.com\/owner\/repo\/actions\/runs\/\d+$/,
    );
    // Its small pull request is closed, and there is no other: only another try leads on.
    const known = { reason, cause: null, clashes: false } as unknown as Known;
    expect(ticketPick("stopped", await w.shown(), known, null).pick).toBe(
      "Try again once GitHub starts checks.",
    );
    w.github.ci("Part 1", "green");
    await w.sendOn();
    await w.go();
    await w.settle();
    expect(w.pieces(2)).toEqual(["1 landed"]);
  });

  it("does so too when its CI was cancelled, or has no end after an hour and a half", async () => {
    const cancelled = await ranWorld([`${THREE}${WHOLE}`]);
    cancelled.github.ci(PART_2, "cancelled");
    await inTheBig(cancelled);
    const w = await ranWorld([`${THREE}${WHOLE}`]);
    w.github.ci(PART_2, "pending");
    await w.settle();
    w.pass(89 * 60_000);
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed", "2 open", "3 handed"]);
    w.pass(60_000);
    await inTheBig(w);
  });

  it("opens none at all while reviews are off", async () => {
    const off = (text: string) => text.replace(/^(review:\n {2}enabled: )\w+/m, "$1false");
    const w = await ranWorld([`${THREE}${WHOLE}`], { registry: off });
    await w.settle();
    expect(w.pieces()).toEqual(["1 folded", "2 folded", "3 folded"]);
    expect(w.github.writes).toEqual([`opens ${OWN} into main`]);
    expect(w.subjects(OWN)).toEqual(["Part 1", PART_2, "Part 3", "The rest"]);
  });
});
