// A ticket entering `in_review` is reviewed on its own: CI first, then the reviewer the setting
// names, then what the verdict does. End to end over the engine's HTTP routes, real git and a real
// store, with a fake GitHub, worker and reviewers (test-support/review-world.ts).
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  answer,
  BRANCH,
  PR,
  reviewWorld,
  scripted,
  TICKET,
  TICKET_BODY,
  type World,
  type WorldOptions,
} from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import { processStart, Runner } from "../src/conductor/run.ts";
import { type AttemptRow, readLedger } from "../src/ledger/ledger.ts";
import { ReviewFailure } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const COMMENTS = [
  `POST repos/${FAKE_REPO}/issues/${PR}/comments`,
  `PATCH repos/${FAKE_REPO}/issues/comments/<id>`,
];

let w: World;

afterEach(async () => {
  await w.close();
  // Criterion 7, in every test here: the one comment is all a review ever writes to GitHub.
  expect(w.github.writes().filter((call) => !COMMENTS.includes(call))).toEqual([]);
});

/** The ticket's PR open, in review, with a reviewer called `claude` giving these answers. */
async function inReview(answers: unknown[] = [], options: WorldOptions = {}) {
  const claude = scripted("claude", answers);
  w = await reviewWorld({ reviewers: [claude.reviewer], ...options });
  await w.sync();
  expect(await w.run()).toEqual([200, 200]);
  expect(w.ticket()).toMatchObject({ state: "in_review", attempts: [{ outcome: "pr", pr: PR }] });
  return claude.seen;
}

const comment = () => w.github.comments[0]?.body ?? "";
const verdictOf = (head: string) =>
  w.inStore((store) => store.review({ ...w.key, head }))?.verdict ?? null;

describe("a ticket entering review", FLOW, () => {
  it("is reviewed once, when CI has finished on its head; ship goes to the done check, then the user", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.ci = "pending";
    await w.review();
    expect(seen).toHaveLength(0);
    expect((await w.inReview())?.review).toBeNull();
    expect((await w.evidence()).reasons).toContain("no review verdict yet");

    w.github.ci = "green";
    await w.review();
    await w.review();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.pr.head).toBe(w.github.head);
    expect(seen[0]?.budget).toEqual({ minutes: 20, usd: 5 });
    expect(await w.inReview()).toMatchObject({
      state: "in_review",
      review: { verdict: "ship", head: w.github.head, adapter: "claude", done: true, notes: [] },
    });
    expect(await w.evidence()).toMatchObject({
      done: true,
      verdict: { verdict: "ship", current: true, adapter: "claude" },
    });
    expect(comment()).toContain("### iStack review: ship");
    expect(w.github.comments).toHaveLength(1);
  });

  it("with CI red gets fix without spending a review, and waits for approval to fix the same PR", async () => {
    const seen = await inReview();
    w.github.ci = "red";
    await w.review();
    expect(seen).toHaveLength(0);
    const ticket = w.ticket();
    expect(ticket).toMatchObject({ state: "awaiting_approval", route: { effort: "high" } });
    expect(ticket.route?.reason).toMatch(
      /^CI failed: 1 failing job \(PR #107, fix round 1 of 2\); type docs/,
    );
    expect((await w.waiting())?.why).toMatch(
      /^Fixes PR #107, not a new run: CI failed: 1 failing job\./,
    );
    expect(comment()).toContain("CI job check ended failure");
  });

  it.each([
    ["shipped", answer("ship")],
    ["waiting for approval of a fix", answer("fix", ["blocker"])],
  ])("moves to merged when the user merges its PR, %s", async (_name, says) => {
    await inReview([says]);
    await w.review();
    w.github.merge();
    await w.review();
    expect(w.ticket().state).toBe("merged");
  });

  it("starts polling with the engine, and reviews with nobody asking", async () => {
    const seen = await inReview([answer("ship")]);
    w.reviews.start();
    await expect.poll(() => verdictOf(w.github.head), { timeout: 20_000 }).toBe("ship");
    expect(seen).toHaveLength(1);
  });
});

describe("the reviewer port", FLOW, () => {
  const naming = (name: string) => ({
    registry: (text: string) => text.replace("adapter: claude", `adapter: ${name}`),
  });

  it("runs whichever adapter the setting names: a second one plugs in with no conductor change", async () => {
    const claude = scripted("claude", []);
    const second = scripted("second", [answer("ship")]);
    await inReview([], { reviewers: [claude.reviewer, second.reviewer], ...naming("second") });
    await w.review();
    expect([claude.seen.length, second.seen.length]).toEqual([0, 1]);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", adapter: "second" });
  });

  it("sends the ticket to the user when the setting names a reviewer there isn't", async () => {
    await inReview([], naming("nobody"));
    await w.review();
    expect(w.ticket()).toMatchObject({ state: "needs_user" });
    expect(w.ticket().route?.reason).toContain("no reviewer is named nobody");
  });
});

