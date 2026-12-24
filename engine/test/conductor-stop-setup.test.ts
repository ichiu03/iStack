// The user's Stop on a run of the real Claude Code adapter that fixes an open pull request: while its
// clone is being set up, before there is a claude to stop, and while claude works. Real git;
// GitHub, `claude`, `npm` and the reviewer are fakes (test-support/review-world.ts).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  answer,
  BRANCH,
  fixClaude,
  PR,
  PR_BODY,
  reviewWorld,
  scripted,
  type World,
} from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import { prFiles } from "../src/conductor/claude-worker.ts";

const FIXED = `${PR_BODY}\nFixed what the review found.\n`;
let w: World;
let seen: ReturnType<typeof scripted>["seen"];
/** The file that lets claude finish, once written. */
let go: string;
/** The PR's head, which the review asked to have fixed. */
let reviewed: string;

/** An `npm` on the world's PATH that does `what`: a run's own pnpm starts the repo's through npm. */
const npm = (what: string) =>
  writeFile(join(w.bin, "npm"), `#!/bin/sh\n${what}\n`, { mode: 0o755 });

/** Puts a lockfile on main: the engine installs no packages for a fix whose PR adds one. */
async function lockMain() {
  const head = await w.push({ "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
  w.github.git("update-ref", "refs/heads/main", head);
  w.github.git("update-ref", "-d", `refs/heads/${BRANCH}`);
}

beforeEach(async () => {
  const claude = scripted("claude", [answer("fix", ["blocker"]), answer("ship")]);
  seen = claude.seen;
  w = await reviewWorld({ realFixes: true, reviewers: [claude.reviewer] });
  await npm("exit 0");
  await lockMain();
  await w.sync();
  expect(await w.run()).toEqual([200, 200]);
  await w.review();
  expect(w.ticket().state).toBe("awaiting_approval");
  reviewed = w.github.head;
  go = await fixClaude(w, FIXED, true);
}, 60_000);
afterEach(async () => {
  await writeFile(go, "");
  await w.close();
});

const appears = (name: string) =>
  expect.poll(() => existsSync(w.file(name)), { timeout: 30_000 }).toBe(true);

/** Approves the fix and starts its run: answered once claude works, or won't. */
async function startFix() {
  await w.approve();
  expect((await w.dispatch()).status).toBe(200);
}

/** Does claude's work for it, so that only the stop keeps it from being pushed. */
async function finishWork() {
  const { worktree = "", log = "" } = w.ticket().attempts.at(-1) ?? {};
  const as = ["-c", "user.name=f", "-c", "user.email=f@example.com"];
  execFileSync("git", ["-C", worktree, ...as, "commit", "-q", "--allow-empty", "-m", "Fix it"]);
  await writeFile(prFiles(log).body, FIXED);
}

/** Nothing of the run reached GitHub, and it is the user's stop: no failure, the fix still to make. */
function expectStopped() {
  const { attempts, state } = w.ticket();
  expect(attempts.at(-1)).toMatchObject({
    ...{ outcome: "stopped", reason: "you stopped it", pr: null, fix_pr: PR },
  });
  expect(state).toBe("awaiting_approval");
  expect(w.github.head).toBe(reviewed);
  expect(w.github.writes()).not.toContain("pr edit");
  const kept = w.inStore((store) => ({
    failures: store.failedAttempts(FAKE_REPO, w.key.number),
    fix: store.pendingFix(FAKE_REPO, w.key.number),
  }));
  expect(kept).toMatchObject({ failures: 0, fix: { pr: PR, head: reviewed } });
}

describe("the user's Stop on a run that fixes a pull request", { timeout: 60_000 }, () => {
  it("while claude works pushes nothing and keeps the fix, for the same PR on the next yes", async () => {
    await startFix();
    await appears("started");
    await finishWork();
    expect((await w.post(ROUTES.conductorStop, w.key)).status).toBe(200);
    expectStopped();

    await w.review(); // the PR's head has its verdict, so there is nothing to review
    expect(seen).toHaveLength(1);
    expectStopped();

    await writeFile(go, "");
    expect(await w.run()).toEqual([200, 200]);
    expect(w.ticket()).toMatchObject({ state: "in_review" });
    expect(w.ticket().attempts.at(-1)).toMatchObject({ outcome: "pr", pr: PR, fix_pr: PR });
    expect(w.github.git("rev-parse", `${w.github.head}^`)).toBe(reviewed);
    expect(w.github.pr.body.trim()).toBe(FIXED.trim());
    expect(w.github.writes()).not.toContain("pr create");
  });

  it("while its clone is being made means claude never starts", async () => {
    let stopping: Promise<boolean> | undefined;
    // The adapter asks for the PR's body between its clone and its packages.
    w.github.fail = (args) => {
      if (args.includes("body") && !stopping) stopping = w.runner.stopRun(w.key);
    };
    await startFix();
    expect(await stopping).toBe(true);
    expect(existsSync(w.file("started"))).toBe(false);
    expectStopped();
  });

  it("while its packages install ends the install, and claude never starts", async () => {
    // On a Mac an install can write only in the run's own folders (try/lock.ts), so it says so there.
    await npm('echo > "$HOME/installing"\nsleep 60');
    const starting = startFix();
    await vi.waitFor(async () => {
      const runs = await readdir(w.file("runs"), { recursive: true });
      expect(runs.some((name) => name.endsWith(".tmp/installing"))).toBe(true);
    }, 20_000);
    expect((await w.post(ROUTES.conductorStop, w.key)).status).toBe(200);
    await starting;
    expect(existsSync(w.file("started"))).toBe(false);
    expectStopped();
  });
});
