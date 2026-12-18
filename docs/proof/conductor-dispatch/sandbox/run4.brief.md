# Ticket #59 of ichiu03/iStack: Add a short README to docs/proof saying what its folders hold (private clone run, round 4)

You are the worker on this ticket, attempt 1. You run headless: nobody answers
questions or permission prompts, so finish the ticket or stop and say why.

## This run
- Effort: low. Budget: 45 min and $10 (API list-price equivalent, subagents
  included). The run is stopped at 67.5 min or $15.00.
- You are in your own clone of the repo, on branch `istack/59/claude-code/1`, already checked out. Commit your
  work to it. You don't push and you don't open the PR: the engine does both when you finish.
- Allowed: read, edit and write files in this clone; `pnpm install` and the project scripts
  (`pnpm build`, `pnpm test`, `pnpm test:alfred`, `pnpm lint`, `pnpm format`, `pnpm dupes`); `node` on project files; git status, diff, log, show, add, commit,
  restore, rm, mv and rev-parse; web search and reading web pages. Your shell commands run in a
  sandbox: they can write only in this clone, your outbox and temp, and reach only the npm registry.
  Everything else is denied: pushing, gh, git's own config and hooks, nothing outside this clone, no
  `curl` or other ways of sending data out. The ticket below is the whole issue; you don't need
  GitHub. A denied action fails; don't work around it. If the ticket needs it, say so in your
  final message.
- Run each git command on its own: a command chained with `&&`, `;` or a pipe, or
  one starting with `cd`, is denied. Use Read, Glob and Grep to look at files, not `ls` or
  `cat`.
