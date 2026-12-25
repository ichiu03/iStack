// What keeps automatic reviews from spending without end or moving tickets wrongly: every review
// charged, failures capped or paused, off until the user turns it on, one reviewer process at a
// time, and no review of a commit that isn't scanned, finished in CI, or the one claimed.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { SEEDED_AT, seededReview, seedInReview } from "../../test-support/review-seed.ts";
import {
  answer,
  BRANCH,
  hanging,
  openedWorld,
  PR,
  reviewWorld,
  switchReviews,
  TICKET,
  TICKET_BODY,
  type World,
} from "../../test-support/review-world.ts";
import { processStart, Runner } from "../src/conductor/run.ts";
import { openStore } from "../src/conductor/store.ts";
import { claimReview } from "../src/conductor/verdict.ts";
import type { ReviewInput } from "../src/review/port.ts";
import { ReviewFailure } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
let w: World;

afterEach(() => w.close());

const inReview = async (...given: Parameters<typeof openedWorld>) => {
  const { w: world, seen } = await openedWorld(...given);
  w = world;
  return seen;
};

async function reviewTimes(times: number, watch = w.reviews) {
  for (let i = 0; i < times; i++) {
    await watch.poll();
    await watch.idle();
  }
}

/** Changes the world's agents.yaml, which the engine reads again for every review. */
async function editRegistry(from: string, to: string) {
  const file = w.file("agents.yaml");
  const text = await readFile(file, "utf8");
  expect(text).toContain(from);
  await writeFile(file, text.replace(from, to));
}

/** Has the engine find automatic reviews on or off, from agents.yaml, from now on. */
function switchTo(on: boolean) {
  const file = w.file("agents.yaml");
  writeFileSync(file, switchReviews(readFileSync(file, "utf8"), on));
}

/** No reviewer ran, nothing beyond the run's $2 was charged, and the ticket waits where it was. */
const expectNotRun = (seen: unknown[]) =>
  expect([seen.length, w.spent(), w.ticket().state]).toEqual([0, 2, "in_review"]);

/** A second ticket in review, with a PR of its own at the same commit. */
const SECOND = { repo: FAKE_REPO, number: 8 };
function secondInReview() {
  w.github.git("update-ref", "refs/pull/108/head", w.github.head);
  w.inStore((store) => {
    seedInReview(store, FAKE_REPO, w.dir, SECOND.number, "Another");
    store.setBody(FAKE_REPO, SECOND.number, TICKET_BODY);
    store.approveBody(FAKE_REPO, SECOND.number);
  });
}
const secondState = () => w.inStore((store) => store.ticket(FAKE_REPO, SECOND.number)?.state);
const reviewsNow = async () => (await w.shown()).reviews;

const waitShown = async () => (await w.inReview())?.review_wait ?? "";

/** An engine other than this one, as its Runner names itself. */
function engineAs(pid: number, started: string) {
  const runner = new Runner(w.runner.deps);
  runner.owner = async () => ({ pid, started });
  return w.watch(runner);
}

const expired = () => {
  throw new ReviewFailure("claude ended success: Please run /login", "fake-1", 0);
};

