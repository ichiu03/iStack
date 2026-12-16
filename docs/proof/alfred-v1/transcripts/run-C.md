# Run C

Headless Claude Code session in the iStack repo, Alfred skill loaded via `/alfred`. The user turns are typed by the building agent standing in for the user (marked **User (stand-in)**). Tool calls are listed by name and target; tool results are left out.


## User (stand-in)

> /alfred Next I want the readiness check to run on GitHub. When an issue is opened or edited, an Action scores it against the 13-item checklist, comments the score, and adds a ready or not-ready label. It should also sync the type, risk, tier and driver labels from the form fields. And when an issue closes, it should post the retro comment template from the build plan so I remember to fill it in.

- _tool:_ `Bash` `cd "~/iStack-alfred" && ls -a .claude/skills/alfred docs docs/plans .github .github/* 2>&1 | head -50; git remote -v | head -2; gh repo view`
- _tool:_ `Bash` `cd "~/iStack-alfred" && ls -a .claude/skills/alfred docs docs/plans; ls -a; ls .github 2>&1; wc -l .claude/skills/alfred/* docs/*.md docs/pl`
- _tool:_ `Bash` `cd "~/iStack-alfred" && cat .claude/skills/alfred/readiness-checklist.md .claude/skills/alfred/ticket-schema.md docs/vision.md`
- _tool:_ `Bash` `cd "~/iStack-alfred" && cat docs/plans/layer-goals.md docs/architecture.md .claude/skills/alfred/file-drafts.sh; ls reports research_notes .`
- _tool:_ `Bash` `cd "~/iStack-alfred" && git branch -a | head; git worktree list; git log --all --oneline | head -20; grep -rniE "retro|driver|tier" --includ`
- _tool:_ `Bash` `cd "~/iStack" && git status --short | head; ls docs/plans .github 2>&1 | head; grep -rliE "retro" --include=*.md . 2>/dev/null | grep -v res`

**Alfred:**

I'm looking for the build plan and issue form you mentioned. I haven't found either yet.

- _tool:_ `Bash` `ls "~/iStack/docs/plans" "~/iStack/.github" 2>&1 | head; grep -rliE "retro" "~/iStack" --include=*.md 2>/dev/null | grep -v research_notes |`
- _tool:_ `Bash` `gh label list --limit 100 | head -40; gh issue list --state all --limit 10; gh api repos/ichiu03/iStack/contents/.github 2>&1 | head -3`
- _tool:_ `Glob` `~/iStack`
- _tool:_ `Bash` `gh label list --limit 100`
- _tool:_ `Bash` `gh issue list --state all --limit 10`
- _tool:_ `Bash` `gh api repos/ichiu03/iStack/branches --jq '.[].name'`
- _tool:_ `Bash` `git ls-remote --heads origin`
- _tool:_ `ToolSearch` 

**Alfred:**

Where are the issue form and the build plan?

1. **(Recommended)** Another session or branch is building them. Tell me the branch or path and I'll read them before drafting anything.
2. They don't exist yet. I'll make the issue form its own ticket first and block this work on it, and you'll tell me the retro template out loud.
3. Skip the form for now. The Action reads labels from the issue body's `###` headings in the current ticket schema, and I'll draft a retro template you can correct.

Once that's settled, there's one more point to raise. A GitHub Action can't really judge most of the 13 items. For example, it can't tell whether a goal is an outcome or whether a cold reader would need to ask anything. It can only check that the sections are there and filled in. The alternative is running a model in CI, which needs an API key and costs money. I'll ask which you prefer next.


## User (stand-in)

> The build plan is docs/plans/istack-build.md in the main checkout at ~/iStack. Another session wrote it and it isn't committed yet. Nobody has built the issue form yet; the planning session owns .github/ISSUE_TEMPLATE.

- _tool:_ `Read` `~/iStack/docs/plans/istack-build.md`

**Alfred:**

I've read the build plan. Three things in it shape these tickets:

- **There's no retro template as such.** The plan only lists what a retro records: attempts, your minutes, clean merge yes or no, and which field was wrong or missing. I'll turn that into the template and write it out in the ticket, because the plan isn't committed and a ticket can't link to it.
- **The plan says items 6, 10, 12 and 13 live in `AGENTS.md`.** So the Action should count those as met when `AGENTS.md` holds them, rather than checking every ticket for them.
- **I'll split the request into two tickets.** One is readiness plus label sync, blocked on the issue form, since it has to read the form's fields. The other is the retro comment on close, which doesn't need the form and can start now.

Now the pushback I mentioned. Most of the 13 items need judgment, such as whether the goal is an outcome or whether the rules carry their reasons. A script can only check that each section is there and filled in. A "ready" label from that alone would claim more than it proves.

How should the Action score readiness?

1. **(Recommended)** A script checks the structure only: each item's section is present and filled in, with the `AGENTS.md` items counted when `AGENTS.md` holds them. The comment says plainly that it checks structure, and Alfred's cold read stays the judgment step. It's free, predictable and has no secrets.
2. A model in CI, such as Claude Code's GitHub Action with an API key secret, judges all 13 items. This is closer to a real score, but it costs a little per issue edit and needs a secret you'd approve.
3. Both: the script runs first, and the model runs only when the structure passes.


## User (stand-in)

> One.

- _tool:_ `Write` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Write` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`

**Alfred:**

Both drafts are written. Next I'm running the cold reads on both, plus the filing dry run.

