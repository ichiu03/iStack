# Proof: approval in the app (conductor phase 3, issue #28)

Recorded 2026-12-17 on the user's Mac, from branch `istack/conductor-approval/claude-code`. Every
app launch set `ISTACK_NO_FOCUS=1`, and every test used a temp settings file, ticket store
(`ISTACK_DB`) and ledger, never the user's real `~/.istack/`. GitHub was a fake `gh` on the
engine's PATH (`fakeGhBin` in `test-support/github-fake.ts`); the tickets are fixtures.

## The approval view

![The Approvals section: one ticket waiting with agent, effort, budget and reason, one approved with Un-approve, one too big](approval-view.png)

`approval-view.png` comes from the e2e test "the approval view shows each waiting ticket's route,
and approving one leaves it waiting to run" (`e2e/app.spec.ts`), taken after pressing Sync and
approving #22. The routes come from the repo's `.istack/agents.yaml`: codex has no adapter yet,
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

## Review fixes (second round)

Each new test was seen failing first:
- Engine: approve with the route version (missing → 400, changed since seen → 409), approve when
  the agent was switched off (409), un-approve, every decision route refusing another repo, and
  writes with a JSON body that isn't an object (`0`, `false`, a string, an array) answering 400:
  six tests failed before the change, the last by hanging until its 2 s timeout.
- Engine: upgrading a v3 store re-routes its waiting ticket once. It passed on the code, and
  fails when the stale check's `IS NOT` is changed to `!=` (a route with no labels is then never
  stale). Reassigning to the current pick changes nothing: passes, and fails with the no-op check
  removed. Both checked by mutation for one run.
- App: `app/test/issue-link.test.ts` (25 cases) failed before `issue-link.ts` existed.
- E2E: un-approve, and "Requeue works but the sync after it fails" (the old view said "Couldn't
  requeue", though it had), failed with this round's app changes stashed; so did the approve
  flow, which now has to send the route version.
