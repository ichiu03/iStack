// A PR that CI or its review sent back is fixed by its own agent with no second yes, unless the PR
// waits for the user: for their label, as high risk, or as what can't be undone. One that had passed and
// then clashed with what others merged isn't a failed try, but can't go on for ever either.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { asLeftByADeadEngine } from "../../test-support/one-owner-world.ts";
import {
  answer,
  openedWorld,
  PR,
  PR_BODY,
  TICKET,
  type World,
  type WorldOptions,
} from "../../test-support/review-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { againView } from "../src/conductor/last-try.ts";
import { Starts } from "../src/conductor/starts.ts";
import type { TicketStore } from "../src/conductor/store.ts";

let w: World;
let starts: Starts;
afterEach(async () => {
  await starts.stop();
  await w.close();
});

async function opened(answers: unknown[], options?: WorldOptions) {
  ({ w } = await openedWorld(answers, options));
  const places = { workDir: w.file("work"), runsDir: w.file("runs") };
  starts = new Starts({ runner: w.runner, places, repo: FAKE_REPO });
}

/** One look at the PR, and at what is due to start, with the run that starts to its end. */
async function look() {
  await w.review();
  await starts.poll();
  await starts.idle();
  await w.runner.idle();
}

const shown = async () => (await w.board()).tickets[0];
const FIX = answer("fix", ["blocker"]);

