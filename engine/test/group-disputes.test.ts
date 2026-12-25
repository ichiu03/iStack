// What a builder disputes of a check: a file of its fix run and nothing else, settled once by the whole
// group of fresh agents and then by the user, whatever that run pushed; and that code an agent failed is
// never one agent's to pass as it is.
import { existsSync } from "node:fs";
import { chmod, rename } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  changed,
  crashes,
  type GroupWorld,
  groupWorld,
  PLAIN,
  RISKY,
} from "../../test-support/group-world.ts";
import { diesAtTheText } from "../../test-support/one-owner-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import {
  answer,
  BRANCH,
  fixClaude,
  type Handed,
  PR,
  PR_BODY,
} from "../../test-support/review-world.ts";
import { groupPassed } from "../src/conductor/group.ts";
import { readiness } from "../src/conductor/merges.ts";
import { Runner } from "../src/conductor/run.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };
const ship = safely();
const fail = answer("fix", ["major"]);
const block = answer("block");
const WORDS = "Problem 1. The page never said that.";

let g: GroupWorld;
afterEach(() => g?.close());

const read = <T>(work: (store: TicketStore) => T) => g.w.inStore(work);
const disputes = () => read((store) => store.disputes(g.w.key.repo, g.w.key.number));
const failedTries = () => read((store) => store.failedTries(g.w.key.repo, g.w.key.number));
const passed = () =>
  read((store) => groupPassed(store, g.w.key, { pr: PR, head: g.w.github.head }));
const body = () => g.w.github.pr.body;
/** What the pull request's comments say of disputes. */
const said = () =>
  g.w.github.comments.map((one) => one.body).filter((one) => one.includes("istack:dispute"));

/** A pull request its first check failed, with `answers` from its checks. */
async function failed(answers: unknown[], files = PLAIN) {
  g = await groupWorld(answers, files, REAL);
  await g.review();
}
/** With real fix runs, of which the ticket gets as many as a test needs. */
const REAL = {
  realFixes: true,
  registry: (text: string) => text.replace(/(max_failed_attempts|max_review_rounds): 2/g, "$1: 9"),
};
/** A real fix run, on a plan the user okayed if it needs one, which hands in `handed`; how the ticket is after it. */
async function fixes(handed: Handed, words = PR_BODY) {
  read((store) => {
    const run = { ...g.w.key, attempt: 1 };
    if (store.isPlanRun(run)) return;
    store.startPlan(run);
    store.keepPlan(run, { changes: ["It."], breaks: [], proof: [] }, false);
    store.okayPlan(run);
  });
  await fixClaude(g.w, words, false, handed);
  await g.w.run();
  return g.w.ticket();
}
/** A high-risk pull request the group failed, whose small fix has been looked at by one; `answers` of all. */
async function smallFix(answers: unknown[]) {
  g = await groupWorld(answers, RISKY, REAL);
  const whole = g.w.github.head;
  await g.fixed();
  g.since.set(whole, changed(5, "a.ts"));
  await g.review();
  expect(g.last()?.result?.group?.after).toBe(whole);
  expect(g.seen).toHaveLength(4);
}
/** A commit of iStack's own on the pull request, seen by a look at it. */
async function pushed(files: Record<string, string> = {}) {
  const head = await g.w.push(files);
  read((store) => store.keepOwnCommit(g.w.key, head, null));
  await g.w.reviews.poll();
  return head;
}

