// What GitHub never brings: a pull request's CI, its guard's status or its proof comment. Each such wait has an end,
// where the ticket is the user's with the reason. Over a real store and git, with a fake GitHub (review-world.ts,
// pr-fake.ts).
import { afterEach, describe, expect, it } from "vitest";
import { greenWorld, HEAD, PR_REPO, type PrWorld, prFakeGh } from "../../test-support/pr-fake.ts";
import {
  answer,
  openedWorld,
  PR,
  switchReviews,
  type World,
  type WorldOptions,
} from "../../test-support/review-world.ts";
import { type CatchUp, ROUTES } from "../src/api.ts";
import { pressFor } from "../src/conductor/catch-up-picks.ts";
import { NoChecks } from "../src/conductor/no-checks.ts";
import { ciFailed, doneCheck, leftToUser } from "../src/review/done-check.ts";
import { readFacts } from "../src/review/facts.ts";
import { readCi } from "../src/review/gather.ts";
import type { ReviewResult } from "../src/review/verdict.ts";

const FLOW = { timeout: 60_000 };
const MINUTE = 60_000;
const NOW = new Date("2026-12-25T12:00:00Z");
const before = (minutes: number, now = NOW) =>
  new Date(now.getTime() - minutes * MINUTE).toISOString();
const RUN = `https://github.com/${PR_REPO}/actions/runs/900`;

const SHIP: ReviewResult = {
  ...{ verdict: "ship", findings: [], summary: "Right.", reviewedHead: HEAD, adapter: "fake" },
  criteria: ["C1", "C2"].map((id) => ({ id, status: "met", proof: "seen", why: "it does" })),
  ...{ model: "fake-1", costUsd: 0, minutes: 1 },
};

/** Why the PR of a world changed so is the user's. */
async function left(change: (world: PrWorld) => void, repo = PR_REPO) {
  const world = greenWorld(repo);
  Object.assign(world.pr, { url: `https://github.com/${repo}/pull/5`, updatedAt: before(5) });
  change(world);
  const gh = prFakeGh(() => world);
  return leftToUser(doneCheck(await readFacts(gh, repo, 5, undefined, NOW), SHIP));
}
const endedAt = (world: PrWorld, minutes: number, more = {}) =>
  Object.assign(world.runs[0] as object, { updated_at: before(minutes) }, more);

describe("a pull request whose review passed", () => {
  it.each<[string, (world: PrWorld) => void, string]>([
    [
      "guard",
      (world) => {
        world.statuses = [];
      },
      "test-guard hasn't passed on the head (missing): no test-guard status on aaaaaaa",
    ],
    [
      "proof comment",
      (world) => {
        world.comments = [];
      },
      "CI's proof comment is missing from the PR",
    ],
  ])("waits an hour from CI's end for its %s, and is the user's then", async (_, without, why) => {
    const endedFor = (minutes: number) =>
      left((world) => {
        without(world);
        endedAt(world, minutes);
      });
    expect(await endedFor(59)).toBeNull();
    expect(await endedFor(60)).toBe(`${why}, an hour after its CI ended`);
  });

  it("is the user's an hour after its CI was cancelled, and nobody started it again", async () => {
    const cancelled = (minutes: number) =>
      left((world) => endedAt(world, minutes, { conclusion: "cancelled" }));
    expect(await cancelled(59)).toBeNull();
    expect(await cancelled(60)).toBe(`its CI was cancelled: ${RUN}`);
  });

  it("isn't the user's for that while CI runs again, or for a check that failed", async () => {
    const running = { status: "in_progress", conclusion: null };
    const red = { conclusion: "failure" };
    for (const more of [running, red]) {
      const what = (world: PrWorld) => {
        world.comments = [];
        endedAt(world, 600, more);
      };
      expect(await left(what)).toBeNull();
    }
    const guard = (world: PrWorld) => {
      Object.assign(world.statuses[0] as object, { state: "failure" });
      endedAt(world, 600);
    };
    expect(await left(guard)).toBeNull();
  });

  it("is the user's when CI never started, once an hour went by with nothing new on it", async () => {
    const quiet = (minutes: number) =>
      left((world) => {
        world.runs = [];
        Object.assign(world.pr, { updatedAt: before(minutes) });
      });
    expect(await quiet(59)).toBeNull();
    expect(await quiet(60)).toBe("GitHub started no CI on it");
  });

  it("is the user's at once when GitHub ended its jobs before their first step", async () => {
    const jobs = (world: PrWorld, steps: string[][]) => {
      endedAt(world, 0, { conclusion: "failure" });
      const step = { status: "completed", conclusion: "failure" };
      world.jobs[900] = ["code", "check"].map((name, i) => ({
        ...{ id: i, name, ...step },
        steps: (steps[i] ?? []).map((one, n) => ({ number: n, name: one, ...step })),
      }));
    };
    const why = `GitHub didn't start its checks: ${RUN}`;
    expect(await left((world) => jobs(world, [[], []]))).toBe(why);
    expect(await left((world) => jobs(world, [[], ["Lint"]]))).toBe(why); // the one that needs the others ran
    expect(await left((world) => jobs(world, [["Lint"], []]))).toBeNull(); // one that really failed
  });
});

