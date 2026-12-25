# AGENTS.md

Rules for any agent working on iStack (Claude Code, Codex, others). A worker gets its ticket plus
this file, nothing else. In a conductor run, the brief's "This run" section overrides this file:
the engine has already installed the packages, and it pushes and opens the PR from your outbox. Keep it short: a rule earns a line only after a repeated mistake, and each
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
- `pnpm install` (not in a conductor run), then `pnpm test` (unit, plus Alfred's shell tests), `pnpm lint` (Biome and
  `tsc`), `pnpm dupes` (duplicate code; any clone fails), `pnpm e2e` (builds, then drives the
  Electron app).
- Tests must never touch the real `~/.istack/`: set `ISTACK_SETTINGS`, `ISTACK_DB` and
  `ISTACK_LEDGER` to temp files and `ISTACK_ENGINE_PORT` to a free port, using
  `test-support/helpers.ts` like the existing tests. Tests that run workers also set
  `CLAUDE_CONFIG_DIR` to a temp folder and put the fake `claude` first on PATH
  (`test-support/worker-fake.ts`), so they never launch real Claude Code.
- Launch the app only with `ISTACK_NO_FOCUS=1`, so it never pulls the user off their window.

## Working a ticket (defaults; what the ticket says comes first)
- **Effort:** low for mechanical edits, medium by default, high for design-heavy work or slow-down
  areas in `CLAUDE.md`.
- **Time and spend:** S tickets 45 min and $10, M tickets 2 h and $25 (from `.istack/agents.yaml`).
  Use what's available. Subagent tokens count toward this. If you'll clearly exceed it, stop and
  report rather than cut corners.
- **Branch:** `istack/<issue>/<agent>/<attempt>`, e.g. `istack/12/claude-code/1`. The ledger joins
  on it.
- **Scope:** do what the ticket's goal and done criteria need, and leave alone what it puts out of
  scope. If the right fix lies there, say so instead of doing it.
- **Subagents:** in a conductor run, hand code to helpers as pstack says and the brief limits. Elsewhere
  they are your call. Agents that share a clone write one at a time, so edits never collide.
- **Research tickets** (`type:research`; their done criteria name the report) return a report in
  `research_notes/` instead of code.
- **Push back:** if the ticket is wrong, unclear or clashes with `docs/vision.md`, say so before
  building. The done criteria locked at the user's yes: if one clashes with the goal, stop and report.
- **Quality:** clean code, no duplicated functions or needless helpers; fit existing patterns.

## Verification
- Prove each done criterion with the check it names, once, at the end.
- Some checks can't run from a branch (issue-event workflows run only from the default branch, and
  linked files may exist only on main). Mark those inconclusive and say what step would prove them;
  agents tripped on both in Alfred's first runs.
- Each new test must be seen failing before the change. CI's new-tests check runs it on the old code
  to see. When the PR's title or its ticket says refactor, or the PR changes only tests, their
  helpers and docs, new tests must instead pass on the old code and fail once the code they cover
  is broken. A test that is skipped, focused with `.only` or
  has no assertion proves nothing and fails the check; so does one that shares its full name with
  another in its file. When a test only crashes on the old code, or names code that
  is new, a check in it must also fail once the lines the PR wrote are broken. One it can't judge
  fails too (inconclusive is not a pass), and so does one it had no time left for, which it names. Try
  it on your commits with `node ci/new-tests/run.ts <base>`.
- A change may not edit the checks that judge it. Editing or deleting an existing test needs the
  user's approval: CI's test-change guard fails until the user adds the `tests-approved` label.
  The same goes for test helpers, test and lint settings (new ones too), `package.json`, anything in `.github/` (new files too), the guard
  itself, and the rules you work under: this file, `REVIEW.md`, `.istack/` `agents.yaml`,
  `risk.yaml` and `prices.yaml`, the checkers' rules (`engine/src/work-skills.ts`), the code that applies them
  (`engine/src/registry.ts`, `engine/src/lines.ts`, `engine/src/gh.ts` and the
  conductor's `dispatch.ts`, `merges.ts`, `latest.ts`, `clashes.ts`, `settled.ts`, `undo.ts`, `undo-git.ts`,
  `undo-words.ts`, `main-checks.ts`, `pr-waits.ts`, `named-tests.ts`, `okayed-tests.ts`, `check-lines.ts`,
  `switched-off.ts`, `switched-off-rows.ts`, `risk.ts`, `reviews.ts`, `review-judge.ts`,
  `review-rows.ts`, `verdict.ts`, `skill-edit.ts`, `proof-brief.ts`, `wanted-proof.ts`, `proof-desk.ts`,
  `prove-tool.ts`, `browser.ts`, `claude-worker.ts`, `secrets.ts`, `isolation.ts`, `group.ts` and `awake.ts`, and every
  `autopilot*.ts`, `piece*.ts`, `planted*.ts`, `evidence*.ts` and `cloud-*.ts`), the reviewer (`engine/src/review/`), what proves a
  change in a web app (`engine/src/prove/`), what takes a newer pstack (`engine/src/pstack/`) and the sandbox a pull request is tried in
  (`engine/src/try/lock.ts`) with what picks how tight it is (`engine/src/try/web-app.ts`). Adding any of these needs it as well: `CLAUDE.md`, `.mcp.json`, anything
  in `.claude/`; ignore files, `.gitattributes` and Biome or TypeScript settings, in any folder; pnpm's
  settings (`pnpm-workspace.yaml`, `.npmrc`, `.pnpmfile.cjs`); a script in `ci/` outside `ci/test/`;
  anything under a `node_modules/`; a path that isn't plain ASCII, or differs from a protected one only
  in case. So does a new line, in any file but Markdown, that can silence a check, wherever in it the
  words stand: `biome-ignore`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` or `jscpd:ignore`; one
  taken out that ended such a stretch (`biome-ignore-end`, `jscpd:ignore-end`); a link; and code added or
  moved to where a check passes over it: outside `engine/`, `app/`, `ci/`, `e2e/` and `test-support/`, in
  a folder git ignores or whose name begins with a dot, or in a file that isn't `.ts`, `.mts`, `.cts` or
  `.css`, or is of types alone (`.d.ts`), or has no ending. Approval covers the commit the user labelled;
  changing those files afterwards removes it, and so does any later commit where a link is among them.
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
4. Files changed, and why for any the ticket's goal doesn't explain.
5. Open questions, pushback and doc notes.

## Public repo
No employer names, product details, project data, ledgers, or transcripts of work on other projects in this repo. Transcripts of iStack's own proof runs (`docs/proof/`) are fine once checked for private details.
