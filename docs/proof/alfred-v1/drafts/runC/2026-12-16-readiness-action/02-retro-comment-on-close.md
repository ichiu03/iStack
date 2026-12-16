---
title: Post a retro comment template when an issue is closed as completed
---
### Type
feature

### Goal
When an issue is closed as completed, a GitHub Action posts a retro comment template on it, ready
for the user to fill in.

### Why
iStack's own build is the first dataset on whether the ticket schema works. Until the ledger exists,
the retro comment is where each ticket's outcome is recorded, and the user forgets to write it
without a prompt. Its fields feed the per-field measurement at each phase retro.

### Done criteria
- [ ] Closing an issue as completed posts exactly this comment, with blanks to fill:
  ```
  ## Retro
  - Attempts:
  - My minutes:
  - Clean merge (first attempt, no changes requested, not reopened, no fix to the same files within 14 days): yes / no
  - Field that was wrong or missing (and how):
  ```
  Check: live run after merge, closing a test issue as completed.
- [ ] Closing an issue as not planned or duplicate posts nothing. Check: live run, closing one test
  issue as not planned and another as duplicate.
- [ ] Closing an issue as completed that has no `type:` label posts nothing. Check: live run,
  closing an unlabelled test issue. The other test issues carry `type:chore`.
- [ ] Reopening and re-closing an issue that already has a retro comment doesn't post a second one.
  Check: live run, reopening and re-closing the first test issue.
- [ ] The workflow file is valid before merge. Check: `actionlint`, or the YAML parses, run from the
  worker's branch.

GitHub runs `issues` workflows only from the default branch, so the live runs can't happen before
merge. The worker's run ends when the PR opens. Its report marks the live criteria "pending merge",
and the PR includes the exact `gh` commands that run them, including closing a third test issue as
duplicate. After the user merges, the user's orchestrator session runs those commands and posts the
result on the PR. The worker doesn't wait for the merge. The repo is public, so test issues hold
dummy text only.

### Scope
In: one workflow under `.github/workflows/`.
Out: the readiness and label-sync Action (#T01), the issue form (`.github/ISSUE_TEMPLATE/`, owned
by the planning session), the ledger, and any parsing of the filled-in retro.

### Decisions already made
- The template's four fields come from the build plan's measurement section: attempts, minutes,
  clean merge, which field was wrong or missing (user's plan; Alfred wrote it as a template).
- Only on close as completed, because a not-planned ticket has no merge to measure (Alfred).
- Only on tickets: issues carrying a `type:` label, written by the repo owner, a member or a
  collaborator. The repo is public, and on GitHub an issue's author can close it, so strangers'
  issues and non-ticket issues would otherwise add junk rows to the data the retro collects. This
  matches #T01's author rule (Alfred).
- No dependency on an iStack application stack. Standard GitHub-hosted actions only, and only the
  workflow's own `GITHUB_TOKEN` (Alfred).
- Code ownership: new file only.

### Context
- The template above is the whole spec. The build plan it comes from isn't on `main` yet.

### Files likely touched
`.github/workflows/issue-retro.yml`

### Depends on
none

### Risk
low: an isolated workflow that only adds a comment and touches no code. The closest match in the
risk defaults (`docs/plans/layer-goals.md`, Layer 3) is a small isolated change.

### Tier
light

### Driver
agent

### Size
S

### Blockers and approvals
Stop and report if: the workflow can't tell completed from not-planned closes. Push through: syntax
and API quirks.
Needs the user's approval before: merging to `main` (needed for the live checks).

### Working setup
Effort: low. Time and spend: 45 min wall time, $10; lean "use what's available". Subagents: not
worth it. Report: result in two lines, a proof table (criterion, check, pass, fail or inconclusive),
files changed, anything left open, and doc notes. After two failed attempts on one criterion, stop
and report.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: two rounds (1 question each: who runs the live checks, then which issues count). Both
are fixed in Done criteria and Decisions.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal and reason | yes | Goal, Why |
| 2 | Testable criteria | yes | Done criteria |
| 3 | Verification named | yes | Check on each criterion |
| 4 | Scope, out of scope | yes | Scope |
| 5 | Code ownership | yes | Decisions |
| 6 | Effort | yes | Working setup |
| 7 | Time and spend | yes | Working setup |
| 8 | Blockers, approvals | yes | Blockers and approvals |
| 9 | Context on default branch | yes | Template inlined |
| 10 | Subagents | yes | Working setup |
| 11 | Verification tools | yes | Done criteria note on the live runs |
| 12 | Rules carry reasons | yes | Decisions |
| 13 | Report format | yes | Working setup |
</details>
