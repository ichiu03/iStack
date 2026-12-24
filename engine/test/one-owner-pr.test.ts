// A PR that CI or its review sent back is fixed by its own agent with no second yes, unless the PR
// waits for the user: for their label, as high risk, or as what can't be undone. One that had passed and
// then clashed with what others merged isn't a failed try, but can't go on for ever either.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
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
import { Starts } from "../src/conductor/starts.ts";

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
  const workflow = () => w.push({ "biome.json": "{}\n" });

  it.each<[string, () => unknown, RegExp]>([
    ["needs their label", workflow, /only you may approve, so it waits for your tests-approved/],
    ["is high risk", risk("high"), /high risk, so it waits for you/],
    [
      "can't be undone",
      () => Object.assign(w.github.pr, { body: `${PR_BODY}\nDoor: one-way\n` }),
      /can't be undone \(its pull request says so\), so it waits for you/,
    ],
  ])("waits for the user when it %s", async (_, act, why) => {
    await opened([FIX]);
    await act();
    await look();
    await look();
    expect(w.runs).toHaveLength(1);
    const { state, yes_again } = (await shown()) ?? {};
    expect([state, yes_again]).toEqual(["awaiting_approval", expect.stringMatching(why)]);
  });

  it("goes on once a person put the label on, but not when a workflow did", async () => {
    await opened([FIX, FIX]);
    await workflow();
    w.github.labels = [{ name: LABEL, by: "Bot" }];
    await look();
    expect(w.runs).toHaveLength(1);
    await w.run(); // the user's yes to that one
    w.github.labels = [{ name: LABEL, by: "User" }];
    await look();
    expect(w.ticket().attempts.at(-1)).toMatchObject({ outcome: "looked" }); // no yes asked for
  });

  it("starts nothing while GitHub can't say whether it waits for the user", async () => {
    await opened([FIX]);
    w.github.fail = (args) => {
      if (args.some((one) => one.includes(`pulls/${PR}/files`))) throw new Error("HTTP 502");
    };
    await look();
    expect([w.runs.length, w.ticket().state]).toEqual([1, "approved"]);
    expect((await shown())?.start?.state).toBe("retrying");
  });

  it("after it had passed isn't a failed try, but goes on by itself three times at most", async () => {
    const both = [answer("ship"), FIX];
    await opened([...both, ...both, ...both, ...both]);
    for (let clash = 1; clash <= 4; clash++) {
      await look();
      expect((await w.inReview())?.review?.verdict).toBe("ship");
      await w.push({ [`theirs-${clash}.md`]: "merged by someone else\n" });
      await look();
      expect(w.inStore((store) => store.failedTries(FAKE_REPO, TICKET))).toBe(0);
    }
    expect(w.runs).toHaveLength(4);
    expect(await shown()).toMatchObject({
      state: "awaiting_approval",
      yes_again:
        "its work was cut short, or clashed with what others merged, 4 times, and iStack goes on by itself only 3 times",
    });
  });
});
