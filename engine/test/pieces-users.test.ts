// What the user does to a ticket while its small pull requests go in, or GitHub to its big one, and what the
// ticket goes on from then: no way back leaves it stuck, and nothing goes in that they hold.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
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
import type { Attempt, RoutedTicket } from "../src/api.ts";
import { piecesWords } from "../src/conductor/piece-words.ts";
import { routingInput } from "../src/conductor/route.ts";
import { applyVerdict } from "../src/conductor/verdict.ts";
import type { ReviewResult } from "../src/review/result.ts";

afterEach(closeWorlds);
const LONG = { timeout: 60_000 };
const TWO = `${part(1)}${part(2)}`;
const toMain = (w: PieceWorld) => w.github.prs.filter(({ base }) => base === "main");
/** The user has it, for what they did to its branch, and it goes on from that once they send it on. */
async function goesOnFromTheirs(w: PieceWorld) {
  await w.look();
  expect(w.state()).toBe("needs_user");
  await w.sendOn();
  await w.go();
  expect(w.pieces()).toEqual(["1 landed"]);
}
/** It goes to review with one big pull request. */
async function opensOne(w: PieceWorld) {
  await w.settle();
  expect(w.state()).toBe("in_review");
  expect(toMain(w)).toHaveLength(1);
}

describe("a ticket the user holds just before iStack writes to GitHub", LONG, () => {
  /** Holds it as GitHub is asked this. */
  const holdAt = (w: PieceWorld, when: (args: string[]) => boolean) => {
    w.github.before = (args) => {
      if (!when(args)) return;
      w.github.before = () => {};
      w.hold();
    };
  };

  it("has no small pull request landed", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    w.answers["Title 1"] = async () => {
      holdAt(w, (args) => args[0] === "pr" && args[1] === "view"); // the last look before it lands
      return "ship";
    };
    await w.look(3);
    expect(w.state()).toBe("awaiting_approval");
    expect(w.pieces()).toEqual(["1 landing"]);
    expect(w.subjects(OWN)).toEqual([]);
  });

  it("has nothing more pushed to its branch, also when they do so as that is about to be", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look(2);
    expect(w.pieces()).toEqual(["1 landed"]);
    const { isolation } = w.engine.runner.deps;
    const { apart } = isolation;
    // The last thing it does before the push.
    isolation.apart = (repo) => {
      w.hold();
      return apart?.(repo) ?? Promise.resolve(null);
    };
    await w.look();
    expect(w.state()).toBe("awaiting_approval");
    expect(w.subjects(OWN)).toEqual(["Part 1"]);
  });

  it.each(["ship", "fix"] as const)(
    "goes by no answer that comes after they sent it back (%s)",
    async (verdict) => {
      const w = await ranWorld([`${part(1)}${WHOLE}`]);
      w.answers["Title 1"] = async () => {
        w.hold();
        await w.sendOn();
        return verdict;
      };
      await w.look(2);
      expect(w.pieces()).toEqual(["1 stopped"]);
      expect(w.subjects(OWN)).toEqual([]);
    },
  );

  it("has no big one opened, until they say yes again", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look(2);
    holdAt(w, (args) => args[1] === "list" && args.includes(OWN) && !args.includes("--base"));
    await w.look(3);
    expect(w.state()).toBe("awaiting_approval");
    expect(toMain(w)).toEqual([]);
    await w.sayYes();
    await opensOne(w);
    expect(w.subjects(OWN)).toEqual(["Part 1", "The rest"]);
  });

  it("can be stopped again after that", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    w.hold();
    await w.sayYes();
    w.stop();
    await w.look(3);
    expect(w.state()).toBe("awaiting_approval");
    expect(w.pieces()).toEqual(["1 open", "2 handed"]);
  });
});

