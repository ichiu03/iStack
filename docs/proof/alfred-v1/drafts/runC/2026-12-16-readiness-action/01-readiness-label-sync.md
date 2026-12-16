---
title: Score issue readiness and sync labels from the issue form on open and edit
---
### Type
feature

### Goal
When an issue is opened or edited, a GitHub Action posts a structural readiness score against the
13-item checklist, sets `status:ready` or `status:needs-info`, and makes the `type:`, `risk:`,
`size:`, `tier:` and `driver:` labels match the issue form's fields.

### Why
GitHub issue forms can't set labels from a dropdown, so today labels are set by hand when filing
and drift when a ticket is edited. The conductor (Phase 3) will route on these labels alone, so
they must match the body. The readiness label is the cheap mechanical gate. Alfred's cold read
stays the judgment step, so the score must say plainly that it checks structure, not quality.

### Done criteria
- [ ] An issue opened from the form with every section filled gets `status:ready`, and a comment
  showing 13/13 item by item. Check: local run of the scoring logic on a fixture event payload
  built from the form's fields (committed with the PR). Live run after merge: open one complete
  test issue.
- [ ] An issue missing sections gets `status:needs-info`, and the comment names each unmet item
  and the section that would meet it. Check: fixture payload, plus a live run on a test issue
  with two sections emptied.
- [ ] Editing an issue re-scores it. The Action updates its own earlier comment instead of adding
  a new one, and flips the status label when the score changes. Check: live run, editing the
  incomplete test issue until it's complete.
- [ ] The `type:`, `risk:`, `size:`, `tier:` and `driver:` labels match the form's dropdowns, with exactly
  one label per prefix. A stale label from an earlier value is removed, and `status:triage` is
  removed once scored. Check: fixture payload, plus a live edit changing the risk level.
- [ ] A form value with no matching repo label is named in the comment, and the issue gets
  `status:needs-info`, because the conductor can't route it. The Action doesn't create labels.
  Check: fixture payload with an unknown value.
- [ ] Issues not made from the form (no form sections), and issues from authors outside the owner,
  members and collaborators, get no labels or comment changes. Check: fixture payloads of a plain
  issue and of a form issue with `author_association: NONE`.

The local checks run from the worker's branch. The live runs need the workflow on `main`, because
GitHub runs `issues` workflows only from the default branch. The worker's run ends when the PR
opens. Its report marks the live criteria "pending merge", and the PR includes the exact `gh`
commands that run them. After the user merges, the user's orchestrator session runs those commands,
posts the comments and labels it saw on the PR, and closes the test issues. The worker doesn't wait
for the merge. The repo is public, so test issues hold dummy text only.

### Scope
In: one workflow under `.github/workflows/` and whatever script it runs; fixture payloads and the
local test for the scoring and label logic.
Out: the issue form itself (`.github/ISSUE_TEMPLATE/`, owned by the planning session; don't edit
it). Creating or renaming labels. The retro comment on close (#T02). Any model or AI call in CI.
Alfred's files under `.claude/skills/alfred/`.

### Decisions already made
- Structural check only: an item is met when the form section(s) that carry it are present and not
  empty or placeholder text. No model judges quality (user, 2026-12-16). The comment says it checks
  structure only.
- Items 6 (effort), 10 (subagents), 12 (stale rules) and 13 (report format) count as met when
  `AGENTS.md` on the default branch has a heading naming that item (effort, subagents, rules,
  report), or when the ticket's own section for them is filled. A file that exists but doesn't
  state the default doesn't count (`readiness-checklist.md`).
  This follows the build plan's split, where those durable defaults live in `AGENTS.md` (Alfred).
- Item-to-section mapping follows the form's headings. Where the form has no section of its own
  for an item, use these defaults (Alfred): item 3 is met when every done-criteria line carries a
  `Check:`; item 5 by the code-ownership field; item 7 by Size, whose time and spend defaults are
  in `ticket-schema.md`; item 11 by item 3 plus a filled Blockers and approvals; item 12 by a
  filled Decisions section. GitHub's `_No response_` counts as empty. Keep the mapping in one
  place in the script, so it can follow later form changes.
- Only issues whose author is the repo owner, a member or a collaborator get scored and labelled.
  Others get no labels or comment. The repo is public, and the conductor will route on
  `status:ready`, so a stranger must not be able to mint a ready ticket (Alfred).
- Sync five label prefixes: `type:`, `risk:`, `size:`, `tier:` and `driver:`. Size is in the
  confirmed routing format (`docs/plans/layer-goals.md`, Layer 2), and tier and driver are in the
  build plan's form. The user asked for four, then handed the choice to Alfred (2026-12-16).
- Use the existing labels `status:ready`, `status:needs-info` and `status:triage`, not new
  ready/not-ready labels (Alfred; they already exist on GitHub).
- Keep one Action comment per issue, updated in place, so edits don't spam the thread (Alfred).
- No dependency on an iStack application stack, which isn't chosen yet. Standard GitHub-hosted
  actions only, and no secrets beyond the workflow's own `GITHUB_TOKEN` (Alfred).
- Code ownership: new files only. No existing file is restructured.

### Context
- `.claude/skills/alfred/readiness-checklist.md`: the 13 items and when each is met.
- The issue form in `.github/ISSUE_TEMPLATE/`, once it lands (see Depends on). Its section headings
  are the source of truth for field names and dropdown values.
- `gh label list`: the label set to sync to.

### Files likely touched
`.github/workflows/issue-readiness.yml`, a script beside it or under `.github/scripts/`, and fixtures
for its test.

### Depends on
The issue form in `.github/ISSUE_TEMPLATE/`. This is the tracker-setup work owned by the planning
session, not yet filed as an issue. Also, the `alfred-v1` branch must be merged, so that
`.claude/skills/alfred/` is on `main`. Don't start until both are on `main`.

### Risk
medium: a behaviour change in CI that writes labels and comments on every issue. It falls under
"other behaviour changes" in the risk defaults (`docs/plans/layer-goals.md`, Layer 3).

### Tier
standard

### Driver
agent

### Size
M

### Blockers and approvals
Stop and report if: the form lacks a section that a checklist item needs, or its dropdown values
don't map to existing labels. Report the gap, and don't edit the form or the labels. Push through:
GitHub API quirks and workflow syntax errors.
Needs the user's approval before: merging to `main` (needed for the live checks), and creating any
label or repo setting.

### Working setup
Effort: medium. Time and spend: 2 h wall time, $25; lean "use what's available". Subagents: not
worth it. Report: result in two lines, a proof table (criterion, check, pass, fail or inconclusive),
files changed, anything left open, and doc notes. After two failed attempts on one criterion, stop
and report.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: two rounds (4 questions, then 3). All are fixed in Decisions and Done criteria. The
last three were settled by Alfred as stated assumptions, not re-read a third time.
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
| 9 | Context on default branch | yes | Context; the form is a dependency |
| 10 | Subagents | yes | Working setup |
| 11 | Verification tools | yes | Done criteria note on the live runs |
| 12 | Rules carry reasons | yes | Decisions |
| 13 | Report format | yes | Working setup |
</details>