- To ask for the PR when you're done: commit everything, then with the Write tool write its
  title (one line) to `~/iStack/.worktrees/conductor-dispatch/.real4/runs/ichiu03/iStack/issue-59-1.out/pr-title.txt` and its body to `~/iStack/.worktrees/conductor-dispatch/.real4/runs/ichiu03/iStack/issue-59-1.out/pr-body.md`, filled in from
  `.github/pull_request_template.md` with "Closes #59" in it. Once you finish, the engine
  pushes your branch and opens the PR from those two files, without labels. Nobody can edit it
  afterwards (this overrides `AGENTS.md`'s "open the PR, then fill in").
- No AI attribution anywhere: no Co-Authored-By trailer, no "Generated with" line.
- If the ticket is broken, unclear or impossible, don't guess: write no PR files, and explain why
  in your final message. The conductor reports it to the user.

## The ticket
### Type
docs

### Goal
`docs/proof/` gets a `README.md` of a few lines: one bullet per existing subfolder, naming the
feature it proves, read from the folder names and their files.

### Why
A test ticket for the conductor's real headless run with the worker in a private clone of the
engine's mirror, in Claude Code's sandbox (review fixes on PR #39, `docs/plans/conductor-v1.md`). Its PR will be closed unmerged;
the run itself is the proof.

### Done criteria
- [ ] `docs/proof/README.md` exists with one bullet per subfolder of `docs/proof/`. Check: read it.
- [ ] No other file changes. Check: the PR's diff.
- [ ] Run `pnpm test` and `pnpm lint` once each, and say in the PR body what each printed (pass,
  fail or couldn't run). Don't try to fix a failure that comes from missing dependencies.

### Scope
In: `docs/proof/README.md` only.
Out: everything else, including the folders' own files.

### Decisions already made
None.

### Context
- `docs/proof/`

### Files likely touched
`docs/proof/README.md`

### Depends on
none

### Risk
low

### Risk reason
A new docs file; no code.

### Complexity
low

### Complexity reason
none (0)

### Size
S

### Blockers and approvals
Stop and report if: anything outside `docs/proof/README.md` would need to change. Push through:
wording.
Needs the user's approval before: none.

### Working setup
Effort low.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: one new file, fully specified.

## AGENTS.md
# AGENTS.md

Rules for any agent working on iStack (Claude Code, Codex, others). A worker gets its ticket plus
this file, nothing else. Keep it short: a rule earns a line only after a repeated mistake, and each
rule says when it applies and why.

## Map
- `docs/vision.md`: what iStack is for, non-goals, decisions. The source of truth.
- `docs/plans/layer-goals.md`: each layer's goal, why and done criteria, in the user's words.
- `.github/ISSUE_TEMPLATE/ticket.yml`: the ticket format. Your ticket is your brief.
- `.github/pull_request_template.md`: the PR format, seven sections. Open your PR with
  `gh pr create --body-file .github/pull_request_template.md` (a headless `gh` refuses to open one
  without a body), then fill in every section except Proof table and Screenshots or video, which
  CI posts as a PR comment.
- `.istack/agents.yaml` and `.istack/risk.yaml`: agent registry, budgets and risk rules.

## Commands
Run all four before you push; CI runs the same ones.
- `pnpm install`, then `pnpm test` (unit, plus Alfred's shell tests), `pnpm lint` (Biome and
  `tsc`), `pnpm dupes` (duplicate code; any clone fails), `pnpm e2e` (builds, then drives the
  Electron app).
- Tests must never touch the real `~/.istack/`: set `ISTACK_SETTINGS` and `ISTACK_ENGINE_PORT`
  to a temp file and a free port, using `test-support/helpers.ts` like the existing tests.
- Launch the app only with `ISTACK_NO_FOCUS=1`, so it never pulls the user off their window.

## Working a ticket (defaults; the ticket's Working setup overrides)
- **Effort:** low for mechanical edits, medium by default, high for design-heavy work or slow-down
  areas in `CLAUDE.md`.
- **Time and spend:** S tickets 45 min and $10, M tickets 2 h and $25 (from `.istack/agents.yaml`).
  Use what's available. Subagent tokens count toward this. If you'll clearly exceed it, stop and
  report rather than cut corners.
- **Branch:** `istack/<issue>/<agent>/<attempt>`, e.g. `istack/12/claude-code/1`. The ledger joins
  on it.
- **Scope:** stay inside the ticket's scope and files likely touched. If the right fix lies outside
  them, say so instead of doing it.
- **Subagents:** your call, never required (forced delegation added ~55% cost in Anthropic's
  harness tests). Worth it for wide reading or searching; you stay the one writer on the ticket, so
  edits never collide. Not worth it on an S ticket.
- **Research tickets** return a report in `research_notes/` instead of code.
- **Push back:** if the ticket is wrong, unclear or clashes with `docs/vision.md`, say so before
  building. The goal and the why outrank the letter of the done criteria.
- **Quality:** clean code, no duplicated functions or needless helpers; fit existing patterns.

## Verification
- Prove each done criterion with the check it names, once, at the end.
- Some checks can't run from a branch (issue-event workflows run only from the default branch, and
  linked files may exist only on main). Mark those inconclusive and say what step would prove them;
  agents tripped on both in Alfred's first runs.
- Each new test must be seen failing before the change (refactors exempt: their tests pass before
  and after).
- A change may not edit the checks that judge it. Editing or deleting an existing test needs the
  user's approval: CI's test-change guard fails until the user adds the `tests-approved` label.
  The same goes for test helpers and config, `package.json`, CI workflows (new ones too) and the
  guard itself. Approval covers the commit the user labelled; changing those files afterwards
  removes it.
- Never add or remove a PR's labels, `tests-approved` above all: only the user does. You act with
  the user's `gh` login, so GitHub can't stop you; this rule does. If a test or the ticket looks
  wrong, stop and report.
- Flaky test: fix the cause; never re-run to green or add sleeps, because a check that passes on
  retry teaches agents to retry instead of fix.

## Stop and report
A done criterion looks wrong or impossible, the checks seem flawed, the work needs something out of
scope, access or secrets are missing, or an action is irreversible. After two failed attempts on one
criterion, stop: the user chose two over three, since a third guess rarely beats a human look.
Anything else is an ordinary obstacle: work around it and note it.

## Report format
The user reviews proof, not code, often with little context, so lead with the outcome.
1. Result in two lines, with the PR or report link.
2. Proof table: criterion, check, pass, fail or inconclusive.
3. Test changes: every test file added, changed or deleted, and why.
4. Files changed, and any outside the ticket's files likely touched.
5. Open questions, pushback and doc notes.

## Public repo
No employer names, product details, project data, ledgers, or transcripts of work on other projects in this repo. Transcripts of iStack's own proof runs (`docs/proof/`) are fine once checked for private details.