describe("a ticket the user sends back and on again", LONG, () => {
  it("goes on with its agent, and what was not answered is closed", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`, WHOLE]);
    w.github.ci("Part 2", "pending");
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed", "2 open"]);
    w.hold();
    await w.sendOn();
    expect(w.pieces()).toEqual(["1 landed", "2 stopped"]);
    await w.look();
    expect(w.github.prs.map(({ state }) => state)).toEqual(["MERGED", "CLOSED"]);
    await w.go();
    expect(w.brief(2)).toContain('- 1, "Title 1", is in the ticket\'s branch.');
    expect(w.brief(2)).toContain(
      `- 2, "Title 2", isn't in: the user took the ticket back before it was answered.`,
    );
    await opensOne(w);
  });

  it("goes on from its branch as they left it, when they merged a small one themselves", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, WHOLE]);
    await w.look();
    w.github.git("update-ref", `refs/heads/${OWN}`, w.github.at(pieceOf(1, 1)));
    w.github.push(OWN, "Merge pull request #201");
    await goesOnFromTheirs(w);
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.subjects(OWN).slice(0, 2)).toEqual(["Part 1", "Merge pull request #201"]);
    expect(toMain(w)).toHaveLength(1);
  });

  it("starts that branch again when they deleted it, and its agent hears what is no longer in", async () => {
    const w = await ranWorld([part(1), WHOLE]);
    await w.settle();
    w.github.git("update-ref", "-d", `refs/heads/${OWN}`);
    w.hold();
    await w.sendOn();
    await w.go();
    expect(w.brief(2)).toContain("isn't in: it was taken out of the ticket's branch on GitHub");
    await opensOne(w);
  });

  it("counts no parts that went with an earlier pull request as in its new branch", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, part(2), WHOLE], {
      answers: { "Title 2": "fix" },
    });
    await w.settle();
    w.github.change(202, { state: "CLOSED" });
    w.read((s) => s.setState(FAKE_REPO, 7, "needs_user", w.clock.now));
    await w.sendOn();
    await w.go();
    await w.settle();
    expect(w.pieces(2)).toEqual(["2 no"]);
    await w.go();
    expect(w.attempts()[2]?.branch).not.toBe(OWN);
    expect(w.brief(3)).toContain("none of the work is in it yet");
  });

  it("waits for nothing more once its issue is closed", async () => {
    const w = await ranWorld([`${TWO}${WHOLE}`]);
    await w.look();
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    await w.sync();
    expect(w.pieces()).toEqual(["1 stopped", "2 stopped"]);
    await w.look();
    expect(w.github.prs.map(({ state }) => state)).toEqual(["CLOSED"]);
  });
});

describe("a big pull request that can't be opened", LONG, () => {
  it("is a failed try, and its agent hears why", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, WHOLE]);
    w.github.before = (args) => {
      if (args[1] === "create" && !args.includes("--base")) throw new Error("body is not allowed");
    };
    await w.look(2);
    w.pass(1000); // it landed before that failed
    await w.look(2);
    expect(w.attempts()).toMatchObject([{ outcome: "failed", pr: null }]);
    expect(w.read((s) => s.failedTries(FAKE_REPO, 7))).toBe(1);
    w.github.before = () => {};
    await w.go();
    expect(w.brief(2)).toContain("couldn't be opened: body is not allowed");
    await opensOne(w);
  });

  it("is found again by the next run when it was opened, but couldn't be looked at", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, WHOLE]);
    w.github.before = (args) => {
      if (args[1] === "diff" && args[2] === "202") throw new Error("no diff");
    };
    await w.settle();
    await w.look(2);
    expect(w.attempts()).toMatchObject([{ outcome: "failed" }]);
    w.github.before = () => {};
    await w.go();
    await w.settle();
    expect(w.attempts()).toMatchObject([{ outcome: "failed" }, { outcome: "pr", pr: 202 }]);
    expect(toMain(w)).toHaveLength(1);
  });

  it("loses none of the parts below it when what it holds is refused", async () => {
    const bad = `mkdir -p .github && echo x > .github/x.yml\n${WHOLE}`;
    const w = await ranWorld([`${part(1)}${bad}`, WHOLE]);
    expect(w.attempts()).toMatchObject([{ outcome: "waiting" }]);
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    await w.go();
    expect(w.brief(2)).toMatch(
      /asked for the big pull request too, which couldn't go in[\s\S]+\.github/,
    );
  });

  it("and a small one are known by what GitHub answers, though its list is behind", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    const { deps } = w.engine.runner;
    const { gh } = deps;
    Object.assign(deps, {
      gh: async (args: string[]) => (args[1] === "list" && args[0] === "pr" ? "[]" : gh(args)),
    });
    await w.settle();
    expect(w.pieces()).toEqual(["1 landed"]);
    expect(w.attempts()).toMatchObject([{ outcome: "pr", pr: 202 }]);
  });
});