describe("a PR that was sent back", { timeout: 60_000 }, () => {
  it.each([
    ["CI", [answer("ship")], () => Object.assign(w.github, { ci: "red" })],
    ["its review", [FIX, answer("ship")], () => {}],
  ])("by %s is fixed with no second yes, on its own branch", async (_, answers, breaks) => {
    await opened(answers);
    breaks();
    await look();
    expect(w.runs[1]).toMatchObject({ attempt: { attempt: 2, fix_pr: PR }, fix: { pr: PR } });
    expect(w.ticket()).toMatchObject({ state: "in_review" });
    w.github.ci = "green";
    await look();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
    expect(w.runs).toHaveLength(2);
  });

  it("twice gets a last look, not a third try", async () => {
    await opened([FIX, FIX]);
    await look();
    await look();
    await look();
    expect(w.ticket().attempts.map(({ outcome }) => outcome)).toEqual(["pr", "pr", "looked"]);
    expect((await shown())?.last_look?.tries).toEqual([
      "Review asked for fixes: 1 blocker (pull request #107).",
      "Review asked for fixes: 1 blocker (pull request #107).",
    ]);
    expect(w.ticket().state).toBe("needs_user");
  });

  const LABEL = "tests-approved";
  /** The ticket's risk label, as GitHub has it from its first day. */
  const risk = (level: string) => async () => {
    w.inStore((store) => {
      const { created_at, updated_at, state, ...facts } = store.ticket(FAKE_REPO, TICKET) ?? {};
      store.upsert({ ...facts, risk: level } as never, new Date());
      store.keepYes(w.key);
    });
    const labels = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? `risk:${level}` : one));
    w.github.issue = { ...issue(TICKET, labels), body: w.github.issue.body };
  };
  const GUARDED = { files: { "biome.json": "{}\n" } };

  it.each<[string, () => unknown, RegExp, WorldOptions?]>([
    [
      "needs their label",
      () => {},
      /only you may approve, so it waits for your tests-approved/,
      GUARDED,
    ],
    ["is high risk", risk("high"), /high risk, so it waits for you/],
    [
      "can't be undone",
      () => Object.assign(w.github.pr, { body: `${PR_BODY}\nDoor: one-way\n` }),
      /can't be undone \(its pull request says so\), so it waits for you/,
    ],
  ])("waits for the user when it %s", async (_, act, why, options) => {
    await opened([FIX], options);
    await act();
    await look();
    await look();
    expect(w.runs).toHaveLength(1);
    const { state, yes_again } = (await shown()) ?? {};
    expect([state, yes_again]).toEqual(["awaiting_approval", expect.stringMatching(why)]);
    // What their yes is to, in the approval's own words.
    expect((await w.waiting())?.why).toMatch(/^Fixes PR #107, not a new run: /);
  });

  it("waits for the user when it became theirs after its review and before the fix started", async () => {
    await opened([FIX]);
    await w.review();
    expect(w.ticket().state).toBe("approved");
    w.github.pr.body += "\nDoor: one-way\n";
    await starts.poll();
    await starts.idle();
    expect([w.runs.length, w.ticket().state]).toEqual([1, "awaiting_approval"]);
    expect((await shown())?.yes_again).toMatch(/can't be undone \(its pull request says so\)/);
  });

  const mine = () => w.push({ "mine.md": "the user's own\n" });
  const tries = () => w.inStore((store) => store.failedTries(FAKE_REPO, TICKET));

  /** The review's fix never starts, and is no failed try: the PR holds the user's own commits. */
  async function waitsForTheirs() {
    await look();
    await look();
    expect([w.runs.length, tries()]).toEqual([1, 0]);
    expect(await shown()).toMatchObject({
      state: "awaiting_approval",
      yes_again: expect.stringMatching(/holds commits iStack didn't put there/),
    });
  }

  it("waits for the user when it is for commits they pushed, and is no failed try of the agent's", async () => {
    await opened([FIX]);
    await mine();
    await waitsForTheirs();
  });

  it("goes on by itself after a try that failed, once they said yes to a fix of their commits", async () => {
    await opened([FIX]);
    await mine();
    await look();
    w.failing.add(2);
    await w.run();
    await look();
    expect(w.ticket().attempts.map(({ outcome }) => outcome)).toEqual(["pr", "failed", "pr"]);
  });

  it("is one failed try of a run at most, when the user pushed before its fix started", async () => {
    await opened([FIX, FIX]);
    await w.review();
    await mine();
    await starts.poll(); // the fix no longer fits, so the PR goes back to review
    await starts.idle();
    await look();
    await look();
    expect([w.runs.length, tries()]).toEqual([1, 1]);
    expect((await shown())?.state).toBe("awaiting_approval");
    await w.run(); // their yes, and a second failed try, on top of their commits
    expect(w.ticket().state).toBe("in_review");
    expect(w.ticket().attempts.at(-1)).toMatchObject({ attempt: 2, outcome: "pr" });
  });

  it("goes on once a person put the label on, but not when a workflow did", async () => {
    await opened([FIX, FIX], GUARDED);
    w.github.labels = [{ name: LABEL, by: "Bot" }];
    await look();
    expect(w.runs).toHaveLength(1);
    await w.run(); // the user's yes to that one
    w.github.labels = [{ name: LABEL, by: "User" }];
    await look();
    expect(w.ticket().attempts.at(-1)).toMatchObject({ outcome: "looked" }); // no yes asked for
  });

  it("starts nothing while GitHub can't say whether it waits for the user", async () => {
    const fails = (args: string[]) => {
      if (args.some((one) => one.includes(`pulls/${PR}/files`))) throw new Error("HTTP 502");
    };
    await opened([
      () => {
        w.github.fail = fails; // from its review on, which asks GitHub that too before it starts
        return FIX;
      },
    ]);
    await look();
    expect([w.runs.length, w.ticket().state]).toEqual([1, "approved"]);
    expect((await shown())?.start?.state).toBe("retrying");
  });

  /** What someone else merged comes in, as iStack has GitHub bring the PR's branch up to date. */
  const updated = (files: Record<string, string>) => {
    w.inStore((store) => store.setUpdated(w.key, w.github.head));
    w.github.update(files);
  };

  it("waits when the user pushed after iStack brought its branch up to date", async () => {
    await opened([FIX]);
    updated({ "theirs.md": "merged by someone else\n" });
    await mine();
    await waitsForTheirs();
  });

  it("waits when its engine died in the fix, and the PR now holds a secret", async () => {
    await opened([FIX]);
    await look();
    expect(w.runs).toHaveLength(2);
    w.github.pr.body += `\nghp_${"a".repeat(36)}\n`;
    asLeftByADeadEngine(w.file("conductor.db"), 2);
    expect(await w.runner.recover()).toBe(1);
    expect(w.ticket().attempts.at(-1)).toMatchObject({ attempt: 2, outcome: "orphaned" });
    expect(await shown()).toMatchObject({
      state: "awaiting_approval",
      yes_again: expect.stringContaining("replace that one and close the pull request first"),
    });
  });

  it("after it had passed isn't a failed try, but goes on by itself three times at most", async () => {
    const both = [answer("ship"), FIX];
    await opened([...both, ...both, ...both, ...both]);
    const going: (string | undefined)[] = [];
    // The engine reads the PR as the run hands it in: what the window says of that run then.
    const saying = (store: TicketStore) => {
      const ticket = store.routedTicket(FAKE_REPO, TICKET);
      if (ticket?.state === "running") going.push(againView(store, ticket, 2).again?.why);
    };
    w.github.fail = (args) => {
      if (args.includes("body") && args.includes("--jq")) w.inStore(saying);
    };
    for (let clash = 1; clash <= 4; clash++) {
      await look();
      expect((await w.inReview())?.review?.verdict).toBe("ship");
      updated({ [`theirs-${clash}.md`]: "merged by someone else\n" });
      await look();
      expect(tries()).toBe(0);
    }
    expect(going).toEqual(
      Array(3).fill(
        "Its work had passed, then other changes came into its branch. Review asked for fixes: 1 blocker (pull request #107).",
      ),
    );
    expect(w.runs).toHaveLength(4);
    expect(await shown()).toMatchObject({
      state: "awaiting_approval",
      yes_again:
        "its work was cut short, or clashed with what others merged, 4 times, and iStack goes on by itself only 3 times",
    });
  });
});
