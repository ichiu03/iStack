### Type

bugfix

### Goal

The e2e suite no longer fails at random with "Port <n> is in use by something that is not the
iStack engine". The cause is found, shown with a reproduction and removed.

### Why

It failed an e2e test on CI on PR #39's first push (run 50091468955) and on run 50093646345 (main
plus one test change), so it lives on main. A flaky check teaches agents to re-run instead of fix,
so the user wants the cause fixed: no retries, no sleeps, no skipping.

### Done criteria

- [ ] The cause is shown with evidence: a reproduction through the real code path that fails
      reliably before the fix. Check: the reproduction, run before and after.
- [ ] The fix removes the cause with the smallest change, and says why. Check: the reproduction
      passes after the fix.
- [ ] `pnpm e2e` passes 3 times in a row locally under normal machine load; `pnpm test`,
      `pnpm lint` and `pnpm dupes` pass; CI `check` is green. Check: the runs and the PR's CI.

### Scope

In: `test-support/`, the e2e harness, `app/src/engine-client.ts` if the cause is there, new tests.
Out: retries, sleeps or skips; other e2e specs' behaviour; `docs/vision.md`.

### Decisions already made

- Fix the cause; no retries, sleeps or skips (the user).
- Minimal change only; no restructuring (the user).

### Context

- `test-support/helpers.ts` (`freePort`), `e2e/app.spec.ts`, `app/src/engine-client.ts` (`probe`)
- Failing runs: 50091468955, 50093646345

### Files likely touched

`test-support/helpers.ts`, `app/test/free-port.test.ts`

### Depends on

none

### Risk

medium

### Risk reason

Medium area "any test change": it changes a test helper (test-support). No path rule matches.

### Complexity

low

### Complexity reason

D (1): correctness depends on child processes and OS port allocation. Total 1.

### Size

S

### Blockers and approvals

Stop and report if: the cause can't be reproduced, or the fix needs product code beyond the probe.
Push through: slow local e2e runs.
Needs the user's approval before: merging; the `tests-approved` label for the test-support change.

### Working setup

### Readiness

Score: 13/13 against Alfred's readiness checklist. Cold read: clear; cause open, outcome fixed.
<details><summary>Item by item</summary>

| Item                     | Met | Where                          |
| ------------------------ | --- | ------------------------------ |
| 1 Goal and why           | yes | Goal, Why                      |
| 2 Testable criteria      | yes | Done criteria                  |
| 3 Verification named     | yes | Done criteria checks           |
| 4 Scope                  | yes | Scope                          |
| 5 Code ownership         | yes | Decisions                      |
| 6 Effort                 | yes | `AGENTS.md` defaults           |
| 7 Time and spend         | yes | `AGENTS.md` (S: 45 min, $10)   |
| 8 Blockers and approvals | yes | Blockers and approvals         |
| 9 Context                | yes | Context                        |
| 10 Subagents             | yes | `AGENTS.md`                    |
| 11 Tools available       | yes | all checks run from the branch |
| 12 Rules with reasons    | yes | Decisions, Why                 |
| 13 Report format         | yes | `AGENTS.md`                    |
</details>