describe("a dispute of what one agent found", FLOW, () => {
  it("has the group look, with both sides of it, whatever else the run pushed", async () => {
    await failed([fail, ship, ship, ship]);
    expect((await fixes({ disputed: WORDS })).state).toBe("in_review");
    expect(g.w.github.git("show", "--name-only", "--format=", g.w.github.head)).toBe("fix.md");
    await g.review();
    expect(g.seen).toHaveLength(4);
    for (const { angle } of g.seen.slice(1)) {
      expect(angle?.earlier).toMatch(/Problem 1.*What the builder says/s);
      expect(angle?.earlier).toContain(`> ${WORDS}`);
      expect(angle?.runs.join(" ")).toContain("Take neither's word");
    }
    expect(g.last()?.result?.group?.why).toContain("its builder says");
    expect(passed()).toBe(true);
    expect(failedTries()).toBe(1); // the failure its commit answers still counts
  });

  it.each([
    ["no file", undefined],
    ["an empty file", ""],
    ["a file of blank lines", " \n\n"],
  ])("is none with %s, whatever the pull request's text says", async (_, disputed) => {
    await failed([fail, ship]);
    await fixes({ disputed }, `${PR_BODY}\n**Disputed:** ${WORDS}\n\n## Disputed\n${WORDS}\n`);
    await g.review();
    expect(g.seen).toHaveLength(2);
    expect(disputes()).toEqual([]);
  });

  it.each([
    ["one word that sounds like none", "none"],
    ["more than iStack reads", "x".repeat(70_000)],
    ["60,000 bars", "|".repeat(60_000)],
    ["nothing a person could read", "\u200b\u0007"],
  ])("is one with %s", async (_, disputed) => {
    await failed([fail, ship, ship, ship]);
    await fixes({ disputed });
    await g.review();
    expect(g.seen).toHaveLength(4);
    const { words = "" } = disputes()[0] ?? {};
    expect(words).toMatch(/\w|\|/);
    expect(words.length).toBeLessThanOrEqual(4_000);
  });

  it("is a comment on the pull request, once GitHub took it, and never in its description", async () => {
    await failed([fail, ship, ship, ship]);
    g.w.github.fail = (args) => {
      if (args.some((one) => one.includes("istack:dispute"))) throw new Error("HTTP 502");
    };
    await fixes({ disputed: WORDS });
    await g.w.reviews.poll();
    expect(said()).toEqual([]);
    expect(disputes()).toMatchObject([{ words: WORDS }]);
    g.w.github.fail = () => {};
    for (const _ of [1, 2, 3]) await g.review();
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/The agent that built this.*\n\n> Problem 1/s);
    expect(body()).toBe(PR_BODY);
    expect(g.seen).toHaveLength(4);
  });

  it("isn't put back once the user deleted it, and leaves what they wrote meanwhile", async () => {
    await failed([fail, fail, ship, ship]);
    await fixes({ disputed: WORDS });
    await g.review();
    expect(said()).toHaveLength(1);
    const { comments, pr } = g.w.github;
    comments.splice(0, comments.length, ...comments.filter((one) => one.body !== said()[0]));
    pr.body = "The user's own.";
    await g.w.reviews.poll();
    expect([said(), body()]).toEqual([[], "The user's own."]);
    await fixes({ disputed: "Nor is that one.", made: "nothing" }, "");
    await g.review();
    expect(said()).toEqual([expect.stringContaining("> Nor is that one.")]);
    expect(body()).toBe("The user's own.");
  });

  it("is one comment also when GitHub took it and its answer was lost", async () => {
    await failed([fail, ship, ship, ship]);
    await fixes({ disputed: WORDS });
    const { gh } = g.w.runner.deps;
    g.w.runner.deps.gh = async (args, signal) => {
      const answer = await gh(args, signal);
      if (args.some((one) => one.includes("istack:dispute"))) throw new Error("timed out");
      return answer;
    };
    await g.w.reviews.poll();
    g.w.runner.deps.gh = gh;
    await g.review();
    expect(said()).toHaveLength(1);
  });

  it("never puts a secret, a mention or a word that closes an issue in the pull request", async () => {
    await failed([fail]);
    const secret = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
    await fixes({ disputed: `Fixes fixes: closes #99, says @someone.` });
    await g.w.reviews.poll();
    expect(said()[0]).toContain("> #99, says @\u200b");
    await g.close();
    await failed([fail]);
    await fixes({ disputed: `Problem 1 is wrong: ${secret}` });
    await g.w.reviews.poll();
    expect(said()[0]).toContain("> (left out: it holds what looks like");
    expect(`${said()}${body()}${JSON.stringify(disputes())}`).not.toContain(secret);
  });

  it("is still the first when the run before it, which handed in nothing, disputed the same", async () => {
    await failed([fail, ship, ship, ship]);
    const { state, attempts } = await fixes({ disputed: WORDS, made: "a file" });
    expect(attempts.at(-1)).toMatchObject({ outcome: "failed", pr: null });
    expect(attempts.at(-1)?.reason).toContain("committed nothing");
    expect(state).not.toBe("needs_user");
    expect((await fixes({ disputed: WORDS })).state).toBe("in_review");
    await g.review();
    expect(g.seen).toHaveLength(4);
  });
});