describe("a pull request that iStack opened but didn't go on with", LONG, () => {
  /** Held right after the big one, #202, was opened. */
  const heldAfterBig = async (next = ALL_IN) => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, next]);
    w.github.after = (args) => {
      if (args[1] === "create" && !args.includes("--base")) w.hold();
    };
    await w.settle();
    w.github.after = () => {};
    expect(w.state()).toBe("awaiting_approval");
    expect(toMain(w).map(({ state }) => state)).toEqual(["OPEN"]);
    return w;
  };

  it("is another one from the same work, when the user closed the first and sent the ticket on", async () => {
    const w = await heldAfterBig();
    w.github.change(202, { state: "CLOSED" });
    await w.sendOn();
    await w.go();
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.attempts()[1]).toMatchObject({ outcome: "pr", pr: 203, branch: OWN });
    expect(w.subjects(OWN)).toEqual(["Part 1", "The rest"]);
  });

  it("isn't the next run's own once they closed it, so what that one leaves unfinished is kept", async () => {
    const cutShort = `${part(2).split("printf")[0]}exit 1\n`;
    const w = await heldAfterBig(cutShort);
    w.github.change(202, { state: "CLOSED" });
    await w.sendOn();
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ outcome: "failed", pr: null });
    expect(w.read((store) => store.savedBy({ ...KEY, attempt: 2 }))?.saved).toBeTruthy();
  });

  it("has the words of the run that goes on with it", async () => {
    const w = await heldAfterBig(ALL_IN.replace("The whole", "Said better"));
    await w.sendOn();
    await w.go();
    await w.settle();
    expect(w.attempts()[1]).toMatchObject({ outcome: "pr", pr: 202 });
    expect(toMain(w).map(({ title }) => title)).toEqual(["Said better"]);
  });

  it("is the user's to say when they closed it, and only said yes again", async () => {
    const w = await heldAfterBig();
    w.github.change(202, { state: "CLOSED" });
    await w.sayYes();
    await w.look(2);
    expect(w.state()).toBe("needs_user");
    expect(w.route()).toContain("someone else closed or merged pull request #202");
    expect(toMain(w)).toHaveLength(1);
  });

  it("is closed with its issue", async () => {
    const w = await heldAfterBig();
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    await w.sync();
    await w.look(2);
    expect(toMain(w).map(({ state }) => state)).toEqual(["CLOSED"]);
  });

  it("is found and closed when it is a small one GitHub never answered for", async () => {
    const w = await ranWorld([`${part(1)}`, ALL_IN]);
    w.github.after = (args) => {
      if (args[1] === "create") throw new Error("connection reset");
    };
    await w.look();
    w.github.after = () => {};
    expect(w.pieces()).toEqual(["1 opening"]);
    w.hold();
    await w.sendOn();
    await w.go();
    await opensOne(w);
    const [small, big] = w.github.prs;
    expect(small?.state).toBe("CLOSED");
    expect(big?.sha).not.toBe(small?.sha);
  });
});

describe("what someone else pushed to a small pull request", LONG, () => {
  it("is told to them and to the next run, by its number, while the ticket's branch lacks it", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, WHOLE]);
    await w.look();
    const theirs = w.github.push(pieceOf(1, 1));
    await w.look(2);
    expect(w.route()).toContain("pushed to small pull request #201. What they pushed isn't in");
    await w.sendOn();
    await w.go();
    const said = "someone else pushed something to its pull request #201 that isn't in your branch";
    expect(w.brief(2).toLowerCase()).toContain(said);
  });

  it("stays told once they send it on, when it came just after iStack landed that one", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}`, ALL_IN]);
    await w.look(2);
    expect(w.rows()[0]).toMatchObject({ state: "landed", over: false });
    // GitHub had yet to show it as merged, and takes the push.
    w.github.push(pieceOf(1, 1));
    w.pass(5 * 60_000);
    await w.look();
    expect(w.rows()[0]).toMatchObject({ over: true, added: true });
    w.hold();
    await w.sendOn();
    await w.go();
    expect(w.brief(2)).toMatch(/Someone else\s+pushed something to its pull request #201/);
  });

  it("is theirs to look at, and that one is closed once the ticket is over", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    await w.look();
    w.github.push(pieceOf(1, 1));
    await w.look(3);
    expect(w.github.prs.map(({ state }) => state)).toEqual(["OPEN"]);
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    await w.sync();
    await w.look();
    expect(w.github.prs.map(({ state }) => state)).toEqual(["CLOSED"]);
  });

  it("isn't told to the next run once they merged it into the ticket's branch", async () => {
    const w = await ranWorld([`${part(1)}${part(2)}`, ALL_IN]);
    await w.look();
    const theirs = w.github.push(pieceOf(1, 1));
    w.github.change(201, { base: "main" }); // so GitHub doesn't show it as merged there
    await w.look(2);
    w.github.git("update-ref", `refs/heads/${OWN}`, theirs);
    await w.sendOn();
    await w.go();
    expect(w.rows()).toMatchObject([{ state: "landed", added: false }, { state: "stopped" }]);
    expect(w.brief(2)).not.toContain("Someone else pushed something");
  });

  it("is told on the ticket too, when it came as iStack closed that one", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`]);
    w.github.ci("Part 1", "cancelled");
    await w.look(2);
    expect(w.pieces()).toEqual(["1 folded"]);
    w.github.push(pieceOf(1, 1));
    await w.look();
    expect(w.rows()).toMatchObject([{ added: true, over: true }]);
    const words = w.read((store) => piecesWords(store, w.attempts()[0] as Attempt));
    expect(words).toContain("What someone else pushed to #201 isn't in the ticket's branch.");
  });
});

