# Proof: approval in the app (conductor phase 3, issue #28)

Recorded 2026-12-17 on the user's Mac, from branch `istack/conductor-approval/claude-code`. Every
app launch set `ISTACK_NO_FOCUS=1`, and every test used a temp settings file, ticket store
(`ISTACK_DB`) and ledger, never the user's real `~/.istack/`. GitHub was a fake `gh` on the
engine's PATH (`fakeGhBin` in `test-support/github-fake.ts`); the tickets are fixtures.

## The approval view

![The Approvals section: two tickets waiting with agent, effort, budget and reason, none approved, one too big](approval-view.png)

`approval-view.png` comes from the e2e test "the approval view shows each waiting ticket's route,
and approving one leaves it waiting to run" (`e2e/app.spec.ts`), taken after pressing Sync and
before approving. The routes come from the repo's `.istack/agents.yaml`: codex has no adapter yet,
so #21 falls back to claude-code, and #23 (size L) goes to the user as too big.

## Each new test failed first

- Engine (`engine/test/conductor-approval.test.ts`): all 13 failed before the routes existed
  (404 `not found`).
- The three race tests (approve, reassign, effort while another process moves the ticket) also
  fail, answering 200 instead of 409, when the decision runs outside its `BEGIN IMMEDIATE`
  transaction. Checked by taking the transaction out for one run.
- The stale-route test fails when the route pass doesn't check for changed labels. Checked by
  switching that check off for one run.
- E2E: all five new tests failed with the app changes stashed (`element(s) not found` and
  `toHaveAttribute`).
