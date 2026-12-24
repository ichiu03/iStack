// A fix run as the Claude Code adapter makes it: on the PR's own branch, from the commit reviewed,
// with the review quoted as data, and pushed only if the PR is still where it was. Real git and the
// real adapter; GitHub, `claude` and the reviewer are fakes (test-support/review-world.ts).
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  answer,
  BRANCH,
  fixClaude,
  PR,
  PR_BODY,
  reviewWorld,
  scripted,
  TICKET,
  type World,
} from "../../test-support/review-world.ts";
import type { TicketState } from "../src/api.ts";

const FLOW = { timeout: 60_000 };
let w: World;

afterEach(() => w.close());

/**
 * A ticket about to go on by itself with a fix of its PR, which the real adapter would make; or one that
 * waits for the user, when its PR changes `files` only they may approve.
 */
async function toFix(
  answers: unknown[],
  files: Record<string, string> = {},
  state: TicketState = "approved",
) {
  const claude = scripted("claude", [answer("fix", ["blocker"]), ...answers]);
  w = await reviewWorld({ reviewers: [claude.reviewer], realFixes: true });
  Object.assign(w.files, files);
  await w.sync();
  await w.run();
  await w.review();
  expect(w.ticket().state).toBe(state);
  return claude.seen;
}

const brief = async () =>
  readFile((w.ticket().attempts.at(-1)?.log ?? "").replace(/\.log$/, ".brief.md"), "utf8");
const pushes = () => w.github.writes().filter((call) => call === "pr edit" || call === "pr create");

describe("a fix run", FLOW, () => {
  it("adds its commit to the reviewed PR's branch and updates the body, then is reviewed again", async () => {
    const seen = await toFix([answer("ship")]);
    const reviewed = w.github.head;
    const body = `${PR_BODY}\nFixed what the review found.\n`;
    await fixClaude(w, body);
    expect(await w.run()).toEqual([200, 200]);
    const head = w.github.head;
    expect(w.github.git("rev-parse", `${head}^`)).toBe(reviewed); // a fast-forward
    expect(w.github.git("show", "--name-only", "--format=", head)).toBe("fix.md");
    expect(w.github.pr.body.trim()).toBe(body.trim());
    expect(pushes()).toEqual(["pr edit"]);
    expect(w.github.git("for-each-ref", "--format=%(refname:short)", "refs/heads/istack")).toBe(
      BRANCH,
    );
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([reviewed, head]);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true });
  });

  it("is briefed with the findings as quoted reviewer output, not instructions", async () => {
    await toFix([]);
    await fixClaude(w, PR_BODY);
    await w.run();
    const text = await brief();
    expect(text).toContain(`This ticket already has a pull request, #${PR}`);
    expect(text).toMatch(/reviewer output/i);
    expect(text).toMatch(/^> .*Problem 1/m);
    expect(text).not.toMatch(/^(?!>).*What is wrong, 1\./m); // never outside the quote
  });

  it("has no packages installed outside the sandbox when its PR changed what pnpm reads", async () => {
    // The guard holds that file, so the fix needs a yes first, which `run` gives.
    await toFix([], { ".npmrc": "script-shell=/tmp/evil\n" }, "awaiting_approval");
    await fixClaude(w, PR_BODY);
    await w.run();
    expect(await brief()).toContain("the engine installed no packages: its PR changes .npmrc.");
    expect(w.ticket()).toMatchObject({ state: "in_review" });
  });
});

describe("a fix run whose PR moves on without it", FLOW, () => {
  /** Starts the fix run and stops it inside `claude`; the returned function lets it finish. */
  async function held() {
    const go = await fixClaude(w, PR_BODY, true);
    await w.approve();
    expect((await w.dispatch()).status).toBe(200);
    await expect.poll(() => existsSync(w.file("started")), { timeout: 30_000 }).toBe(true);
    return async () => {
      await writeFile(go, "");
      await w.runner.idle();
    };
  }

  const expectSuperseded = (why: RegExp) => {
    expect(pushes()).toEqual([]);
    const last = w.ticket().attempts.at(-1);
    expect(last).toMatchObject({ outcome: "superseded", pr: PR });
    expect(last?.reason).toMatch(why);
    expect(w.inStore((store) => store.failedAttempts(FAKE_REPO, TICKET))).toBe(0);
  };

  it("pushes nothing once the user merged it, recreates no branch, and the ticket is merged", async () => {
    await toFix([]);
    const finish = await held();
    w.github.merge();
    const main = w.github.git("rev-parse", "refs/heads/main");
    await finish();
    expectSuperseded(/PR #107 was merged while it ran, so nothing was pushed/);
    expect(w.github.git("for-each-ref", `refs/heads/${BRANCH}`)).toBe("");
    expect(w.github.git("rev-parse", "refs/heads/main")).toBe(main);
    await w.review();
    expect(w.ticket().state).toBe("merged");
  });

  it("never overwrites commits pushed meanwhile; the new head is reviewed instead", async () => {
    const seen = await toFix([answer("ship")]);
    const finish = await held();
    const theirs = await w.push({ "mine.md": "the user's own fix\n" });
    await finish();
    expectSuperseded(/PR #107 got other commits \(now [0-9a-f]{40}\) while it ran/);
    expect(w.github.head).toBe(theirs);
    expect(w.ticket().state).toBe("in_review");
    await w.review();
    expect(seen.at(-1)?.pr.head).toBe(theirs);
    expect((await w.inReview())?.review?.verdict).toBe("ship");
  });

  /** Runs `then` once, right after the run's last look at the PR and before its push. */
  const betweenCheckAndPush = (then: () => Promise<void>) => {
    w.github.afterView = async () => {
      w.github.afterView = async () => {};
      await then();
    };
  };

  it("never overwrites commits that land between its check and its push", async () => {
    await toFix([]);
    const finish = await held();
    let raced = "";
    betweenCheckAndPush(async () => {
      raced = await w.push({ "race.md": "in between\n" });
    });
    await finish();
    expect(raced).toMatch(/^[0-9a-f]{40}$/);
    expect(w.github.head).toBe(raced);
    expectSuperseded(/got other commits/);
  });

  it("never recreates the branch of a PR merged between its check and its push", async () => {
    await toFix([]);
    const finish = await held();
    betweenCheckAndPush(async () => w.github.merge());
    await finish();
    expect(w.github.git("for-each-ref", `refs/heads/${BRANCH}`)).toBe("");
    expectSuperseded(/was merged/);
  });
});