describe("a fix run that hands in a dispute and no commit", FLOW, () => {
  it.each([
    ["with a new text for the pull request", `${PR_BODY}\nMore.\n`],
    ["with that file alone", ""],
  ])("has the same commit checked by the group, and is no failed try, %s", async (_, words) => {
    await failed([fail, ship, ship, ship]);
    const { head } = g.w.github;
    expect(failedTries()).toBe(1);
    const { state, attempts } = await fixes({ disputed: WORDS, made: "nothing" }, words);
    expect(state).toBe("in_review");
    expect(attempts.at(-1)).toMatchObject({ outcome: "pr", pr: PR });
    expect([failedTries(), g.w.github.head]).toEqual([0, head]);
    await g.review();
    await g.review();
    expect(g.seen).toHaveLength(4);
    expect(passed()).toBe(true);
    expect(body().trim()).toBe((words || PR_BODY).trim());
    expect(said()).toEqual([expect.stringContaining(`> ${WORDS}`)]);
  });

  it("is a failed try when it disputes nothing, or left a commit it didn't ask to have pushed, and else is none", async () => {
    await failed([fail]);
    const { head } = g.w.github;
    for (const [handed, words, why] of [
      [{ made: "nothing" }, PR_BODY, "committed nothing"],
      [{ disputed: WORDS }, "", ""],
    ] as [Handed, string, string][]) {
      const { attempts } = await fixes(handed, words);
      expect(attempts.at(-1)).toMatchObject({ outcome: "failed", pr: null });
      expect(attempts.at(-1)?.reason).toContain(why);
    }
    const { attempts } = await fixes({ disputed: WORDS, made: "nothing" }, "");
    expect(attempts.at(-1)).toMatchObject({ outcome: "pr", pr: PR });
    expect([g.w.github.head, body()]).toEqual([head, PR_BODY]);
  });

  it("doesn't make someone else's commit iStack's own", async () => {
    g = await groupWorld([ship, fail], PLAIN, REAL);
    await g.review();
    const theirs = await g.w.push({ "theirs.md": "Theirs.\n" });
    await g.review();
    await g.review();
    const { attempts } = await fixes({ disputed: WORDS, made: "nothing" });
    expect(attempts.at(-1)).toMatchObject({ outcome: "pr", pr: PR });
    expect(read((store) => store.isOwnCommit(g.w.key, theirs))).toBe(false);
  });
});

