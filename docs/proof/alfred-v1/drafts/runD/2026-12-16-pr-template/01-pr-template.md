---
title: Add the seven-section PR template
---
### Type
chore

### Goal
Opening a pull request on this repo pre-fills the body with the seven sections the PR layer goal
lists, in that order, each with a one-line prompt saying what goes there. The two sections that
depend on CI say plainly that they are not available until CI exists.

### Why
The PR layer (`docs/plans/layer-goals.md`, Layer 5) needs every PR, from any agent, to arrive in
one fixed shape so the user can review proof rather than code, and the test-changes section is the
hook that catches agents weakening tests. The template is the first piece of that; CI and the check
that enforces the template come later, so the template must be honest about what it can't show yet
rather than invite agents to fill those sections with their own screenshots or claims.

### Done criteria
- [ ] `.github/pull_request_template.md` exists on the branch with exactly seven `##` headings,
  in this order: What and why; Done criteria and proof; Proof table; Screenshots or video;
  Test changes; Risk and rollback; Out of scope. Check: `grep '^## ' .github/pull_request_template.md`
  prints those seven lines in that order and nothing else.
- [ ] The Proof table section's CI run link and the Screenshots or video section each say
  "Not available until CI exists." Check: `grep -c 'Not available until CI exists' .github/pull_request_template.md`
  prints 2 or more, and reading the file shows one in each of those two sections.
- [ ] Every section has a short prompt (an HTML comment, so it doesn't show once rendered) saying
  what goes there, taken from the Layer 5 goal: What and why links the ticket; Done criteria and
  proof lists each criterion with its proof; Test changes lists every test added, changed or
  deleted with a reason. Check: read the file.
- [ ] The PR for this ticket fills in its own body using the template's seven sections, which
  shows the template is usable. Check: `gh pr view --json body` on the PR shows the seven headings.

GitHub only pre-fills new PRs from the template once it is on the default branch, so that last step
happens after merge; the user merges and may confirm it on their next PR. It is not a criterion for
this ticket.

### Scope
In: `.github/pull_request_template.md` only.
Out: any check, GitHub Action or hook that enforces the template (that comes with the QA layer,
Layer 6); CI itself; the proof packet page (Layer 7); issue templates in `.github/ISSUE_TEMPLATE/`;
`docs/plans/layer-goals.md`, `docs/vision.md` and everything under `.claude/`. Don't touch them.

### Decisions already made
- The seven sections and their order come from the Layer 5 goal (the user).
- The CI run link and the screenshots or video section say "Not available until CI exists" for
  now (the user).
- No enforcement in this ticket; it arrives with the QA layer (the user).
- Heading wording is the short form listed in the done criteria, so later tools can match on it
  (Alfred, because the goal lists the sections as phrases, not headings).
- Assumption (Alfred): the Proof table placeholder has the columns criterion, check, result; the
  four sections without a prompt in the criteria take theirs from the Layer 5 wording; no prompt
  comment contains a line starting with `## `, so the heading check stays exact.
- Code ownership: new file, write it as you see fit within the criteria.
- No vision clash: the vision's Proof goal says CI produces the evidence, which is why the
  CI-dependent sections stay empty rather than being filled by the agent.

### Context
- `docs/plans/layer-goals.md`, Layer 5 (PRs): the seven sections and what each is for.
- `docs/plans/layer-goals.md`, Layer 6 (QA): where enforcement will live.
- `docs/vision.md`: Goals, "Proof".
- GitHub's pull request template docs, for where the file goes and how it is picked up.

### Files likely touched
.github/pull_request_template.md

### Depends on
none

### Risk
low: a repo template with no code or behaviour change (docs and config are low in the Layer 3
risk defaults).

### Size
S

### Blockers and approvals
Stop and report if: the Layer 5 goal no longer lists seven sections, or a `.github/` template
already exists with different sections. Push through: wording of the prompts and placeholder
layout inside each section.
Needs the user's approval before: none (merging is the user's, as always).

### Working setup
No `AGENTS.md` yet, so these are the schema defaults: effort low (a mechanical file), 45 min wall
time and $10, lean "finish fast"; subagents aren't worth it for a ticket this size. Report: result
in two lines, a proof table (criterion, check, pass, fail or inconclusive), files changed, anything
left open, and doc notes.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: no questions; its three minor defaults are now stated under Decisions.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as outcome, with reason | yes | Goal, Why |
| 2 | Testable criteria | yes | Done criteria |
| 3 | Verification named, no rituals | yes | Each criterion's Check |
| 4 | Scope and out of scope, do-not-touch | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level, no booster words | yes | Working setup |
| 7 | Time and spend limits, lean | yes | Working setup |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked, no step scripts | yes | Context, Decisions already made |
| 10 | Subagent guidance | yes | Working setup |
| 11 | Agent can run every check | yes | Done criteria; post-merge step named and owned by the user |
| 12 | Rules carry when and why | yes | Why, Decisions already made |
| 13 | Report format | yes | Working setup |
</details>
