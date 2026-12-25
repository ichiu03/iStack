// The time the user looked at a waiting change (engine/src/conductor/review-minutes.ts): what the window
// says of it, kept in the store, and the ledger's `review_minutes` once they have answered.
import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AT_REPO, approvalsWorld, day } from "../../test-support/approvals-world.ts";
import { attemptRow, writeLedger } from "../../test-support/ledger-fixtures.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import { type Results, ROUTES } from "../src/api.ts";
import { freshMirror, mirrorOf } from "../src/conductor/isolation.ts";
import { ReviewMinutes } from "../src/conductor/review-minutes.ts";
import { toUser } from "../src/conductor/route.ts";
import type { Runner } from "../src/conductor/run.ts";
import { foldAttempts, readLedger } from "../src/ledger/ledger.ts";

describe("once the user has answered", () => {
  let w: ReturnType<typeof approvalsWorld>;
  let ledger: string;
  beforeEach(async () => {
    w = approvalsWorld();
    ledger = join(w.dir, "ledger.jsonl");
    const row = { outcome: "open" as const, usd: 3 };
    await writeLedger(ledger, [
      attemptRow({ ...row, pr: 101, ticket: 1 }),
      attemptRow({ ...row, pr: 102, ticket: 2 }),
      { v: 1, kind: "outcome", recorded_at: day(1).toISOString(), pr: 101, outcome: "merged" },
    ]);
  });
  afterEach(() => w.close());

  /** An engine, as one that just started has it. */
  const engine = () => {
    const runner = { deps: { storeFile: w.storeFile, ledgerFile: ledger }, now: () => day(3) };
    return new ReviewMinutes({ runner: runner as unknown as Runner, repo: AT_REPO });
  };
  const rows = async () => foldAttempts(await readLedger(ledger));
  const minutes = async () => (await rows()).map((row) => [row.pr, row.review_minutes]);

  it("puts all their visits' minutes in the ledger, and changes nothing else there", async () => {
    w.file(1, 0);
    w.look(1, 0, 2);
    w.look(1, 1, 0.5);
    const now = engine();
    await now.poll();
    expect(await minutes()).toEqual([
      [101, null],
      [102, null],
    ]);
    const before = (await rows())[0];
    w.merge(1, 2);
    await now.poll();
    const recorded_at = day(3).toISOString();
    expect((await rows())[0]).toEqual({ ...before, recorded_at, review_minutes: 2.5 });
    expect((await rows())[0]).toMatchObject({ outcome: "merged", usd: 3 });
  });

  it("does so once, also after a restart, and leaves minutes the user gave themselves", async () => {
    w.file(1, 0);
    w.look(1, 0, 2);
    w.merge(1, 2);
    const now = engine();
    await now.poll();
    const once = await readFile(ledger, "utf8");
    await now.poll();
    await engine().poll();
    expect(await readFile(ledger, "utf8")).toBe(once);

    await writeLedger(ledger, [attemptRow({ pr: 101, review_minutes: 9 })]);
    await engine().poll();
    expect(await minutes()).toEqual([[101, 9]]);
  });

  it("takes a closed pull request for a no, and nothing else that comes back to them", async () => {
    w.file(1, 0);
    w.look(1, 0, 2);
    w.file(2, 0);
    w.look(2, 0, 3);
    toUser(w.store, w.key(1), "PR #101 was closed without merging", day(1));
    toUser(w.store, w.key(2), "the review of PR #102 found something", day(1));
    await engine().poll();
    expect(await minutes()).toEqual([
      [101, 2],
      [102, null],
    ]);
  });
});

const HOUR = 3_600_000;

describe("over the engine's routes", { timeout: 60_000 }, () => {
  let m: MergeWorld;
  afterEach(() => m?.close());
  const looked = (more: object) =>
    m.ask("POST", ROUTES.conductorLooked, {
      ...{ repo: "octo/demo", number: TICKET, visit: "a", pr: PR, waits: "check", ms: 60_000 },
      ...more,
    });

  /** Someone commits a fix that names the pull request straight to the default branch, at `at`. */
  const fixIt = (at: Date) => {
    const by = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const fix = ["commit-tree", "main^{tree}", "-p", "main", "-m", `Fix what #${PR} broke`];
    const env = { ...process.env, GIT_COMMITTER_DATE: at.toISOString() };
    const cwd = m.w.github.origin;
    const commit = execFileSync("git", [...by, ...fix], { cwd, env, encoding: "utf8" }).trim();
    execFileSync("git", ["update-ref", "refs/heads/main", commit], { cwd });
  };

  it("keeps the longest a visit was said to be, and shows both numbers once they merged it", async () => {
    m = await mergeWorld([answer("ship")]);
    await m.w.review();
    const repo = m.w.inStore((store) => store.tickets()[0]?.repo);
    for (const more of [{}, { ms: 90_000 }, { ms: 30_000 }, { visit: "b" }]) {
      expect((await looked({ repo, ...more })).status).toBe(200);
    }
    const results = async () =>
      (await m.ask("GET", `${ROUTES.ledgerResults}?window=30d`)).body as Results;
    expect((await results()).approvals).toBeUndefined();

    m.w.github.merge();
    await m.w.reviews.poll();
    const { isolation, env } = m.w.runner.deps;
    await rm(mirrorOf(isolation, repo ?? ""), { recursive: true }); // the review made it
    const once = { approved: 1, looked: 1, minutes: 2.5, wrong: [] };
    expect((await results()).approvals).toEqual({ ...once, no_history: true }); // there is no mirror yet
    m.pass(3 * HOUR);
    fixIt(new Date(m.now().getTime() - HOUR));
    await freshMirror(isolation, repo ?? "", env);
    const wrong = [{ number: TICKET, how: "fixed", by: null }];
    expect((await results()).approvals).toEqual({ ...once, wrong });
    await new ReviewMinutes({ runner: m.w.runner, repo: repo ?? "" }).poll();
    const row = foldAttempts(await readLedger(m.w.file("ledger.jsonl"))).find(
      ({ pr }) => pr === PR,
    );
    expect(row?.review_minutes).toBe(2.5);
  });

  it("refuses what isn't a visit to one of the ticket's pull requests", async () => {
    m = await mergeWorld([answer("ship")]);
    await m.w.review();
    const repo = m.w.inStore((store) => store.tickets()[0]?.repo);
    const bad = [{ visit: "" }, { pr: 999 }, { waits: "yes" }, { ms: -1 }, { ms: 1.5 }];
    for (const more of bad) expect((await looked({ repo, ...more })).status).toBe(400);
    expect((await looked({ repo, number: 999 })).status).toBe(404);
    expect(m.w.inStore((store) => store.looks(repo ?? ""))).toEqual([]);
  });
});
