// What a ticket does while its small pull requests are answered, and what stops them: the user, someone
// else's hand in one, an engine that dies at any step.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { asLeftByADeadEngine, sqlOn } from "../../test-support/one-owner-world.ts";
import {
  type Answers,
  closeWorlds,
  OWN,
  type PieceWorld,
  part,
  pieceOf,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { answer, reviewWorld, scripted } from "../../test-support/review-world.ts";
import { LEFT_OUT } from "../src/conductor/piece-github.ts";
import { MOST_ROUNDS } from "../src/conductor/piece-next.ts";
import { NEEDS_USER_LABEL } from "../src/conductor/run.ts";
import { claimReview } from "../src/conductor/verdict.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const TWO = `${part(1)}${part(2)}`;

describe("a ticket whose small pull requests aren't answered", LONG, () => {
  it("runs nothing, has its start held, and says so", async () => {
    const w = await ranWorld([TWO, WHOLE]);
    w.github.ci("Part 1", "pending");
    await w.look(2);
    await w.go();
    await w.go();
    expect(await w.run()).toContain("small pull request #201 is in its checks on GitHub");
    expect(w.attempts()).toMatchObject([{ outcome: "waiting", pr: null }]);
    expect(await w.shown()).toMatchObject({
      state: "approved",
      start: {
        state: "piece",
        why: "0 of its 2 small parts are in; small pull request #201 is in its checks on GitHub",
      },
    });
    w.github.ci("Part 1", "green");
    await w.settle();
    // No big one yet: the run asked for none, so the same agent goes on, on what landed.
    expect(w.github.prs.map(({ base }) => base)).toEqual([OWN, OWN]);
    await w.go();
    expect(w.attempts()).toMatchObject([{ outcome: "waiting" }, { outcome: "waiting" }]);
    expect(w.brief(2)).toContain("2 small parts of the work are in it already");
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "The rest"]);
  });

  it("lands nothing once the user takes their yes back, until they give it again", async () => {
    const answered = Promise.withResolvers<"ship">();
    const asked = Promise.withResolvers<void>();
    const w = await ranWorld([`${TWO}${WHOLE}`], {
      answers: {
        "Title 1": () => {
          asked.resolve();
          return answered.promise;
        },
      },
    });
    await w.look();
    await w.engine.pieces.poll();
    await asked.promise;
    w.hold();
    answered.resolve("ship"); // too late: it is held
    await w.engine.pieces.idle();
    await w.look(3);
    expect(w.state()).toBe("awaiting_approval");
    expect(w.subjects(OWN)).toEqual([]);
    expect(w.pieces()).toEqual(["1 landing", "2 handed"]);
    await w.sayYes();
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect(w.state()).toBe("in_review");
  });

  it("lands nothing once the user pressed Stop", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    w.stop();
    await w.look(3);
    await w.go();
    expect(w.state()).toBe("awaiting_approval");
    expect(w.pieces()).toEqual(["1 open", "2 handed"]);
    expect(w.github.writes).toEqual([`opens ${pieceOf(1, 1)} into ${OWN}`]);
    expect(w.attempts()).toHaveLength(1);
  });

  it("shares the checks' one slot with the reviews of big ones, either way round", async () => {
    const claude = scripted("claude", [answer("ship")]);
    const big = await reviewWorld({ reviewers: [claude.reviewer] });
    try {
      await big.sync();
      await big.run();
      const db = big.file("conductor.db");
      const checking = (state: string) =>
        sqlOn(
          db,
          `PRAGMA foreign_keys = OFF; DELETE FROM pieces;
            INSERT INTO pieces (repo, number, attempt, n, title, body, checks, state, pr, over)
              SELECT repo, n, 1, 1, 't', '', '[]', '${state}', 9, 0 FROM tickets,
                (SELECT 8 AS n UNION SELECT 9)`,
        );
      checking("checking"); // two: that world's reviewer takes two at a time
      await big.review();
      expect(claude.seen).toHaveLength(0);
      checking("open");
      await big.review();
      expect(claude.seen).toHaveLength(1);
    } finally {
      await big.close();
    }
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    const db = w.file("conductor.db");
    sqlOn(
      db,
      `PRAGMA foreign_keys = OFF;
        INSERT INTO reviews (repo, pr, head, base, number, attempt, adapter, usd, charge, owner_pid,
          owner_started, started_at)
          VALUES ('${FAKE_REPO}', 1, 'h', 'main', 8, 1, 'claude', 0, 0, 1, 'x', '2026-12-21')`,
    );
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open"]);
    sqlOn(db, "DELETE FROM reviews");
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
  });

  it("shares that slot with the small ones of the user's other repos", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    w.another(8);
    const db = w.file("conductor.db");
    const elsewhere = (state: string, { pid, started }: { pid: number; started: string }) =>
      sqlOn(
        db,
        `PRAGMA foreign_keys = OFF;
          UPDATE pieces SET repo = 'octo/second', number = 7, state = '${state}', owner_pid = ${pid},
            owner_started = '${started}' WHERE number = 8 OR repo <> '${FAKE_REPO}'`,
      );
    // Another repo's watch in this engine sees to that one.
    elsewhere("checking", await w.engine.runner.owner());
    await w.look(3);
    expect(w.pieces()).toEqual(["1 open"]);
    // Nobody does once its engine is gone, so it doesn't hold the slot for good.
    elsewhere("checking", { pid: 2 ** 30, started: "x" });
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed"]);
  });

  it("holds up the claim of a review too, also when its check began meanwhile", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.settle();
    expect(w.state()).toBe("in_review");
    w.another(8);
    sqlOn(w.file("conductor.db"), "UPDATE pieces SET state = 'checking' WHERE number = 8");
    const { pid, started } = await w.engine.runner.owner();
    const claim = (most: number) =>
      w.read((store) =>
        claimReview(
          store,
          {
            ...{ repo: FAKE_REPO, number: 7, attempt: 1, pr: 202, head: "h", base: "main" },
            ...{ adapter: "claude", owner_pid: pid, owner_started: started },
            started_at: w.clock.now.toISOString(),
          },
          { usd: 1, cap: null, hard: 1, most },
          w.clock.now,
        ),
      );
    expect(claim(1)).toBe("busy");
    expect(claim(2)).toBe("claimed");
  });

  it("goes on by one yes for ten runs that handed in parts, and then asks for another", async () => {
    const after = async (runs: number, handed = true) => {
      const w = await ranWorld([part(1), WHOLE]);
      // As if it were the last of that many.
      const others = Array.from({ length: runs - 1 }, (_, i) => `SELECT ${i + 1} AS a`).join(
        " UNION ",
      );
      const columns =
        "repo, number, agent, model, effort, minutes, usd_budget, branch, worktree, log";
      const rest = "session, owner_pid, owner_started, started_at, ended_at, outcome";
      sqlOn(
        w.file("conductor.db"),
        `PRAGMA foreign_keys = OFF;
          UPDATE attempts SET attempt = ${runs}; UPDATE pieces SET attempt = ${runs};
          INSERT INTO attempts (attempt, ${columns}, ${rest})
            SELECT a, ${columns}, ${rest} FROM attempts, (${others});
          CREATE TEMP TABLE part AS SELECT * FROM pieces;
          UPDATE part SET state = 'landed', over = 1;
          ${handed ? others.replaceAll(/SELECT (\d+) AS a( UNION )?/g, "UPDATE part SET attempt = $1; INSERT INTO pieces SELECT * FROM part;") : ""}`,
      );
      await w.settle();
      expect(w.pieces(runs)).toEqual(["1 landed"]);
      return w.state();
    };
    expect(await after(9)).toBe("approved");
    expect(await after(10)).toBe("awaiting_approval");
    // The others only asked the user something (questions.ts).
    expect(await after(10, false)).toBe("approved");
  });

  it("counts those of them whose big pull request couldn't be opened, and asks at that too", async () => {
    const turns = Array.from({ length: MOST_ROUNDS + 1 }, (_, i) => `${part(i + 1)}${WHOLE}`);
    const w = await ranWorld(turns);
    w.github.before = (args) => {
      if (args[1] === "create" && !args.includes("--base")) throw new Error("body is too long");
    };
    for (let run = 1; run <= MOST_ROUNDS; run++) {
      expect(w.state()).toBe("approved");
      await w.settle();
      await w.go();
    }
    expect(w.state()).toBe("awaiting_approval");
    expect(w.attempts()).toHaveLength(MOST_ROUNDS);
  }, 300_000);

  it("counts what each check of a part cost in the day it began", async () => {
    const answers: Answers = { "Title 1": "block" };
    const w = await ranWorld([`${part(1)}${WHOLE}`], { answers });
    const runs = w.attempts().reduce((sum, { usd }) => sum + (usd ?? 0), 0);
    await w.look(2);
    expect(w.rows()).toMatchObject([{ state: "open", tries: 1, usd: 1 }]);
    const before = w.clock.now.toISOString();
    w.pass(24 * 60 * 60_000);
    const today = w.clock.now.toISOString();
    answers["Title 1"] = "ship";
    await w.look();
    expect(w.pieces()).toEqual(["1 landed"]);
    const since = (at: string) => w.read((store) => store.spentSince(at));
    expect([since(today), since(before) - runs]).toEqual([1, 2]);
  });

  it("asks for a new yes when the ticket changed since the last, and lands nothing meanwhile", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    w.github.issue = { ...w.github.issue, body: "Something else now." };
    await w.sync();
    await w.look(3);
    expect(w.state()).toBe("awaiting_approval");
    expect(w.subjects(OWN)).toEqual([]);
  });
});

