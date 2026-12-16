---
title: Log every Alfred triage decision to a local, untracked triage log
---
### Type
feature

### Goal
After every intake, Alfred adds one line to `.alfred/triage-log.md` in the repo it is running in. The line gives the date, a one-line summary of the request, the triage mode Alfred picked (skipped questions, asked a few, or grilled) and how many questions it asked. The log stays on the user's machine and is never committed.

### Why
Alfred's triage is meant to save the user's minutes: no questions on clear requests and a grilling only on vague or big ones (`docs/plans/layer-goals.md`, Layer 1). Today nothing records which mode Alfred picked or what it cost the user. That makes it impossible to tell whether Alfred over-asks or under-asks. A log gives the ledger (`docs/vision.md`, Measurement) raw data to read later. The log holds request text, and Alfred also runs on private projects. It must therefore never reach git, for the same reason the drafts folder is gitignored and because the vision forbids project data in this public repo.

### Done criteria
Line format, one entry per line: `YYYY-MM-DD | <request summary> | <skip|few|grill> | <question count>`. The date is local. The summary is one line: any newline, carriage return or `|` in it becomes a space, and an empty summary is rejected. "The repo" means the git top level of the folder Alfred runs in, not a subfolder.

- [ ] A helper script, `.claude/skills/alfred/log-triage.sh`, takes the summary, mode and count and appends one line in that format to `.alfred/triage-log.md` in the current repo. It creates `.alfred/` if the folder is missing. It rejects a mode other than the three values and a count that isn't a non-negative integer. Check: an automated test, `.claude/skills/alfred/test-log-triage.sh`, written in the style of `test-file-drafts.sh` (temp folder, PASS/FAIL lines). It covers a plain entry, a multi-line summary, a summary with `|`, a bad mode and a bad count. It asserts exactly one well-formed line per accepted entry and none for the rejected ones.
- [ ] The log never becomes committable, in this repo or any other repo Alfred runs in. Check: the same test runs the script inside a fresh `git init` repo with no `.gitignore` and asserts that `git status --porcelain` stays empty afterwards. It also asserts that no tracked file (such as `.gitignore`) was changed to get there. Untracked, local-only files such as `.alfred/.gitignore` or `.git/info/exclude` are fine to use.
- [ ] `.claude/skills/alfred/SKILL.md` tells Alfred to call the script once per intake, when the intake ends at filing: the user says yes, or says no and doesn't want changes. A request for changes doesn't end the intake, so it logs nothing yet. An intake the user drops before filing gets no line, and that's accepted. The mode is the triage Alfred picked, passed as the literal word `skip`, `few` or `grill`. The count is the number of questions put to the user, one per decision. Pushback confirmations count, and the filing question doesn't. Check: read the diff.
- [ ] The whole flow works for real. This needs the user, because `/alfred` can only be started by the user typing it. Check: the worker's report gives the exact steps to run on the PR branch. The user runs `/alfred` on a trivial clear request, answers "no" at filing, and confirms that one new line appears in `.alfred/triage-log.md` showing the mode and count Alfred actually used. This happens during the user's review of the PR; no other approval is needed.

### Scope
In: `log-triage.sh`, its test and the logging instruction in `SKILL.md`.
Out: committing the log, any git commit or push by Alfred, editing a repo's tracked files (including `.gitignore`) to hide the log, the ledger itself, dashboards or summaries of the log, changes to `ticket-schema.md`, `readiness-checklist.md`, `file-drafts.sh` or `test-file-drafts.sh`, and `docs/vision.md`.

### Decisions already made
- The log stays local in `.alfred/triage-log.md` and is never committed. Decided by the user after Alfred pushed back on committing it to a public repo after every intake.
- The fields are date, request, triage mode and question count. Decided by the user.
- Assumption by Alfred: the request is stored as a one-line summary rather than the raw dictation, so each entry stays on one line. The user can correct this at review.
- Assumption by Alfred: the question count includes pushback confirmations and excludes the filing question, because every intake has that one.
- Assumption by Alfred: an intake the user declines at filing still gets a line, because the cost to the user happened anyway. An intake dropped earlier gets none, because Alfred can't detect a walk-away.
- Decided by Alfred: the line is written by a small script rather than by prompt alone, so the format can be tested. Without a script, the line's shape would depend on how the model phrases it each time.
- Code ownership: minimal change to `SKILL.md`. Keep its existing structure and voice, and add a short section or a line under Filing.

### Context
- `.claude/skills/alfred/SKILL.md` (the skill to change; see "Filing" and "Talk for voice")
- `.claude/skills/alfred/test-file-drafts.sh` (test style to follow if a helper script is added)
- `.gitignore` (already ignores `.alfred/`)
- `docs/vision.md` (Measurement goal, public-repo decision)
- `docs/plans/layer-goals.md` (Layer 1: triage modes)

### Files likely touched
- `.claude/skills/alfred/SKILL.md`
- `.claude/skills/alfred/log-triage.sh`
- `.claude/skills/alfred/test-log-triage.sh`

### Depends on
none

### Risk
low. It is a local file and a prompt edit, with no auth, data deletion, public API or infrastructure (`docs/plans/layer-goals.md`, Layer 3).

### Size
S

### Blockers and approvals
Stop and report if the log can't be kept out of git without touching something listed under Out, or if a criterion looks wrong or impossible. Push through ordinary obstacles such as formatting choices or test plumbing.
Needs the user's approval before: none.

### Working setup
- Effort: medium. It's a small change, but the wording in `SKILL.md` matters.
- Limits: 45 min wall time and $10, from the S size default. Lean toward finishing fast.
- Subagents: not worth it for a ticket this size.
- After two failed attempts on one criterion, stop and report (`docs/plans/layer-goals.md`, Layer 3).
- Report: the result in two lines, then a proof table (criterion, check, and pass, fail or inconclusive), files changed, anything left open, and doc notes.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: two rounds. The first found five gaps (the real run needs the user, an unset line format, a missing script decision, the log location, the end-of-intake point). The second found four smaller ones (repo root, local-only ignore files, change requests, the literal mode word). All were fixed as stated outcomes; no open questions remain for the user.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as outcome, with reason | yes | Goal, Why |
| 2 | Testable completion criteria | yes | Done criteria |
| 3 | Verification method named | yes | Each criterion's Check |
| 4 | Scope and out-of-scope | yes | Scope |
| 5 | Code ownership | yes | Decisions (minimal change) |
| 6 | Effort level | yes | Working setup |
| 7 | Time and spend limits, lean | yes | Working setup |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked, no step scripts | yes | Context, Decisions |
| 10 | Subagent guidance | yes | Working setup |
| 11 | Verification tools available | yes | Tests run from the branch; the real run is the user's, stated in Done criteria |
| 12 | Rules carry when and why | yes | Decisions, Blockers |
| 13 | Report format | yes | Working setup |
</details>