it("reads its CI and the ticket it closes under GitHub's own name for the repo", async () => {
  const world = greenWorld("octo/second");
  Object.assign(world.pr, {
    url: "https://github.com/Octo/Second/pull/5",
    closes: ["Octo/Second#7"],
  });
  Object.assign(world.runs[0] as object, { head_repository: { full_name: "Octo/Second" } });
  const gh = prFakeGh(() => world);
  const page = doneCheck(await readFacts(gh, "octo/second", 5), SHIP);
  expect(page).toMatchObject({ done: true, reasons: [], ticket: { number: 7 } });
});

describe("a ticket in review", FLOW, () => {
  let w: World;
  afterEach(() => w.close());

  const inReview = async (answers: unknown[] = [], options: WorldOptions = {}) => {
    const { w: opened, seen } = await openedWorld(answers, options);
    w = opened;
    return seen;
  };
  const look = async () => {
    await w.review();
    await new NoChecks({ runner: w.runner, repo: w.key.repo }).poll();
  };
  const stands = () => [w.ticket().state, w.ticket().route?.reason];
  const off = { registry: (text: string) => switchReviews(text, false) };

  it.each([
    ["on", {}],
    ["off", off],
  ])("is the user's when no CI ever starts on it, with reviews %s", async (_, options) => {
    const seen = await inReview([], options);
    w.github.ci = "missing";
    w.github.touched = before(50, new Date());
    await look();
    expect(stands()[0]).toBe("in_review");
    w.github.touched = before(61, new Date());
    await look();
    expect(stands()).toEqual([
      "needs_user",
      `PR #${PR} can't be checked: GitHub started no CI on it`,
    ]);
    expect(seen).toHaveLength(0);
  });

  it("is the user's when GitHub didn't start its checks: no review, and no fix to pay for", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.ci = "unstarted";
    expect(await readCi(w.github.gh, w.key.repo, w.github.head)).toMatchObject({
      state: "unstarted",
    });
    await look();
    await look();
    const why = `PR #${PR} can't be checked: GitHub didn't start its checks: ${RUN}`;
    expect(stands()).toEqual(["needs_user", why]);
    expect([seen.length, w.ticket().attempts.length, w.github.comments.length]).toEqual([0, 1, 0]);
    expect(w.inStore((s) => s.latestReview(w.key.repo, w.key.number))).toBeUndefined();
    expect(ciFailed((await w.evidence()).ci)).toBe("GitHub didn't start its checks");
    const { report } = (await w.post(ROUTES.catchUp)).body as { report: CatchUp };
    const [first] = report.waiting;
    expect(first?.recommended.pick).toBe(
      "Run its checks again on GitHub, then ask for another review.",
    );
    expect(first && pressFor(first)).toBe("open_pr");
    // Run again on GitHub, it is reviewed when the user asks for that.
    w.github.ci = "green";
    await w.reviewAgain();
    await look();
    expect([stands()[0], seen.length]).toEqual(["in_review", 1]);
  });

  it("is the user's when CI passed and its proof comment never came, though its review passed", async () => {
    await inReview([answer("ship")]);
    w.github.proofPosted = false;
    w.github.guard = null;
    w.github.ended = before(10, new Date());
    await look();
    await look();
    expect(stands()[0]).toBe("in_review");
    w.github.ended = before(61, new Date());
    await look();
    const [state, why] = stands();
    expect(state).toBe("needs_user");
    expect(why).toMatch(
      /^PR #\d+ passed its review, but isn't all proven: test-guard .*; CI's proof comment is missing from the PR.*, an hour after its CI ended$/,
    );
  });

  it("stays in review while it clashes, as GitHub runs no CI on it then", async () => {
    await inReview([], off);
    w.github.ci = "missing";
    w.github.touched = before(600, new Date());
    w.github.pr.mergeable = "CONFLICTING";
    await look();
    expect(stands()[0]).toBe("in_review");
  });
});