describe("someone else's hand in it", LONG, () => {
  const users = async (w: PieceWorld, why: string) => {
    await w.look(2);
    expect(w.state()).toBe("needs_user");
    expect(w.route()).toBe(`attempt 1 waiting: someone else ${why}`);
    expect(w.github.writes).toEqual([
      `opens ${pieceOf(1, 1)} into ${OWN}`,
      `labels 7 --add-label ${NEEDS_USER_LABEL}`,
    ]);
    expect(w.pieces()).toEqual(["1 theirs", "2 stopped"]);
  };
  const first = async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    return w;
  };

  it("sends the ticket to the user when it is a push to a small pull request", async () => {
    const w = await first();
    w.github.push(pieceOf(1, 1));
    await users(w, `pushed to small pull request #201. ${LEFT_OUT}`);
  });

  it("sends the ticket to the user when they closed one", async () => {
    const w = await first();
    w.github.change(201, { state: "CLOSED" });
    await users(w, "closed small pull request #201");
  });

  it("sends the ticket to the user when they turned one into another branch", async () => {
    const w = await first();
    w.github.change(201, { base: "main" });
    await users(w, "turned small pull request #201 into main");
  });

  it("sends the ticket to the user when they pushed to its own branch, which stays as it is", async () => {
    const w = await first();
    const theirs = w.github.push(OWN);
    await w.look();
    expect(w.github.at(OWN)).toBe(theirs);
    expect(w.state()).toBe("needs_user");
    expect(w.route()).toContain(`someone else changed the ticket's own branch ${OWN}: it is at`);
  });

  it("sends the ticket to the user when they pushed to that branch just before the big one", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed"]);
    const theirs = w.github.push(OWN);
    await w.look();
    expect(w.github.at(OWN)).toBe(theirs);
    expect(w.github.prs).toHaveLength(1);
    expect(w.state()).toBe("needs_user");
  });
});