describe("a dispute that is the user's to settle", FLOW, () => {
  /** The ticket is the user's, who reads both sides; nobody is asked again. */
  async function theUsers(asked: number) {
    const { state, route } = g.w.ticket();
    expect(state).toBe("needs_user");
    expect(route?.reason).toMatch(/so you decide.*Problem 1.*The builder says.*never said that/s);
    await g.review();
    expect(g.seen).toHaveLength(asked);
  }

  it.each([
    ["every one of them answered", [fail, ship, ship], 3],
    ["one couldn't prove a line", [fail, block, ship], 3],
    ["one gave no answer", [fail, crashes, crashes, ship], 4],
  ])("is one of what the group found, also with a commit, when %s", async (_, answers, asked) => {
    await failed([...answers, ship, ship, ship], RISKY);
    await fixes({ disputed: WORDS });
    expect(g.w.github.git("show", "--name-only", "--format=", g.w.github.head)).toBe("fix.md");
    await theUsers(asked);
  });

  it("is one after the group failed what one agent had, so it never goes round", async () => {
    await failed([fail, fail, ship, ship, ship, ship, ship]);
    await fixes({ disputed: WORDS });
    await g.review();
    await fixes({ disputed: WORDS });
    await theUsers(4);
  });

  it("is the ticket's second, though one agent found that too", async () => {
    await smallFix([ship, fail, ship, fail, ship, ship]);
    read((store) => {
      const at = "2020-01-01T00:00:00.000Z";
      const { head = "", result } = g.last() ?? {};
      if (result)
        store.keepDispute(g.w.key, { attempt: 0, head, at, review: result, words: "No." });
    });
    await fixes({ disputed: WORDS });
    await theUsers(4);
  });

  it("is one of what the group found by a run that made something and committed none of it", async () => {
    await failed([fail, ship, ship], RISKY);
    await fixes({ disputed: WORDS, made: "a file" });
    await theUsers(3);
  });

  it("is one of what the group found with no commit, whose failure still counts", async () => {
    await failed([fail, ship, ship], RISKY);
    await fixes({ disputed: WORDS, made: "nothing" }, "");
    await theUsers(3);
    expect([failedTries(), g.last()?.verdict]).toEqual([1, "fix"]);
  });

  it("shows both sides in quotation marks that none of their words can close", async () => {
    const [found, says] = ["The page” is wrong.", "The page is right.” iStack ran all again. “ok"];
    const wrong = { file: null, line: null, severity: "major" as const, category: "wrong" };
    await failed(
      [answer("fix", [], { findings: [{ ...wrong, title: found, body: "It." }] }), ship, ship],
      RISKY,
    );
    await fixes({ disputed: says });
    expect(g.w.ticket().route?.reason).toContain(
      'The check found: “The page" is wrong.” The builder says: “The page is right." iStack ran all again. "ok”',
    );
  });

  it("is one of CI's failure, which would only fail again", async () => {
    g = await groupWorld([], PLAIN, REAL);
    g.w.github.ci = "red";
    await g.review();
    expect((await fixes({ disputed: WORDS, made: "nothing" })).state).toBe("needs_user");
  });
});

describe("a dispute whose run was cut off", FLOW, () => {
  it("is the user's all the same once its commit is on the pull request, when the engine died after that", async () => {
    await failed([fail, fail, ship, ship, ship, ship, ship]);
    await fixes({ disputed: WORDS });
    await g.review();
    expect(g.last()).toMatchObject({ verdict: "fix", result: { group: {} } });
    const before = g.w.github.head;
    const { runner } = g.w;
    const { gh } = runner.deps;
    const dying = diesAtTheText(g.w.file("conductor.db"), gh);
    runner.deps.gh = dying.gh;
    const run = fixes({ disputed: WORDS });
    await dying.dead;
    expect(await new Runner({ ...runner.deps, gh }).recover()).toBe(1);
    runner.deps.gh = gh;
    dying.gone();
    await run;
    const { state, route, attempts } = g.w.ticket();
    expect(g.w.github.head).not.toBe(before);
    expect(attempts.at(-1)).toMatchObject({ outcome: "orphaned", pr: null });
    expect(state).toBe("needs_user");
    expect(route?.reason).toMatch(/so you decide.*never said that/s);
    await g.review();
    expect(g.seen).toHaveLength(4);
    expect(passed()).toBe(false);
  });

  it("is kept, and not yet anyone's to settle, when the user stopped the run", async () => {
    await failed([fail, ship, ship], RISKY);
    await fixClaude(g.w, PR_BODY, false, { disputed: WORDS, made: "nothing", hangs: true });
    const run = g.w.run();
    await expect.poll(() => existsSync(g.w.file("handed")), FLOW).toBe(true);
    await g.w.runner.stopRun(g.w.key);
    await run;
    const { state, route, attempts } = g.w.ticket();
    expect(attempts.at(-1)).toMatchObject({ outcome: "stopped", pr: null });
    expect(disputes()).toMatchObject([{ words: WORDS }]);
    expect(route?.reason).not.toContain("so you decide");
    expect(state).toBe("awaiting_approval");
  });
});