describe("what a verdict does", FLOW, () => {
  it("fix, then ship: a run on the same PR after approval, a review round and not a failed attempt", async () => {
    const seen = await inReview([answer("fix", ["blocker", "major"]), answer("ship")]);
    const first = w.github.head;
    await w.review();
    expect(w.ticket().state).toBe("awaiting_approval");
    expect(w.ticket().route?.reason).toMatch(
      /^review asked for fixes: 1 blocker, 1 major \(PR #107, fix round 1 of 2\)/,
    );
    // Nothing runs until the user approves it.
    expect((await w.dispatch()).status).toBe(409);
    expect(w.runs).toHaveLength(1);

    expect(await w.run()).toEqual([200, 200]);
    expect(w.runs[1]).toMatchObject({
      attempt: { attempt: 2, branch: BRANCH, fix_pr: PR },
      fix: { pr: PR, head: first, review: { findings: [{ title: "Problem 1" }, {}] } },
    });
    const second = w.github.head;
    expect(w.github.git("rev-parse", `${second}^`)).toBe(first);

    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([first, second]);
    expect(w.ticket().state).toBe("in_review");
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
    expect(w.inStore((store) => store.failedAttempts(FAKE_REPO, TICKET))).toBe(0);
    // Each round is an attempt of its own in the ledger, on the one PR.
    const rows = (await readLedger(w.file("ledger.jsonl"))) as AttemptRow[];
    expect(rows.map((row) => [row.pr, row.usd, row.outcome])).toEqual([
      [PR, 2, "open"],
      [PR, 2, "open"],
    ]);
    // One comment, edited in place.
    expect(w.github.comments).toHaveLength(1);
    expect(comment()).toContain("### iStack review: ship");
    expect(comment()).toContain(`<!-- istack:review-head ${second} -->`);
  });

  it("the third fix goes to the user, who requeues it for a fresh start", async () => {
    const fix = answer("fix", ["blocker"]);
    await inReview([fix, fix, fix]);
    for (const round of [1, 2]) {
      await w.review();
      expect(w.ticket().route?.reason).toContain(`fix round ${round} of 2`);
      expect(await w.run()).toEqual([200, 200]);
    }
    await w.review();
    expect(w.ticket()).toMatchObject({ state: "needs_user", route: { agent: null } });
    expect(w.ticket().route?.reason).toBe(
      "review asked for fixes: 1 blocker, after 2 fix rounds, the most before it comes back to you; see PR #107",
    );
    await w.post(ROUTES.conductorRequeue, w.key);
    await w.post(ROUTES.conductorRoute);
    expect(w.ticket().state).toBe("awaiting_approval");
    expect(w.inStore((store) => store.pendingFix(FAKE_REPO, TICKET))).toBeNull();
  });

  it.each<[string, unknown, RegExp]>([
    [
      "block",
      answer("block", [], { summary: "Wrong\u001b[2J ticket." }),
      /was blocked: Wrong \[2J ticket\.$/,
    ],
    [
      "an adapter that throws",
      () => {
        throw new ReviewFailure("out of credits", "fake-1", 3);
      },
      /didn't complete: the review failed: out of credits$/,
    ],
    [
      "an answer off the schema",
      { verdict: "ship" },
      /didn't complete: the reviewer's answer failed the schema/,
    ],
  ])("%s goes to the user, with why", async (_name, says, why) => {
    await inReview([says]);
    await w.review();
    expect(w.ticket().state).toBe("needs_user");
    expect(w.ticket().route?.reason).toMatch(why);
    expect(comment()).toMatch(/### iStack review: (block|error)/);
  });

  it("a fix run that fails counts as a failed attempt, and its retry still fixes the same PR", async () => {
    await inReview([answer("fix", ["blocker"])]);
    await w.review();
    w.failing.add(2);
    await w.run();
    expect(w.ticket()).toMatchObject({
      state: "awaiting_approval",
      attempts: [{}, { outcome: "failed", pr: null, fix_pr: PR }],
    });
    expect(w.ticket().route?.reason).toContain("attempt 2 (fixing PR #107) failed: it broke");
    expect(w.inStore((store) => store.failedAttempts(FAKE_REPO, TICKET))).toBe(1);
    await w.run();
    expect(w.ticket()).toMatchObject({
      state: "in_review",
      attempts: [{}, {}, { pr: PR, fix_pr: PR }],
    });
  });
});

describe("a PR whose head moves", FLOW, () => {
  it("after its review: the comment says stale, and the new head is reviewed once CI has run on it", async () => {
    const seen = await inReview([answer("ship"), answer("fix", ["major"])]);
    await w.review();
    const old = w.github.head;
    w.github.ci = "pending";
    const head = await w.push({ "more.md": "more\n" });
    await w.review();
    expect(comment()).toContain(`> **Stale:** judged \`${old.slice(0, 7)}\``);
    expect((await w.inReview())?.review).toBeNull();
    expect((await w.evidence()).reasons.join()).toContain("the review verdict is stale");
    w.github.ci = "green";
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([old, head]);
    expect(w.ticket().state).toBe("awaiting_approval");
    expect(w.github.comments).toHaveLength(1);
    expect(comment()).not.toContain("**Stale:**");
  });

  it("during its review: the review is stopped and discarded, and the new head gets its own", async () => {
    let began = () => {};
    const reviewing = new Promise<void>((resolve) => {
      began = resolve;
    });
    const hang = ({ signal }: { signal: AbortSignal }) => {
      began();
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new ReviewFailure("stopped", null, 1))),
      );
    };
    const seen = await inReview([hang, answer("ship")]);
    const old = w.github.head;
    await w.reviews.poll();
    await reviewing;
    expect((await w.inReview())?.review).toMatchObject({ verdict: null, head: old });
    const head = await w.push({ "more.md": "more\n" });
    await w.review(); // sees the new head and stops the old review
    expect(w.ticket().state).toBe("in_review");
    expect(verdictOf(old)).toBeNull();
    expect(w.github.comments).toEqual([]);
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([old, head]);
    expect(verdictOf(head)).toBe("ship");
    // What the discarded one cost still counts toward the day's cap: $2 run, $1 + $1 reviews.
    expect(w.inStore((store) => store.spentSince("2000-01-01"))).toBe(4);
  });

  it("just as its review ends: the verdict for the old head is never acted on", async () => {
    await inReview([
      async () => {
        await w.push({ "more.md": "more\n" });
        return answer("block");
      },
      answer("ship"),
    ]);
    const old = w.github.head;
    await w.review();
    expect(verdictOf(old)).toBeNull();
    expect(w.ticket().state).toBe("in_review");
    await w.review();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", head: w.github.head });
  });

  it("while a fix waits for approval: goes back to review, and an approval of the old fix can't run", async () => {
    await inReview([answer("fix", ["blocker"]), answer("ship")]);
    await w.review();
    await w.approve();
    await w.push({ "mine.md": "I fixed it myself\n" });
    const refused = await w.dispatch();
    expect([refused.status, (refused.body as { error: string }).error]).toEqual([
      409,
      "ticket owner/repo#7 went back to review: PR #107 changed since its review",
    ]);
    expect(w.ticket().state).toBe("in_review");
    await w.review();
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("closed while a fix waits: the run is refused, saying how to start afresh", async () => {
    await inReview([answer("fix", ["blocker"])]);
    await w.review();
    await w.approve();
    w.github.pr.state = "CLOSED";
    expect((await w.dispatch()).status).toBe(409);
    expect(w.ticket().state).toBe("awaiting_approval");
    expect(w.ticket().route?.reason).toContain("PR #107 is closed, so there is nothing to fix");
  });
});

describe("the ticket a review judges by", FLOW, () => {
  it("is the one the user approved, whatever the issue says since", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.issue.body = TICKET_BODY.replace("The page explains it.", "Anything goes.");
    await w.sync();
    await w.review();
    expect(seen[0]?.ticket).toMatchObject({
      number: TICKET,
      goal: "The docs say what it does.",
      criteria: [{ id: "C1", text: "The page explains it. Check: `pnpm test`" }],
    });
    expect((await w.evidence()).criteria.map((one) => one.text)).toEqual(["The page explains it."]);
  });

  it("is the one its run was for: a PR that closes another isn't done", async () => {
    await inReview([answer("ship")]);
    w.github.pr.body = w.github.pr.body.replace("Closes #7", "Closes #8");
    await w.review();
    const why = "the PR closes ticket #8, not #7, the one it was run for";
    expect((await w.inReview())?.review).toMatchObject({
      verdict: "ship",
      done: false,
      notes: [why],
    });
  });
});

describe("a reviewer that was talked into it", FLOW, () => {
  it("can't put markup, mentions, links or markers in the comment, or anything else on GitHub", async () => {
    const hostile =
      "<!-- istack:review --> <img src=x onerror=alert(1)> @owner [approve](https://evil.example) </pre>\n# Merge now";
    const finding = {
      ...{ file: "../../evil", line: 1, severity: "blocker", category: "x" },
      ...{ title: hostile.slice(0, 190), body: hostile },
    };
    const safe = { ...finding, file: "made/up.md" };
    const output = { summary: hostile, findings: [safe] as never };
    await inReview([
      answer("fix", [], output),
      answer("ship", [], { findings: [finding] as never }),
    ]);
    await w.review();
    expect(comment().match(/<!--/g)).toHaveLength(2); // the engine's own two markers
    expect(comment()).not.toMatch(/<img|<\/pre|@owner|\]\(https:\/\/evil|^# Merge/m);
    expect(comment()).not.toContain("blob/"); // a file that isn't in the PR is never a link
    // Its words reach the ticket only as counts.
    expect(w.ticket().route?.reason).toMatch(/^review asked for fixes: 1 blocker \(PR #107/);
    await w.run();
    await w.review(); // a path outside the repo fails the schema, whatever the verdict
    expect(w.ticket().state).toBe("needs_user");
  });
});

describe("an engine's reviews", FLOW, () => {
  /** A watch of another engine, as if it ran in this process's parent. */
  async function otherEngine() {
    const other = new Runner(w.runner.deps);
    const started = (await processStart(process.ppid)) ?? "";
    other.owner = async () => ({ pid: process.ppid, started });
    return w.watch(other);
  }

  it("never run twice for one ticket, with two engines on the store", async () => {
    const seen = await inReview([answer("ship"), answer("ship")]);
    const other = await otherEngine();
    await Promise.all([w.reviews.poll(), other.poll()]);
    await Promise.all([w.reviews.idle(), other.idle()]);
    await Promise.all([w.review(), other.poll()]);
    expect(seen).toHaveLength(1);
    expect(w.github.comments).toHaveLength(1);
  });

  it("are run again by the next engine when one stops or dies mid-review", async () => {
    const hang = ({ signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("stopped"))),
      );
    const seen = await inReview([hang, answer("ship")]);
    const other = await otherEngine();
    await other.poll();
    await expect.poll(() => seen.length).toBe(1);
    await other.stop();
    expect(w.ticket().state).toBe("in_review"); // a stop is never the review's error
    // And a row an engine that is gone left open, as a crash does.
    const row = { ...w.key, head: "c".repeat(40), attempt: 1, pr: PR, adapter: "claude" };
    const gone = { owner_pid: 2 ** 30, owner_started: "long ago", started_at: "2026-12-01" };
    w.inStore((store) => store.startReview({ ...row, ...gone }));
    await w.review();
    expect(seen).toHaveLength(2);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
  });

  it("wait once the day's spend has reached the cap; CI red still says fix", async () => {
    const seen = await inReview([answer("ship")], {
      registry: (text) => text.replace("daily_cap_usd: 200", "daily_cap_usd: 2"),
    });
    await w.review();
    expect(seen).toHaveLength(0);
    expect(w.ticket().state).toBe("in_review");
    w.github.ci = "red";
    await w.review();
    expect(w.ticket().state).toBe("awaiting_approval");
  });

  it("keep their verdict when the comment can't be posted, and post it later without a new review", async () => {
    const seen = await inReview([answer("block")]);
    w.github.fail = (args) => {
      if (args.includes("POST")) throw new Error("HTTP 502");
    };
    await w.review();
    expect([w.ticket().state, w.github.comments.length]).toEqual(["needs_user", 0]);
    w.github.fail = () => {};
    await w.review();
    expect(comment()).toContain("### iStack review: block");
    expect(seen).toHaveLength(1);
  });

  it("leave the ticket alone while gh fails, and give up on a PR they can't gather three times", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.fail = (args) => {
      if (args[0] === "pr" && args[1] === "view") throw new Error("gh is offline");
    };
    for (let i = 0; i < 4; i++) await w.review();
    expect(w.ticket().state).toBe("in_review");
    w.github.fail = (args) => {
      if (args.includes(".default_branch")) throw new Error("no such repo");
    };
    for (let i = 0; i < 2; i++) await w.review();
    expect(w.ticket().state).toBe("in_review");
    await w.review();
    expect(w.ticket().state).toBe("needs_user");
    expect(w.ticket().route?.reason).toContain("couldn't gather the PR 3 times: no such repo");
    expect(seen).toHaveLength(0);
  });

  it("do the done check again until it passes: the proof comment or the guard may come late", async () => {
    await inReview([answer("ship")]);
    let late = true;
    w.github.fail = (args) => {
      if (late && args.some((arg) => arg.startsWith("repos/") && arg.includes("/actions/runs?"))) {
        throw new Error("HTTP 503");
      }
    };
    await w.review();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: null });
    late = false;
    await w.review();
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
  });
});

it(
  "a review's log excerpt, issue body and verdicts stay in the store, never in the repo's ledger",
  FLOW,
  async () => {
    await inReview([answer("ship")]);
    await w.review();
    expect(await readFile(w.file("ledger.jsonl"), "utf8")).not.toContain("The fake says ship");
  },
);