describe("a ticket's branch that someone moved between two runs", LONG, () => {
  it("starts no run, and says that sending it back and on again goes on from there", async () => {
    const w = await ranWorld([part(1), ALL_IN]);
    await w.settle();
    expect(w.state()).toBe("approved");
    w.github.push(OWN);
    await w.go();
    expect(w.exists("turns/brief-2.md")).toBe(false);
    expect(w.attempts()[1]?.reason).toContain("where iStack left it");
    const said = JSON.stringify(await w.shown());
    expect(said).toContain(
      "Send the ticket back and then on again, to go on from the branch as it is now",
    );
    await w.sendOn();
    await w.go();
    await opensOne(w);
    expect(w.subjects(OWN).slice(0, 2)).toEqual(["Part 1", "Someone else's"]);
  });
});

describe("a run that puts the big one right", LONG, () => {
  it("hands in no small ones, whatever it leaves", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, `${part(2)}${ALL_IN}`]);
    await w.settle();
    expect(w.state()).toBe("in_review");
    const { runner } = w.engine;
    const input = await routingInput(w.file("agents.yaml"), w.file("settings"), runner.agents);
    w.read((store) => {
      const ticket = store.routedTicket(KEY.repo, KEY.number) as RoutedTicket;
      const head = w.github.at(OWN);
      const review = { ...KEY, attempt: 1, pr: 202, head, base: "main", adapter: "fresh-agent" };
      const claim = {
        ...review,
        owner_pid: 1,
        owner_started: "then",
        started_at: w.clock.now.toISOString(),
      };
      const result = {
        verdict: "fix",
        findings: [],
        criteria: [],
        summary: "",
        adapter: "fresh-agent",
      };
      const ended = {
        result: result as unknown as ReviewResult,
        comment: "",
        usd: 1,
        ended_at: claim.started_at,
      };
      store.startReview(claim, 0);
      store.endReview(claim, ended);
      const terms = { input, most: 3, tries: 2, held: null, now: w.clock.now };
      applyVerdict(store, ticket, { ...ended, ...review }, terms);
    });
    await w.go();
    expect(w.attempts()[1]).toMatchObject({ fix_pr: 202, outcome: "pr", pr: 202 });
    expect(w.pieces(2)).toEqual([]);
    expect(w.github.prs).toHaveLength(2);
  });
});

describe("a run that only has its words left to correct", LONG, () => {
  it("may, when the branch has the work though no small one landed", async () => {
    const w = await ranWorld([`${part(1)}${WHOLE}`, ALL_IN]);
    w.github.ci("Part 1", "cancelled");
    w.github.before = (args) => {
      if (args[1] === "create" && !args.includes("--base")) throw new Error("body is too long");
    };
    await w.settle();
    await w.look(2);
    expect(w.pieces()).toEqual(["1 folded"]);
    w.github.before = () => {};
    await w.go();
    expect(w.brief(2)).toContain("it holds work on the ticket already");
    await opensOne(w);
  });

  it("may, when the user squashed a small one into the branch themselves", async () => {
    const w = await ranWorld([part(1), ALL_IN]);
    await w.look();
    const { github } = w;
    const tree = github.git("rev-parse", `${github.at(pieceOf(1, 1))}^{tree}`);
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const squashed = github.git(
      ...who,
      "commit-tree",
      tree,
      "-p",
      github.at(OWN),
      "-m",
      "Squashed",
    );
    github.git("update-ref", `refs/heads/${OWN}`, squashed);
    github.change(201, { state: "MERGED" });
    await goesOnFromTheirs(w);
    expect(w.brief(2)).toContain("1 small part of the work is in it already");
    await opensOne(w);
  });
});