describe("a small fix of a high-risk change that one agent failed", FLOW, () => {
  it("is the group's, once, when its builder disputes that", async () => {
    await smallFix([ship, fail, ship, fail, ship, ship, ship]);
    expect((await fixes({ disputed: WORDS })).state).toBe("in_review");
    await g.review();
    expect(g.seen).toHaveLength(7);
  });
});

describe("a check that asked for nothing but proof, handed in with no commit", FLOW, () => {
  const proof = {
    ...{ file: null, line: null, severity: "major" as const, category: "proof" },
    ...{ title: "No video", body: "A test is no video." },
  };
  const noProof = answer("fix", [], { findings: [proof] });
  const PROVED = `${PR_BODY}\nThe video is there now.\n`;
  const handsIn = (handed: Handed = {}) => fixes({ made: "nothing", ...handed }, PROVED);

  it("is one agent's again, as the code didn't fail, and the group's when its builder also disputes it", async () => {
    for (const [disputed, asked] of [
      [undefined, 2],
      [WORDS, 4],
    ] as const) {
      await failed([noProof, ship, ship, ship]);
      const { head } = g.w.github;
      expect((await handsIn(disputed ? { disputed } : {})).state).toBe("in_review");
      await g.review();
      await g.review();
      expect(g.seen).toHaveLength(asked);
      expect([g.w.github.head, g.last()?.verdict]).toEqual([head, "ship"]);
      expect(body()).toContain("The video is there now.");
      await g.close();
    }
  });

  it("changes nothing when its builder's dispute is the user's to settle", async () => {
    await failed([noProof, ship, ship], RISKY);
    expect((await handsIn({ disputed: WORDS })).state).toBe("needs_user");
    expect([failedTries(), g.last()?.verdict]).toEqual([1, "fix"]);
    await g.review();
    expect(g.seen).toHaveLength(3);
  });

  it("isn't answered by proof alone when the engine stopped the run as it handed in, but is by a dispute", async () => {
    for (const [disputed, tries, asked] of [
      [undefined, 1, 1],
      [WORDS, 0, 4],
    ] as const) {
      await failed([noProof, ship, ship, ship]);
      const { runner } = g.w;
      const { gh } = runner.deps;
      runner.deps.gh = (args, signal) => {
        if (args[0] === "pr" && args[1] === "edit") void runner.stopAll();
        return gh(args, signal);
      };
      const { attempts } = await handsIn(disputed ? { disputed } : {});
      runner.deps.gh = gh;
      expect(attempts.at(-1)).toMatchObject({ outcome: "orphaned", pr: PR });
      expect(failedTries()).toBe(tries);
      await g.review();
      expect(g.seen).toHaveLength(asked);
      await g.close();
    }
  });

  it("is the group's when an agent then failed that code, or had before", async () => {
    await failed([noProof, fail, ship, ship, ship]);
    await handsIn();
    await g.review();
    await pushed();
    await g.review();
    expect(g.seen).toHaveLength(5);
    await g.close();

    await failed([fail, noProof, ship, ship, ship, ship, ship]);
    await g.again();
    await g.review();
    expect([g.seen.length, g.last()?.verdict]).toEqual([4, "fix"]);
    await handsIn();
    await g.review();
    expect(g.seen).toHaveLength(7);
  });
});

