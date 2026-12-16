---
title: Add a seven-section pull request template
---
### Type
chore

### Goal
Opening a pull request on this repo pre-fills the body with one fixed template of the seven sections
the PR layer requires. The first section, "What and why", opens with a two-line summary and the
ticket link, so they sit at the top; later sections include a proof table and test changes.

### Why
Every PR in iStack is reviewed from its proof, not its code, so every PR must carry the same
sections in the same place. The test-changes section is the anti-gaming hook: the user always reads
it, so it must list every test added, changed or deleted with a reason, and say "None" explicitly
rather than be left blank. A CI check that enforces the template comes later, so for now the
template's own wording has to make each section's expectations clear to an agent filling it in.

### Done criteria
Branch from `main` and target `main`.
- [ ] `.github/pull_request_template.md` exists and is the only file the PR changes. Check:
  `git diff --name-only main...HEAD` prints exactly `.github/pull_request_template.md`.
- [ ] The file has exactly seven `##` headings, in this order: (1) What and why; (2) Done criteria;
  (3) Proof; (4) Screenshots or video; (5) Test changes; (6) Risk and rollback; (7) Out of scope.
  Wording of each heading may vary slightly, the order may not. Check:
  `grep -n '^## ' .github/pull_request_template.md` prints seven lines in that order, and the first
  is the file's first heading.
- [ ] Under "What and why", the first content is a two-line summary placeholder (what changed, and
  why) followed by a ticket link placeholder such as `Closes #<issue>`. Check: with
  comments stripped (command in the last criterion), the first lines after the "What and why"
  heading are the summary placeholder and a `#<issue>` line, before the second `##` heading.
- [ ] "Done criteria" asks for each criterion from the ticket, with the proof that shows it. Check: read the section.
- [ ] "Proof" holds a Markdown table with the header columns Criterion, Proof, Kind, Result. Kind is
  the kind of proof (e2e test, unit test, property test, differential test, real run output, or
  screenshot). Result is one of pass, fail or inconclusive, and the template says inconclusive
  never counts as a pass. The section has a line for the CI run link. Check: read the section.
- [ ] "Test changes" asks for every test added, changed or deleted, each with its reason, and to
  write "None" when there are none. Check: read the section.
- [ ] The CI run link and "Screenshots or video" each tell the author to write "Not available until
  CI exists" for now. Check: read both.
- [ ] All guidance to the PR author sits inside HTML comments (`<!-- ... -->`), so a PR filed without
  editing shows only headings, the empty table header, and placeholders. Check:
  `perl -0pe 's/<!--.*?-->//gs' .github/pull_request_template.md` (local, no network) prints only
  headings, the table header row, the "What and why" placeholders and blank lines; no guidance
  sentence survives.

### Scope
In: one new file, `.github/pull_request_template.md`.
Out: any CI workflow, Action or check that enforces the template (a later step, under the QA layer);
issue templates in `.github/ISSUE_TEMPLATE/`; the proof-packet HTML page; changes to `docs/`,
`.claude/` or any other file.

### Decisions already made
- The template has all seven Layer 5 sections now, not only the three in the original ask; the two
  CI-dependent ones carry a placeholder until CI exists. Decided by the user, 2026-12-16, after
  Alfred flagged that three sections would clash with the confirmed Layer 5 goal.
- No CI enforcement in this ticket. Decided by the user.
- Section order: as listed in Done criteria, which follows Layer 5 and keeps the user's three
  (summary with ticket link, proof table, test changes) in the order they gave. Decided by Alfred.
- The proof table's Kind column comes from the user's ask ("proof and its kind"); Layer 5 doesn't
  name columns, so this adds detail without contradicting it. Decided by the user.
- Code ownership: new file, so write it as you see fit within these criteria.

### Context
- `docs/plans/layer-goals.md`, Layer 5 (PRs) for the seven sections, and Layer 7 for what the user
  reads first.
- `docs/vision.md`, Goals ("Proof") and Taste ("always read the test diff").
- The repo is public: no employer names or project data in the template.

### Files likely touched
`.github/pull_request_template.md`

### Depends on
none

### Risk
low: a docs-style file with no behaviour change (Layer 3 risk defaults: docs, copy, config values).

### Size
S

### Blockers and approvals
Stop and report if: a criterion seems to contradict Layer 5, or the work seems to need touching any
file other than the template. Push through: wording and placeholder choices.
Needs the user's approval before: none beyond the normal PR review.

### Working setup
Effort low (a single mechanical file). Limits: 45 min wall time, $10; lean "finish fast". Subagents
aren't worth it for this ticket. Report: result in two lines, a proof table (criterion, proof, kind,
pass, fail or inconclusive), files changed, anything left open, and doc notes.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: two rounds; round 1 raised base
branch, heading layout and the Kind column, all fixed; round 2 said nothing blocks a start, and its
three check-precision notes were fixed without a third read.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as outcome, with reason | yes | Goal, Why |
| 2 | Testable criteria | yes | Done criteria |
| 3 | Verification named | yes | Each criterion's Check |
| 4 | Scope and out of scope | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level | yes | Working setup |
| 7 | Time and spend limits | yes | Working setup |
| 8 | Blockers and approvals | yes | Blockers and approvals |
| 9 | Context | yes | Context, Decisions already made |
| 10 | Subagent guidance | yes | Working setup |
| 11 | Verification tools available | yes | All checks run locally from the branch with git, grep and perl |
| 12 | Rules carry when and why | yes | Why, Decisions already made |
| 13 | Report format | yes | Working setup |
</details>