- _tool:_ `Agent` `Cold read ticket 01`
- _tool:_ `Agent` `Cold read ticket 02`
- _tool:_ `Bash` `cd "~/iStack-alfred" && .claude/skills/alfred/file-drafts.sh .alfred/drafts/2026-12-16-readiness-action 2>&1 | tail -5`

**Alfred:**

The dry run found one problem: the repo has no `size:` labels, and the ticket schema derives one for every ticket. The schema also doesn't derive `tier:` or `driver:` labels yet, even though they exist on GitHub. I'll raise both once the cold reads come back.

- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Bash` `cd "~/iStack-alfred" && git ls-tree -r --name-only origin/main | grep -E "layer-goals|readiness-checklist|ticket-schema"; git log -1 --oneli`
- _tool:_ `Bash` `git ls-tree -r --name-only main`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`

**Alfred:**

The cold reads are back, and I've fixed most of what they raised in the drafts:

- **Who counts:** only you and collaborators get scored. The repo is public, and a stranger shouldn't be able to make a ticket ready.
- **Item mapping:** I've set a default mapping for checklist items that have no form section of their own.
- **Live checks:** the worker's run ends at the PR, and your session runs the live checks after you merge.
- **One new blocker:** the readiness ticket also needs this `alfred-v1` branch merged first, since the checklist it links to only lives here.

One question is yours. You asked to sync type, risk, tier and driver. But the ticket format you confirmed routes on type, risk and **size**, and GitHub has no size labels yet.

Which labels should the Action sync?

1. **(Recommended)** All five: type, risk, size, tier and driver. Filing would create `size:S` and `size:M`, and I'd add tier and driver to Alfred's ticket schema so they stay in step.
2. Only the four you named. Size stays as text in the ticket, and I'd drop it from the schema's labels.
3. Only the four you named for now, with size labels added later, once the conductor needs them.


## User (stand-in)

> Your call.

- _tool:_ `Bash` `cd "~/iStack-alfred" && grep -n "Label sections\|Tier\|Driver\|### Risk" .claude/skills/alfred/test-file-drafts.sh | head`
- _tool:_ `Bash` `cd "~/iStack-alfred" && sed -n 25,35p .claude/skills/alfred/test-file-drafts.sh; sed -n 60,78p .claude/skills/alfred/test-file-drafts.sh; ba`
- _tool:_ `Read` `~/iStack-alfred/.claude/skills/alfred/test-file-drafts.sh`
- _tool:_ `Bash` `bash "~/iStack-alfred/.claude/skills/alfred/test-file-drafts.sh" 2>&1 | tail -3`
- _tool:_ `Edit` `~/iStack-alfred/.claude/skills/alfred/ticket-schema.md`
- _tool:_ `Edit` `~/iStack-alfred/.claude/skills/alfred/ticket-schema.md`
- _tool:_ `Edit` `~/iStack-alfred/.claude/skills/alfred/ticket-schema.md`
- _tool:_ `Edit` `~/iStack-alfred/.claude/skills/alfred/test-file-drafts.sh`
- _tool:_ `Edit` `~/iStack-alfred/.claude/skills/alfred/test-file-drafts.sh`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`

**Alfred:**

I wasn't allowed to edit Alfred's schema files, so I'll leave them alone and mention it at the end. Next is a second cold read of both changed tickets.

- _tool:_ `Agent` `Second cold read, ticket 01`
- _tool:_ `Agent` `Second cold read, ticket 02`

**Alfred:**

Both second-round cold reads are still running. I'll report back when they finish.

- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Grep` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`
- _tool:_ `Bash` `cd "~/iStack-alfred" && .claude/skills/alfred/file-drafts.sh .alfred/drafts/2026-12-16-readiness-action 2>&1 | tail -4`
- _tool:_ `Bash` `gh label list --search size`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/01-readiness-label-sync.md`
- _tool:_ `Edit` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/02-retro-comment-on-close.md`
- _tool:_ `Write` `~/iStack-alfred/.alfred/drafts/2026-12-16-readiness-action/notes.md`

**Alfred:**

I've drafted two tickets. Both score 13/13, and the filing dry run passes. Nothing is filed yet.

1. **Readiness check and label sync** (medium risk, size M, standard review). On open or edit, the Action checks structure only, comments the score, and sets `status:ready` or `status:needs-info`. It syncs the type, risk, size, tier and driver labels from the form. It's blocked until the issue form exists and this `alfred-v1` branch is merged.
2. **Retro comment on close** (low risk, size S, light review). When a ticket is closed as completed, it posts a four-line retro template: attempts, your minutes, clean merge, and which field was wrong or missing. It can start now.

**How the cold reads went:** I ran two rounds on each ticket, and every question is now fixed in the tickets. The last three questions on ticket 1 I settled myself rather than running a third read:
- An `AGENTS.md` default only counts if the file actually states it.
- A form value with no matching label means not ready.
- Only you and collaborators get scored or retros, since the repo is public.

**What you asked for vs what I did:**
- I added size to the synced labels, since you handed that call to me.
- Live tests can only run after you merge, so your session runs them, not the worker.

**What I couldn't do:** I wasn't allowed to edit Alfred's schema file to add tier and driver. So the filing script won't set those two labels, and I'll add them by hand after filing. The schema change is still open. Your two question rounds and the cold-read costs are in `.alfred/drafts/2026-12-16-readiness-action/notes.md`.

Shall I file them?

1. **(Recommended)** Yes. File both, then add the tier and driver labels.
2. File only the retro ticket now, and hold the readiness one until the form lands.
3. No, I want changes first.


---
Session cost reported by Claude Code: $5.13