describe("an engine killed on the way", { timeout: 120_000 }, () => {
  const LEASE = `lease=refs/heads/${OWN}:`;
  const all = (w: PieceWorld) => {
    expect(w.state()).toBe("in_review");
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    // None twice, whatever was asked again.
    expect(w.github.prs.map(({ head, base, state }) => [head, base, state])).toEqual([
      [pieceOf(1, 1), OWN, "MERGED"],
      [pieceOf(1, 2), OWN, "MERGED"],
      [OWN, "main", "OPEN"],
    ]);
    expect(w.subjects(OWN)).toEqual(["Part 1", "Part 2", "The rest"]);
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 203 }]);
  };

  it.each([
    ["put the ticket's branch on GitHub", `git .*${LEASE} `],
    ["pushed a piece", "git .*push .*/piece/1-1"],
    ["opened its pull request", "gh pr create --base"],
    ["read its CI", "gh run list"],
    ["was having it checked", "review"],
    ["landed it", `git .*${LEASE}[0-9a-f]`],
    ["opened the big pull request", "gh pr create --head"],
  ])("after it %s opens no second one and loses none", async (_, pattern) => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    expect(await w.other(pattern)).toBe(true);
    expect(await w.other()).toBe(false);
    all(w);
  });

  it("after it pushed the big one's work opens it once", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look(4);
    expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
    expect(await w.other(`git .*${LEASE}[0-9a-f]`)).toBe(true);
    expect(w.github.prs).toHaveLength(2);
    expect(await w.other()).toBe(false);
    all(w);
  });

  it("before it recorded the end of the run that handed them in loses none", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    asLeftByADeadEngine(w.file("conductor.db"), 1);
    const next = w.newEngine();
    expect(await next.runner.recover()).toBe(1);
    await next.runner.idle();
    expect(w.attempts()).toMatchObject([{ outcome: "waiting" }]);
    await w.settle();
    all(w);
  });
});