describe("a review that can't be acted on", FLOW, () => {
  it("never starts while the routing that a fix would need can't be read", async () => {
    const seen = await inReview([answer("ship"), answer("ship"), answer("ship")]);
    await editRegistry("codex, model: default", "codex, model: nope");
    await reviewTimes(3);
    expect([seen.length, w.spent()]).toEqual([0, 2]); // the run's $2
    expect(w.ticket().state).toBe("in_review");
    expect(await waitShown()).toContain("nope");
    await editRegistry("codex, model: nope", "codex, model: default");
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("is run twice at most for one commit when its result can't be kept, then goes to the user", async () => {
    const seen = await inReview(Array(6).fill(answer("ship")));
    const db = new DatabaseSync(w.file("conductor.db"));
    db.exec(`CREATE TRIGGER broken BEFORE UPDATE OF verdict ON reviews WHEN NEW.verdict = 'ship'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    db.close();
    await reviewTimes(5);
    expect(seen).toHaveLength(2);
    expect(w.spent()).toBe(4); // $2 run, then both reviews at what they cost
    expect(w.ticket().state).toBe("needs_user");
    expect(w.ticket().route?.reason).toContain("failed 2 times after the reviewer ran");
  });

  it("is let go when it can't even make its folder, and tried again", async () => {
    const seen = await inReview([answer("ship")]);
    const { TMPDIR } = process.env;
    process.env.TMPDIR = w.file("not/there");
    try {
      await reviewTimes(1);
    } finally {
      if (TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = TMPDIR;
    }
    expectNotRun(seen);
    expect(await waitShown()).toContain("ENOENT");
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });
});

describe("what a review costs", FLOW, () => {
  it("counts at what it is seen to cost while it runs, then as what it cost", async () => {
    const during: number[] = [];
    await inReview([
      ({ spent }: ReviewInput) => {
        during.push(w.spent());
        spent?.(0.4);
        during.push(w.spent());
        return answer("ship");
      },
    ]);
    await reviewTimes(1);
    expect([...during, w.spent()]).toEqual([2, 2.4, 3]); // the run's $2, then what it was seen at, then + $1
  });

  it("stays what it was last seen at when the reviewer never says", async () => {
    await inReview([
      ({ spent }: ReviewInput) => {
        spent?.(0.4);
        throw new Error("claude exited null: ");
      },
    ]);
    await reviewTimes(1);
    expect(w.spent()).toBe(2.4);
  });

  it("starts beside another while the day has any room, and not once the cap is reached", async () => {
    w = await reviewWorld();
    const store = openStore(w.file("seeded.db"));
    for (const number of [21, 22]) seedInReview(store, FAKE_REPO, w.dir, number, "One");
    const claim = (number: number, cap: number) => {
      const review = seededReview(FAKE_REPO, number, "a".repeat(40));
      return claimReview(store, review, { cap }, SEEDED_AT);
    };
    expect(claim(21, 2.5)).toBe("claimed"); // beside $2 of runs
    expect(claim(22, 2)).toBe("capped");
    expect(claim(22, 2.5)).toBe("claimed");
    store.close();
  });

  it("waits, saying so, once the cap is reached", async () => {
    const seen = await inReview([answer("ship")]);
    await editRegistry("daily_cap_usd: 200", "daily_cap_usd: 2"); // what the run cost
    await reviewTimes(1);
    expect(seen).toHaveLength(0);
    expect(await waitShown()).toContain("the daily limit of $2 is reached");
  });
});

describe("a reviewer that can't review at all", FLOW, () => {
  it("pauses automatic reviews, saying why, and leaves the ticket in review until the user resumes", async () => {
    const seen = await inReview([expired, expired, answer("ship")]);
    await reviewTimes(3);
    expect(seen).toHaveLength(1);
    expect(w.ticket().state).toBe("in_review");
    expect(w.github.comments).toEqual([]);
    expect((await w.shown()).reviews).toMatchObject({
      state: "paused",
      why: expect.stringContaining("Please run /login"),
    });
    expect((await w.resume()).status).toBe(200);
    await reviewTimes(3); // still broken: one more try, then paused again
    expect(seen).toHaveLength(2);
    await w.resume();
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
    expect((await w.shown()).reviews.state).toBe("on");
  });

  it("gets one try from each engine start, and resumes when that one works", async () => {
    const seen = await inReview([expired, expired, answer("fix", ["major"])]);
    await reviewTimes(2);
    await reviewTimes(3, w.watch());
    expect(seen).toHaveLength(2);
    expect((await w.shown()).reviews.state).toBe("paused");
    await reviewTimes(1, w.watch());
    expect(seen).toHaveLength(3);
    expect((await w.shown()).reviews.state).toBe("on");
    expect(w.ticket().state).toBe("approved");
  });

  it("is never charged when the setting names one there isn't", async () => {
    await inReview([], { registry: (text) => text.replace("adapter: claude", "adapter: nobody") });
    await reviewTimes(2);
    expect([w.ticket().state, w.spent()]).toEqual(["in_review", 2]);
    expect((await w.shown()).reviews.why).toContain("no reviewer is named nobody");
  });

  it("still lets failed CI go back for a fix, which needs no reviewer", async () => {
    await inReview([expired]);
    await reviewTimes(1);
    w.github.ci = "red";
    await reviewTimes(1);
    expect(w.ticket().state).toBe("approved");
  });
});

/** A review whose agent went quiet, and was stopped for it (runGroup in review/claude.ts). */
const tooQuiet: [string, unknown, string] = [
  "goes quiet",
  () => {
    throw new ReviewFailure("claude said nothing for 20 minutes", null, null, true);
  },
  "said nothing for 20 minutes",
];
const offSchema: [string, unknown, string] = ["answers off the schema", {}, "schema"];

describe.each([tooQuiet, offSchema])("a reviewer that %s", FLOW, (_name, ending, why) => {
  it("pauses reviews when a second ticket in a row ends so, leaving that one in review", async () => {
    const seen = await inReview([ending, ending, answer("ship")]);
    await reviewTimes(1);
    expect([w.ticket().state, (await reviewsNow()).state]).toEqual(["needs_user", "on"]);
    secondInReview();
    await reviewTimes(3);
    expect([seen.length, secondState()]).toEqual([2, "in_review"]);
    expect(await reviewsNow()).toMatchObject({
      state: "paused",
      why: expect.stringContaining(why),
    });
    await w.resume();
    await reviewTimes(1);
    expect(seen).toHaveLength(3);
    expect(secondState()).toBe("in_review"); // shipped
  });

  it("keeps the pause it was the one try of, and its ticket in review", async () => {
    const seen = await inReview([ending, answer("ship")]);
    w.inStore((store) => store.pauseReviews(FAKE_REPO, "signed out", "2026-12-01"));
    await reviewTimes(3, w.watch());
    expect([seen.length, w.ticket().state]).toEqual([1, "in_review"]);
    expect(await reviewsNow()).toMatchObject({
      state: "paused",
      why: expect.stringContaining(why),
    });
    await reviewTimes(1, w.watch());
    expect((await reviewsNow()).state).toBe("on");
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });
});

describe("reviews that don't finish", FLOW, () => {
  it("don't pause the rest for one ticket twice, nor with a verdict between", async () => {
    await inReview([{}, {}, answer("ship"), {}]);
    await reviewTimes(1);
    await w.reviewAgain();
    await reviewTimes(1);
    expect([w.ticket().state, (await reviewsNow()).state]).toEqual(["needs_user", "on"]);
    await w.reviewAgain();
    await reviewTimes(1);
    secondInReview();
    await reviewTimes(1);
    expect([secondState(), (await reviewsNow()).state]).toEqual(["needs_user", "on"]);
  });

  it("go to the user once 3 of one commit were stopped by engine restarts", async () => {
    const hangs = [hanging(), hanging(), hanging(), hanging()];
    const seen = await inReview([...hangs.map(({ hang }) => hang), answer("ship")]);
    const restart = async (review: number) => {
      const watch = w.watch();
      await watch.poll();
      await hangs[review]?.reviewing;
      await watch.stop();
      expect([seen.length, w.ticket().state]).toEqual([review + 1, "in_review"]);
    };
    for (const review of [0, 1, 2]) await restart(review);
    await reviewTimes(1);
    expect([seen.length, w.ticket().state]).toEqual([3, "needs_user"]);
    expect(w.ticket().route?.reason).toContain("3 reviews of this commit were stopped");
    await w.reviewAgain(); // the count starts afresh
    await restart(3);
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("wait 5 minutes after their input couldn't be read, then try again", async () => {
    let now = Date.now();
    const seen = await inReview([answer("ship")], { now: () => new Date(now) });
    let gathers = 0;
    w.github.fail = (args) => {
      if (args[1] !== "view" || !w.inStore((store) => store.openReviews().length)) return;
      gathers++;
      throw new Error("HTTP 502: Bad Gateway");
    };
    await reviewTimes(2);
    now += 4.9 * 60_000;
    await reviewTimes(1);
    expect([gathers, seen.length]).toEqual([1, 0]);
    expect(await waitShown()).toContain("502");
    w.github.fail = () => {};
    now += 0.2 * 60_000;
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });
});

describe("a pause or a switch-off", FLOW, () => {
  it.each<[string, () => void]>([
    ["pause", () => w.inStore((store) => store.pauseReviews(FAKE_REPO, "why", "2026-12-01"))],
    ["switch-off", () => switchTo(false)],
  ])("holds a review that was about to start: a %s", async (_name, hold) => {
    const seen = await inReview([answer("ship")]);
    w.github.fail = (args) => {
      if (args[1] === "diff") hold(); // the look for secrets, the last thing before the claim
    };
    await reviewTimes(1);
    expectNotRun(seen);
  });

  it("stops the review that is running when reviews are switched off, and counts what was seen of it", async () => {
    const { hang, reviewing } = hanging();
    const counted = (input: ReviewInput) => {
      input.spent?.(0.4);
      return hang(input);
    };
    const seen = await inReview([counted, answer("ship")]);
    await w.reviews.poll();
    await reviewing;
    switchTo(false);
    await reviewTimes(2);
    expect([seen.length, w.spent(), w.ticket().state]).toEqual([1, 2.4, "in_review"]);
    expect(w.github.comments).toEqual([]);
    const review = { ...w.key, head: w.github.head };
    expect(w.inStore((store) => store.review(review))).toMatchObject({ failures: 0, stops: 0 });
    switchTo(true);
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("leaves a later pause no second try once a review has run", async () => {
    const seen = await inReview([expired, answer("ship")]);
    w.inStore((store) => store.pauseReviews(FAKE_REPO, "signed out", "2026-12-01"));
    w.github.ci = "pending";
    const watch = w.watch();
    await reviewTimes(1, watch);
    await w.resume();
    w.github.ci = "green";
    await reviewTimes(3, watch);
    expect([seen.length, (await reviewsNow()).state]).toEqual([1, "paused"]);
  });
});

describe("automatic reviews switched off", FLOW, () => {
  it("post no comment that failed before, until they are on again", async () => {
    await inReview([answer("ship")]);
    w.github.fail = (args) => {
      if (args.includes("POST")) throw new Error("HTTP 502: Bad Gateway");
    };
    await reviewTimes(1);
    w.github.fail = () => {};
    switchTo(false);
    await reviewTimes(2);
    expect(w.github.comments).toEqual([]);
    switchTo(true);
    await reviewTimes(1);
    expect(w.github.comments).toHaveLength(1);
  });

  it("mark no comment stale until they are on again, though the app says so at once", async () => {
    await inReview([answer("ship")]);
    await reviewTimes(1);
    const posted = w.github.comments[0]?.body;
    switchTo(false);
    await w.push({ "more.md": "more\n" });
    w.github.ci = "pending";
    await reviewTimes(2);
    expect(w.github.comments[0]?.body).toBe(posted);
    expect((await w.inReview())?.review).toBeNull();
    switchTo(true);
    await reviewTimes(1);
    expect(w.github.comments[0]?.body).toContain("the PR's head is now");
  });

  it("starts nothing, whatever CI says, until they are on; a merge is still noticed", async () => {
    const seen = await inReview([answer("ship")], {
      registry: (text) => switchReviews(text, false),
    });
    await reviewTimes(1);
    w.github.ci = "red";
    await reviewTimes(1);
    expectNotRun(seen);
    expect(w.github.writes().filter((call) => call.includes("comments"))).toEqual([]);
    expect((await w.shown()).reviews.state).toBe("off");
    w.github.merge();
    await reviewTimes(1);
    expect(w.ticket().state).toBe("merged");
  });
});

describe("Review again", FLOW, () => {
  it("sends a stopped ticket back to review, at the same commit or after the user's own fix", async () => {
    const seen = await inReview([answer("block"), answer("block"), answer("ship")]);
    await reviewTimes(2);
    expect([w.ticket().state, seen.length]).toEqual(["needs_user", 1]);
    expect((await w.reviewAgain()).status).toBe(200);
    expect(w.ticket().state).toBe("in_review");
    await reviewTimes(2);
    expect([w.ticket().state, seen.length]).toEqual(["needs_user", 2]);
    const head = await w.push({ "mine.md": "the user's own fix\n" });
    await reviewTimes(1); // nothing but the user's action brings it back
    expect(w.ticket().state).toBe("needs_user");
    await w.reviewAgain();
    await reviewTimes(1);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", head });
  });

  it("starts the fix rounds afresh", async () => {
    await inReview(Array(4).fill(answer("fix", ["blocker"])));
    for (let round = 0; round < 2; round++) {
      await reviewTimes(1);
      await w.run();
    }
    await reviewTimes(1);
    expect(w.ticket().state).toBe("needs_user");
    await w.reviewAgain();
    await reviewTimes(1);
    expect(w.ticket().state).toBe("awaiting_approval");
    expect(w.ticket().route?.reason).toContain("fix round 1 of 2");
  });

  it("is refused while automatic reviews are off, saying so", async () => {
    await inReview([answer("block")]);
    await reviewTimes(1);
    switchTo(false);
    expect(await w.reviewAgain()).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("automatic reviews are off") },
    });
    expect(w.ticket().state).toBe("needs_user");
  });

  it("is refused for a ticket elsewhere, and once the PR isn't open", async () => {
    await inReview([answer("block")]);
    expect((await w.reviewAgain()).status).toBe(409);
    await reviewTimes(1);
    w.github.pr.state = "CLOSED";
    const refused = await w.reviewAgain();
    expect(refused).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("closed") },
    });
    expect(w.ticket().state).toBe("needs_user");
  });
});

describe("a PR the user settles on GitHub", FLOW, () => {
  it("merged while its ticket needs the user: the ticket is merged", async () => {
    await inReview([answer("block")]);
    await reviewTimes(1);
    w.github.merge();
    await reviewTimes(1);
    expect(w.ticket().state).toBe("merged");
  });

  it("closed while in review: the ticket goes to the user, saying so, and can be requeued", async () => {
    await inReview([answer("ship")]);
    await reviewTimes(1);
    w.github.pr.state = "CLOSED";
    await reviewTimes(2);
    expect(w.ticket().state).toBe("needs_user");
    expect(w.ticket().route?.reason).toContain(`PR #${PR} was closed without merging`);
  });
});

describe("CI run again on the same commit", FLOW, () => {
  it("to green takes the fix it asked for back, uncounted, and the commit is reviewed", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.ci = "red";
    await reviewTimes(1);
    expect(w.ticket().state).toBe("approved");
    w.github.ci = "pending";
    await reviewTimes(1);
    expect(w.ticket().state).toBe("approved");
    w.github.ci = "green";
    await reviewTimes(2);
    expect(seen).toHaveLength(1);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
    expect(w.inStore((store) => store.fixRounds(FAKE_REPO, TICKET))).toBe(0);
  });

  it("to green stops a fix that is due from running", async () => {
    await inReview([answer("ship")]);
    w.github.ci = "red";
    await reviewTimes(1);
    w.github.ci = "green";
    expect(await w.dispatch()).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("CI passes on PR #107 now") },
    });
    expect(w.runs).toHaveLength(1);
    await reviewTimes(1);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("cancelled is not a failure: the ticket waits", async () => {
    const seen = await inReview([]);
    w.github.ci = "cancelled";
    await reviewTimes(2);
    expect([seen.length, w.ticket().state]).toEqual([0, "in_review"]);
    expect(w.github.comments).toEqual([]);
  });
});

describe("a PR that conflicts", FLOW, () => {
  it("says so, since CI never runs on one", async () => {
    await inReview([answer("ship")]);
    w.github.ci = "pending";
    w.github.pr.mergeable = "CONFLICTING";
    await reviewTimes(1);
    expect(await waitShown()).toContain("conflicts");
    w.github.pr.mergeable = "MERGEABLE";
    await reviewTimes(1);
    expect((await w.inReview())?.review_wait).toBeNull();
  });
});

describe("the reviewer's process", FLOW, () => {
  const gone = 2 ** 30;
  /** A review run by a real process of its own, which is all that ends it. */
  const inProcess =
    (began: (pid: number) => void) => (_: ReviewInput, started?: (pid: number) => void) => {
      const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
      started?.(child.pid as number);
      began(child.pid as number);
      return once(child, "exit").then(() => {
        throw new Error("claude exited null: ");
      });
    };

  it("is stopped by the next engine when its own was killed, before the commit is reviewed again", async () => {
    let began: (pid: number) => void = () => {};
    const started = new Promise<number>((resolve) => {
      began = resolve;
    });
    const running = (pid: number) => processStart(pid).then((start) => start !== null);
    let atSecond: boolean | undefined;
    const seen = await inReview([
      inProcess((pid) => began(pid)),
      async () => {
        atSecond = await running(await started);
        return answer("ship");
      },
    ]);
    const dead = engineAs(gone, "long ago");
    await dead.poll();
    const pid = await started;
    try {
      const saved = () => w.inStore((store) => store.openReviews()[0]?.pid ?? null);
      await expect.poll(saved, { timeout: 20_000 }).toBe(pid);
      await reviewTimes(1);
      expect([seen.length, atSecond]).toEqual([2, false]);
      expect((await w.inReview())?.review?.verdict).toBe("ship");
    } finally {
      if (await running(pid)) process.kill(-pid, "SIGKILL");
      await dead.idle();
    }
  });

  it("is never confused with one that reused its pid", async () => {
    await inReview([answer("ship")]);
    const other = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
    try {
      const { head } = w.github;
      w.inStore((store) => {
        const row = {
          ...w.key,
          head,
          attempt: 1,
          pr: PR,
          adapter: "claude",
          started_at: "2026-12-01",
        };
        const review = { ...row, owner_pid: gone, owner_started: "long ago" };
        store.startReview(review, 5);
        store.setReviewPid(review, other.pid as number, "Thu Jan  1 00:00:00 1970");
      });
      await reviewTimes(1);
      expect(other.exitCode ?? other.signalCode).toBeNull();
      expect((await w.inReview())?.review?.verdict).toBe("ship");
    } finally {
      other.kill("SIGKILL");
    }
  });

  it("is left alone by a second engine while its own engine runs", async () => {
    const { hang, reviewing } = hanging();
    const seen = await inReview([hang, answer("ship")]);
    const other = engineAs(process.ppid, (await processStart(process.ppid)) ?? "");
    await w.reviews.poll();
    await reviewing;
    await reviewTimes(2, other);
    expect(seen).toHaveLength(1);
    expect(w.inStore((store) => store.openReviews())).toHaveLength(1);
  });
});

describe("the commit a review judges", FLOW, () => {
  const diffFails = (args: string[]) => {
    if (args[1] === "diff") throw new Error("HTTP 502: Bad Gateway");
  };

  it("survives one failed look for secrets after a push", async () => {
    await inReview([answer("fix", ["blocker"]), answer("ship")]);
    await reviewTimes(1);
    let failed = false;
    w.github.fail = (args) => {
      if (failed) return;
      failed = args[1] === "diff";
      diffFails(args);
    };
    await w.run();
    expect(failed).toBe(true);
    expect(w.ticket()).toMatchObject({ state: "in_review", attempts: [{}, { outcome: "pr" }] });
  });

  it("is never reviewed before its PR has been looked over for secrets", async () => {
    const seen = await inReview([answer("fix", ["blocker"]), answer("ship")]);
    await reviewTimes(1);
    w.github.fail = diffFails;
    await w.run();
    expect(w.ticket().attempts.at(-1)).toMatchObject({ outcome: "outside" });
    await reviewTimes(3);
    expect(seen).toHaveLength(1);
    w.github.fail = () => {};
    await reviewTimes(2);
    expect(seen).toHaveLength(2);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  it("goes to the user, unreviewed, when its PR holds what looks like a secret", async () => {
    const seen = await inReview([answer("ship")]);
    w.github.pr.body += `\n${"ghp_"}${"a".repeat(36)}\n`;
    await reviewTimes(2);
    expect([seen.length, w.ticket().state]).toEqual([0, "needs_user"]);
    expect(w.ticket().route?.reason).toContain(
      `PR #${PR} holds what looks like a secret: a GitHub`,
    );
  });

  /** Runs `then` as the review gathers its input: from its own CI read, after the claim. */
  const whileGathering = (then: () => void) => {
    let reads = 0;
    w.github.fail = (args) => {
      if (args[0] === "run" && args[1] === "list" && ++reads === 2) then();
    };
  };

  it("is dropped when CI starts again while its input is gathered", async () => {
    const seen = await inReview([answer("ship")]);
    whileGathering(() => {
      w.github.ci = "pending";
    });
    await reviewTimes(1);
    expectNotRun(seen);
  });

  it.each(["red", "green"] as const)(
    "is dropped, at no charge, when CI was %s at its claim and isn't by its gathering",
    async (claimed) => {
      const seen = await inReview([answer("ship")]);
      w.github.ci = claimed;
      const [other, then] =
        claimed === "red" ? (["green", "in_review"] as const) : (["red", "approved"] as const);
      whileGathering(() => {
        w.github.ci = other;
      });
      await reviewTimes(1);
      expectNotRun(seen);
      expect((await reviewsNow()).state).toBe("on");
      await reviewTimes(1);
      expect([seen.length, w.ticket().state]).toEqual([claimed === "red" ? 1 : 0, then]);
    },
  );

  it("is dropped when the PR moves between its claim and its gathering", async () => {
    const seen = await inReview([answer("ship"), answer("ship")]);
    const { github } = w;
    const claimed = github.head;
    let views = 0;
    github.fail = (args) => {
      // The look and the secret scan see the claimed commit; the gathering sees the next one.
      const gathering =
        args[1] === "view" && w.inStore((store) => store.openReviews().length) === 1;
      if (!gathering || ++views !== 1) return;
      const tree = github.git("rev-parse", `${claimed}^{tree}`);
      const as = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      const next = github.git(...as, "commit-tree", tree, "-p", claimed, "-m", "next");
      github.git("update-ref", `refs/heads/${BRANCH}`, next);
    };
    await reviewTimes(1);
    expect(views).toBeGreaterThan(0);
    expect([seen.length, w.ticket().state]).toEqual([0, "in_review"]);
    await reviewTimes(1);
    expect(seen.map((input) => input.pr.head)).toEqual([github.head]);
  });
});
