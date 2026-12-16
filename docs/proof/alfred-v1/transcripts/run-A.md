# Run A

Headless Claude Code session in the iStack repo, Alfred skill loaded via `/alfred`. The user turns are typed by the building agent standing in for the user (marked **User (stand-in)**). Tool calls are listed by name and target; tool results are left out.


## User (stand-in)

> /alfred Add a pull request template to the repo. Markdown only, at .github/pull_request_template.md. It needs a two-line summary with the ticket link at the top, a proof table with criterion, proof and its kind, and pass, fail or inconclusive, and a test changes section that lists every test added, changed or deleted with the reason, and says none if there are none. No CI check that enforces it yet, that's Phase 4.

- _tool:_ `Bash` `cd "~/iStack-alfred" && ls -a .claude/skills/alfred docs docs/plans .github 2>&1 | head -40; gh repo view --json visibility -q .visibility; `
- _tool:_ `Bash` `cd "~/iStack-alfred" && cat .claude/skills/alfred/ticket-schema.md .claude/skills/alfred/readiness-checklist.md`
- _tool:_ `Bash` `cd "~/iStack-alfred" && ls; ls AGENTS.md 2>&1; grep -n -i -E "pull request template|pr template|pull_request_template|phase 4|test changes|r`
- _tool:_ `Bash` `cd "~/iStack-alfred" && sed -n 53,97p docs/plans/layer-goals.md | grep -n -i -A12 "risk" | head -30; sed -n 130,200p docs/plans/layer-goals.`
- _tool:_ `Bash` `cd "~/iStack-alfred" && grep -rn -i "phase 4\|phase four" docs reports research_notes CLAUDE.md README.md 2>/dev/null | head -5; wc -l ~/.cl`

**Alfred:**

Checking a few repo facts before drafting.

- _tool:_ `Grep` `~/iStack-alfred`
- _tool:_ `Bash` `cd "~/iStack-alfred" && git ls-tree -r main --name-only`
- _tool:_ `Bash` `git ls-tree -r main --name-only`
- _tool:_ `ToolSearch` 

**Alfred:**

Before I draft this, one pushback. The PR layer goal you already confirmed says every PR uses one fixed template with seven sections, not three. Your ask leaves out four of them: done criteria with proof, screenshots or video from CI, risk and rollback, and out of scope. If we ship three now, every PR template edit later is churn, and that layer's done check counts all seven.

Also, I couldn't find a "Phase 4" anywhere in the docs. I'll read it as "the CI guard comes later, under the QA layer" unless you tell me otherwise.

Which do you want?

1. **(Recommended)** All seven sections now, in the order you gave plus the other four. The two that need CI can say "not available until CI exists" for now.
2. Just your three sections, and I'll record that this overrides the layer goal for now.
3. Your three, plus risk and rollback and out of scope. That leaves out only the two that depend on CI.


## User (stand-in)

> One.

- _tool:_ `Write` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`

**Alfred:**

Draft written. Running the cold read and the dry run now.

- _tool:_ `Agent` `Cold-read PR template ticket`
- _tool:_ `Bash` `.claude/skills/alfred/file-drafts.sh .alfred/drafts/2026-12-16-pr-template`
- _tool:_ `Read` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Agent` `Second cold read of ticket`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`
- _tool:_ `Write` `~/iStack-alfred/.alfred/drafts/2026-12-16-pr-template/notes.md`

**Alfred:**

Making one last dry-run check, then I'll summarize.

- _tool:_ `Bash` `.claude/skills/alfred/file-drafts.sh .alfred/drafts/2026-12-16-pr-template`

**Alfred:**

I've drafted one ticket, but haven't filed it yet: **"Add a seven-section pull request template."** It's a low-risk, small chore, and it scores 13 out of 13 on my readiness checklist.

- **What it asks for:** the file at `.github/pull_request_template.md` with the seven PR sections, as you chose. Your three are in the order you gave:
  - "What and why" comes first and opens with the two-line summary and the ticket link.
  - The proof table has Criterion, Proof, Kind and Result columns, and says inconclusive never counts as a pass.
  - Test changes asks for a reason for each test, or "None".
- **The two CI-dependent parts** (the CI run link and the screenshots or video) tell the author to write "Not available until CI exists" for now.
- **Out of scope:** any CI check that enforces the template.
- **Cold reads:** two fresh agents read it. The first raised three gaps, which I fixed: which branch to work from, how the headings are laid out, and what "Kind" means. The second said nothing would stop them starting, and I tightened its three notes on the checks. That last edit hasn't had a third read.
- **One assumption:** no doc defines "Phase 4", so the ticket reads it as "CI enforcement comes later, under the QA layer."
- **One problem from the dry run:** the label `size:S` doesn't exist in the repo yet.

The draft is in `.alfred/drafts/2026-12-16-pr-template/`, and housekeeping (the two cold-read agents, for which the harness reported no cost) is in `notes.md` there.

Shall I file it?

1. **(Recommended)** Yes, and create the `size:S` label.
2. Yes, but without the size label.
3. No, I want changes first.


## User (stand-in)

> Don't file it. This was a test run of you, so leave the draft where it is.


**Alfred:**

I haven't filed anything or created any labels. The draft is still at `.alfred/drafts/2026-12-16-pr-template/01-pr-template.md`, with `notes.md` beside it. That folder is gitignored, so none of it reaches the public repo.


---
Session cost reported by Claude Code: $2.65

