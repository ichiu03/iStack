// The one ledger of two repos whose pull requests and tickets have the same numbers
// (engine/src/ledger/ledger.ts): each row says whose it is, and none is read as the other's.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { AT_REPO, approvalsWorld, day } from "../../test-support/approvals-world.ts";
import { attemptRow, tempDir, writeLedger } from "../../test-support/ledger-fixtures.ts";
import { approvals } from "../src/conductor/approvals.ts";
import { ReviewMinutes } from "../src/conductor/review-minutes.ts";
import type { Runner } from "../src/conductor/run.ts";
import {
  appendRow,
  foldAttempts,
  type LedgerLine,
  type OutcomeRow,
  readLedger,
} from "../src/ledger/ledger.ts";
import { markOutcome, type RecordDeps, recordAttempt } from "../src/ledger/record.ts";
import { results } from "../src/ledger/report.ts";

const SECOND = "octo/second";
const NOW = new Date("2026-12-20T00:00:00.000Z");
const reverted = (more: Partial<OutcomeRow> = {}): OutcomeRow => ({
  ...{ v: 1, kind: "outcome", recorded_at: NOW.toISOString(), pr: 101, outcome: "reverted" },
  ...more,
});
/** Ticket 1 with pull request 101 in both, iStack's own row as those from before there was a second. */
const BOTH = [
  attemptRow({ pr: 101, ticket: 1, usd: 3 }),
  attemptRow({ pr: 101, ticket: 1, usd: 5, repo: SECOND }),
];

const ledgerOf = async (...lines: LedgerLine[]) => {
  const ledger = join(await tempDir(), "ledger.jsonl");
  await writeLedger(ledger, lines);
  return ledger;
};
const told = (lines: LedgerLine[]) =>
  foldAttempts(lines).map(({ repo, usd, outcome }) => [repo, usd, outcome]);

describe("reading", () => {
  it("keeps both, and an outcome is its own repo's alone", () => {
    expect(told([...BOTH, reverted({ repo: SECOND })])).toEqual([
      [undefined, 3, "merged"],
      [SECOND, 5, "reverted"],
    ]);
    expect(told([...BOTH, reverted()])).toEqual([
      [undefined, 3, "reverted"],
      [SECOND, 5, "merged"],
    ]);
  });

  it("counts them as two tickets shipped", () => {
    expect(results(BOTH, "all", NOW).current).toMatchObject({ shipped: 2, usd_per_shipped: 4 });
  });

  it("takes a row that says its repo, and refuses one that says it oddly", async () => {
    const ledger = await ledgerOf();
    for (const row of [...BOTH, reverted({ repo: SECOND })]) await appendRow(ledger, row);
    expect(await readLedger(ledger)).toEqual([...BOTH, reverted({ repo: SECOND })]);
    for (const repo of ["second", "", "Octo/Second", "octo/second/more"]) {
      await expect(appendRow(ledger, attemptRow({ repo }))).rejects.toThrow('field "repo"');
    }
    expect(await readLedger(ledger)).toHaveLength(3);
  });
});

describe("writing", () => {
  const deps = (ledger: string, repo: string): RecordDeps => ({
    gh: async (args) =>
      args[0] === "pr"
        ? JSON.stringify({
            ...{ headRefName: "a", state: "MERGED", closingIssuesReferences: [{ number: 1 }] },
          })
        : '{"labels":[]}',
    ...{ repo, own: "octo/demo", ledger, now: () => NOW, prices: { models: {} } as never },
    reader: {
      agent: "claude-code",
      read: async () => ({
        ...{
          models: [],
          effort: [],
          sessions: [],
          byModel: new Map(),
          tokens: attemptRow().tokens,
        },
        ...{ startedAt: NOW.toISOString(), endedAt: NOW.toISOString() },
      }),
    } as unknown as RecordDeps["reader"],
  });

  it("by hand marks the pull request of the repo it is asked for, and no other's", async () => {
    const ledger = await ledgerOf(...BOTH);
    await markOutcome(101, "reverted", deps(ledger, "Octo/Second"));
    expect(told(await readLedger(ledger))).toEqual([
      [undefined, 3, "merged"],
      [SECOND, 5, "reverted"],
    ]);
    const mine = await ledgerOf(attemptRow({ pr: 101 }));
    await expect(markOutcome(101, "closed", deps(mine, SECOND))).rejects.toThrow("no attempt");
  });

  it("of the time looked at a pull request goes on its own repo's row", async () => {
    const w = approvalsWorld();
    onTestFinished(() => w.close());
    const ledger = await ledgerOf(
      attemptRow({ pr: 101, ticket: 1 }),
      attemptRow({ pr: 101, ticket: 1, repo: AT_REPO }),
    );
    w.file(1, 0);
    w.look(1, 0, 2);
    w.merge(1, 2);
    const runner = { deps: { storeFile: w.storeFile, ledgerFile: ledger }, now: () => day(3) };
    const own = "octo/first";
    await new ReviewMinutes({ runner: runner as unknown as Runner, repo: AT_REPO, own }).poll();
    const rows = foldAttempts(await readLedger(ledger));
    expect(rows.map((row) => [row.repo, row.review_minutes])).toEqual([
      [undefined, null],
      [AT_REPO, 2],
    ]);
  });

  it("of a run's own row names its repo only when it isn't iStack's", async () => {
    const ledger = await ledgerOf();
    await recordAttempt({ pr: 101 }, deps(ledger, "octo/demo"));
    await recordAttempt({ pr: 101 }, deps(ledger, SECOND));
    const lines = (await readFile(ledger, "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).repo)).toEqual([undefined, SECOND]);
  });

  it("by hand takes no run's cost by its branch, which another repo's may share", async () => {
    const ledger = await ledgerOf();
    const said = JSON.stringify({
      ...{ headRefName: "istack/7/claude-code/1", state: "MERGED", closingIssuesReferences: [] },
    });
    const run = { ...deps(ledger, SECOND), gh: async () => said };
    const several = { ...run, several: true };
    await expect(recordAttempt({ pr: 101 }, several)).rejects.toThrow("--transcript");
    expect(await readLedger(ledger)).toEqual([]);
    await recordAttempt({ pr: 101, transcript: "one.jsonl" }, several);
    await recordAttempt({ pr: 102 }, run);
    expect(await readLedger(ledger)).toHaveLength(2);
  });

  it("a revert of the other repo's isn't taken for one of a change the user approved", async () => {
    const w = approvalsWorld();
    onTestFinished(() => w.close());
    w.approve(1, 0);
    const lines = [...BOTH, reverted({ repo: SECOND })];
    const source = { store: w.store, repo: AT_REPO, lines, history: w.history };
    expect((await approvals(source, "all", day(9)))?.wrong).toEqual([]);
    const own = "octo/first"; // the same changes, were they another repo's
    const theirs = [attemptRow({ pr: 101, repo: AT_REPO }), reverted({ repo: AT_REPO })];
    const other = await approvals({ ...source, own, lines: theirs }, "all", day(9));
    expect(other?.wrong).toEqual([{ number: 1, how: "undone", by: null }]);
  });
});