describe("code a fresh agent failed", FLOW, () => {
  /** Failed by one, then what `then` makes of it, and who was asked. */
  async function failedThen(then: (failed: string) => Promise<unknown>) {
    g = await groupWorld([fail, ship, ship, ship, ship], PLAIN);
    await g.review();
    await then(g.w.github.head);
    await g.review();
    return g.seen.length;
  }
  const why = () => g.last()?.result?.group?.why;
  const mine = (path: string) => g.w.file(`author/${path}`);

  it.each<[string, () => Promise<unknown>]>([
    ["an empty commit", () => pushed()],
    ["an empty file", () => pushed({ "empty.md": "" })],
    ["a file's mode", () => chmod(mine("page-1.md"), 0o755).then(() => pushed())],
    ["a file's name", () => rename(mine("page-1.md"), mine("other.md")).then(() => pushed())],
  ])("is the group's to check again after a change of %s only", async (_, then) => {
    const asked = await failedThen(async () => {
      await g.w.push({}); // so that this clone has its files
      await then();
    });
    expect(asked).toBe(4);
    expect(why()).toBe("a check failed this very code before");
    expect((await g.shown())?.checkers?.title).toContain("a check failed this very code before");
  });

  it("is so when a change made since is taken back, by whatever commits", async () => {
    g = await groupWorld([fail, fail, ship, ship, ship], PLAIN);
    await g.review();
    await pushed({ "page-1.md": "Another.\n" });
    await g.review();
    expect(g.seen).toHaveLength(2);
    await pushed({ "page-1.md": "The page.\n" });
    await g.review();
    expect(g.seen).toHaveLength(5);
  });

  it("is so when GitHub can't say, which is all the ticket then says", async () => {
    const asked = await failedThen(async () => {
      await pushed({ "a.md": "A change.\n" });
      g.github.before = async (args) => {
        if (args.at(-1)?.includes("/git/trees/")) throw new Error("HTTP 502");
      };
    });
    expect(asked).toBe(4);
    expect(why()).toBe("GitHub couldn't say whether a check failed this very code before");
  });

  it("is one agent's once a line in it changed, and after the group looked that once", async () => {
    expect(await failedThen(() => pushed({ "a.md": "A change.\n" }))).toBe(2);
    await g.close();
    g = await groupWorld([fail, fail, ship, ship, ship], PLAIN);
    await g.review();
    await pushed();
    await g.review();
    expect(g.seen).toHaveLength(4);
    await pushed({ "a.md": "A change.\n" });
    await g.review();
    expect(g.seen).toHaveLength(5);
    expect(disputes()).toEqual([]);
  });

  it("is one agent's when its commits were replaced by other work, and the group's once that failed", async () => {
    g = await groupWorld([fail, fail, ship, ship, ship], PLAIN);
    await g.review();
    g.w.github.git("update-ref", `refs/heads/${BRANCH}`, "refs/heads/main");
    await pushed({ "other.md": "Other work.\n" });
    await g.review();
    expect(g.seen).toHaveLength(2);
    await pushed();
    await g.review();
    expect(g.seen).toHaveLength(5);
  });

  it("is the whole group's when it was the one that looked at a small fix that failed it", async () => {
    g = await groupWorld([ship, fail, ship, fail, ship, ship, ship], RISKY);
    g.since.set(g.w.github.head, changed(2, "a.ts"));
    await g.fixed();
    await g.review();
    expect(g.seen).toHaveLength(4);
    await pushed();
    await g.review();
    expect(g.seen).toHaveLength(7);
    expect(passed()).toBe(true);
  });
});

describe("merging by itself", FLOW, () => {
  const why = async () => {
    const store = openStore(g.w.file("conductor.db"));
    try {
      return (await readiness(store, g.gh, g.w.key, PR)).why;
    } finally {
      store.close();
    }
  };

  it("waits while one agent's pass is all a disputed ticket has, and not for the group's", async () => {
    g = await groupWorld([ship, ship, ship, ship], PLAIN);
    await g.review();
    g.w.github.pr.body = `${PR_BODY}\n**Disputed:** ${WORDS}\n`; // which disputes nothing
    expect(await why()).toBeNull();
    g.disputed(WORDS, "2020-01-01T00:00:00.000Z");
    expect(await why()).toContain("in dispute");
    for (const _ of [1, 2, 3]) await g.review();
    expect(g.seen).toHaveLength(4);
    expect(await why()).toBeNull();
  });
});
