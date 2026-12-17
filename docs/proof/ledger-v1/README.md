# Proof: ledger v1, attempt log, record command and report tool (issue #9)

Recorded 2026-12-16 on the user's Mac, from branch `istack/ledger/claude-code/9`. The ledger itself
lives on that Mac (`~/.istack/ledger.jsonl`) and is not in this repo. This page shows only figures:
no file paths, usernames or transcript text.

## 1. Backfill: PRs #1, #6 and #8

### Attributing the transcripts
The issue's plan was to match each transcript line's `gitBranch` to the PR's head branch. That
doesn't work for these PRs. Claude Code takes `gitBranch` from the folder a session was launched
in, and these workers were launched from a folder that isn't a repo. So every line says `HEAD`,
even after the session `cd`s into its worktree. The default search therefore fails loudly, as it
should:

```
$ pnpm ledger record --pr 1
Found no Claude Code usage on branch "istack/scaffold/claude-code/1". No row was written.
Claude Code records the branch of the folder a session was launched in, so a worker launched
outside its worktree shows "HEAD". Name its transcript instead:
--transcript <session.jsonl>, with --from/--to (ISO times) if the session covered other work.
```

The orchestrator approved attributing by transcript and time window instead:

| PR | Branch | Transcript | Window |
|---|---|---|---|
| #1 | `istack/scaffold/claude-code/1` | the scaffold worker's session | up to 2026-12-16T23:02:59.770Z |
| #6 | `istack/no-focus/claude-code/1` | the same session | from 2026-12-16T23:02:59.770Z |
| #8 | `istack/mac-app/claude-code/7` | the mac-app worker's session | whole session |

The cut for #1/#6 falls on the orchestrator's message that started the no-focus work: a turn
boundary, so no streamed message falls on both sides. PR #1 merged while that work was under way,
so #6 also carries the review fixes for #1. They are counted under #6, the branch they landed on.

```
$ pnpm ledger record --pr 1 --transcript <scaffold session> --to 2026-12-16T23:02:59.770Z
Recorded PR 1: claude-opus-5-5, $5.22, merged
$ pnpm ledger record --pr 6 --transcript <scaffold session> --from 2026-12-16T23:02:59.770Z
Recorded PR 6: claude-opus-5-5, $2.76, merged
$ pnpm ledger record --pr 8 --transcript <mac-app session>
Recorded PR 8: claude-opus-5-5, $4.00, merged
```

### The rows (figures only)

| PR | Ticket | Type | Model | Effort | Input | Output | Cache read | Cache write 1h | Cache write 5m | Dollars | Wall clock | Outcome | Review min |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| #1 | none | none | claude-opus-5-5 | high | 202 | 70,682 | 13,167,581 | 146,342 | 0 | $5.22 | 38.9 min | merged | unknown |
| #6 | none | none | claude-opus-5-5 | high | 72 | 44,853 | 7,157,523 | 54,135 | 0 | $2.76 | 11.8 min | merged | unknown |
| #8 | #7 | feature | claude-opus-5-5 | high, medium | 130 | 40,066 | 7,586,947 | 209,686 | 0 | $4.00 | 16.7 min | merged | unknown |

PRs #1 and #6 close no issue, so they have no ticket labels and report as type `none`. Review
minutes weren't timed for any of the three, so they show as unknown, not zero.

### Cross-check against Claude Code's own cost
Claude Code writes a cost snapshot into a session's transcript now and then.
- Mac-app session: its snapshot, taken partway through, says $2.68. The ledger's per-message
  pricing of the same messages, up to that point, also gives $2.68. The price table and the
  dedupe agree with Claude Code to the cent.
- Scaffold session: the snapshot near the end says $8.32. The ledger's #1 and #6 together give
  $7.98. The $0.33 gap is side calls that Claude Code logs outside the session's `.jsonl` files,
  mainly a compaction call. The reader doesn't count those yet (see Gaps).

### Gaps
- None of the three sessions ran subagents, so there were no subagent transcripts to read. The
  scaffold session's folder holds only a record of the compaction call, in a different format
  (`.jsonl.record`). Its cost (about 4% of that session) is left out. A later reader could add it.
- No review minutes were captured for the backfill. The approval page doesn't time them yet
  (out of scope).

## 2. `pnpm ledger report --window all` on the real ledger

```
Ledger report: all time to 2026-12-17, no previous window
Shipped: merged and not reverted. Review minutes and dollars: per shipped ticket.
Revert rate: reverted / merged, target 5% or less. unknown: an attempt has no review minutes.

Overall
group  attempts  shipped  review min  dollars  revert rate
all    3         3        unknown     $3.99    0.0% ok

By agent
group        attempts  shipped  review min  dollars  revert rate
claude-code  3         3        unknown     $3.99    0.0% ok

By ticket type
group    attempts  shipped  review min  dollars  revert rate
feature  1         1        unknown     $4.00    0.0% ok
none     2         2        unknown     $3.99    0.0% ok
```

The report's dates are UTC, so it was 2026-12-17 there, though 2026-12-16 on the Mac.

## 3. Tests seen failing first
The new tests were written before the code. The first run failed every new file, and the 30
existing tests passed:

```
 FAIL  engine/test/ledger-prices.test.ts      Cannot find module '../src/ledger/prices.ts'
 FAIL  engine/test/ledger-record.test.ts      Cannot find module '../src/ledger/claude-code.ts'
 FAIL  engine/test/ledger-report.test.ts      Cannot find module '../src/ledger/report.ts'
 FAIL  engine/test/ledger-transcript.test.ts  Cannot find module '../src/ledger/claude-code.ts'
 FAIL  engine/test/ledger.test.ts             Cannot find module '../src/ledger/ledger.ts'
 Test Files  5 failed | 5 passed (10)
      Tests  30 passed (30)
```

Once the code existed, three behaviours were broken one at a time, to show that the tests catch
the fault itself and not just a missing module:

```
== mutation: no dedupe by message id
     × counts a streamed message once, though it appears on several lines with the same id
== mutation: fold ignores outcome lines
     × folds outcome lines into their attempt, the latest outcome winning
== mutation: missing minutes counted as zero
     × prints the 7-day window against the 7 days before
     × prints all time with no previous window
     × prints the report for the ledger ISTACK_LEDGER names
```

With the code restored: `Test Files 10 passed (10), Tests 58 passed (58)`.
