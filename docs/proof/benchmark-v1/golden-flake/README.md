# Four golden cases replaced for a known flaky test

Recorded 2026-12-22 on a 4-core Linux cloud machine (Node 26.15.1, Vitest 5.1.2). No model ran.

The test: "switching a fresh store to WAL > waits out another process's write lock instead of
failing" in `engine/test/conductor-concurrency.test.ts`. Its helper opened SQLite with no busy
timeout, so when its COMMIT met the opener's brief read of the file it failed at once: `Error:
database is locked`, exit 1, "expected 1 to be +0". a38dce6 gave it `{ timeout: 10_000 }`. It failed
correct work on GitHub run 50898365613: "conductor-store: fix, hidden pass, suite fail".

## The flake, before and after
Old and new helper took turns under the same load, in `port-flake`'s base commit.

| Load | Old helper failed | New helper failed |
|---|---|---|
| The real test in Vitest: 32 processes at once and 4 CPU burners | 2 of 16,000 | 0 of 16,000 |
| Its body in a plain loop: 64 processes at once | 9 of 23,040 | 0 of 23,040 |

Lighter loads showed nothing (0 of 560 each): the lock is held for well under a millisecond of every
10 ms retry.

## The replacements
`node engine/src/bench/cli.ts validate --concurrency 1`, outside the container:

| Case | PR | Fails at base | Passes at fix | Suite 1 | Suite 2 | Result | Time |
|---|---|---|---|---|---|---|---|
| app-controls | #12 | yes | yes | yes | yes | pass | 10s |
| conductor-approval-2 | #31 | yes | yes | yes | yes | pass | 23s |
| conductor-routing-2 | #20 | yes | yes | yes | yes | pass | 19s |
| conductor-store-2 | #16 | yes | yes | yes | yes | pass | 10s |
| ledger-v1 | #10 | yes | yes | yes | yes | pass | 7s |
| port-flake-2 | #56 | yes | yes | yes | yes | pass | 27s |
| settings-lock | #15 | yes | yes | yes | yes | pass | 18s |

## The test is left out, by validation and by grading
Vitest's own JSON report from the suites that `validateCase` and `gradeAttempt` ran, old case
against new. Grading was given the base commit and the real fix, with its sandbox passed through
(bubblewrap isn't on this machine; CI's container runs have it). Each cell: whether the flaky test
ran, and how many tests passed. None failed.

| Case | Validation, base (both runs) | Grading, base | Grading, real fix |
|---|---|---|---|
| port-flake | ran, 372 | ran, 372 | ran, 374 |
| port-flake-2 | skipped, 371 | skipped, 371 | skipped, 373 |
| conductor-approval | ran, 248 | ran, 248 | ran, 350 |
| conductor-approval-2 | skipped, 247 | skipped, 247 | skipped, 349 |
| conductor-routing | ran, 151 | ran, 151 | ran, 203 |
| conductor-routing-2 | skipped, 150 | skipped, 150 | skipped, 202 |
| conductor-store | not there yet, 88 | not there yet, 88 | ran, 151 |
| conductor-store-2 | not there yet, 88 | not there yet, 88 | skipped, 150 |

`conductor-store`'s own PR added the test, so its base never had it. There the flake could fail the
real fix's suite, as in CI, or any attempt through the hidden tests, which carried the old helper.
`conductor-store-2`'s hidden copy still runs, with a38dce6's timeout.
