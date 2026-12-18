# iStack

A personal software factory: a voice/text front door (Alfred) aligns with me, turns intent into scoped tickets,
routes them to the best-fit coding agent, and brings back PRs with proof I review.

## Stack
- TypeScript on Node 26 (`.node-version`), ESM, pnpm 12 (`packageManager` in `package.json`).
- Engine: plain `node:http` on 127.0.0.1, no framework. App: Electron 45, no UI framework.
- Checks: Vitest (unit), Playwright's Electron support (e2e), Biome (lint, format, complexity
  limit), `tsc` (types), jscpd (duplicate code, zero tolerance). CI: GitHub Actions
  (`.github/workflows/ci.yml`; `test-guard.yml` and its trigger are the test-change guard).

## Commands
- Install: `pnpm install`
- Run: `pnpm start` (builds, opens the app, which starts the engine if needed); engine alone:
  `pnpm engine` (from the TypeScript sources, so the app replaces it: another build). Agents launching the app set `ISTACK_NO_FOCUS=1` so it never takes the user's
  focus (the e2e tests always do).
- Test: `pnpm test` (Alfred's shell tests, then Vitest). Alfred's alone: `pnpm test:alfred`, which
  runs `.claude/skills/alfred/test-*.sh` (bash, against a fake `gh` and a temp settings file).
- Fast tests: `pnpm test`. Set as `FAST_TEST_CMD` in `.claude/hooks/fast-tests.sh`, so they run
  when the implementer (or a specialist listed in `GATED_AGENTS`) finishes.
- E2E tests: `pnpm e2e` (builds first; on Linux without a display, `xvfb-run pnpm e2e`)
- Lint/format: `pnpm lint` (Biome and `tsc`); `pnpm format` fixes formatting
- Duplicate check: `pnpm dupes`
- Ledger (`~/.istack/ledger.jsonl`, or `ISTACK_LEDGER`): after each PR, `pnpm ledger record --pr <n>
  [--review-minutes <n>]`; while workers start outside their worktree, add `--transcript <session.jsonl>`
  and `--from`/`--to` (ISO times) to pick the PR's part of the session. `pnpm ledger mark --pr <n>
  --outcome <merged|closed|reverted>` records a later outcome. `pnpm ledger report --window <7d|30d|all>`.
- Reviewer: `pnpm review --pr <n> [--adapter fake|claude] [--post]` prints a PR's review; only
  `--post` comments on the PR (`docs/architecture.md`, "Reviewer").
- Mac app: `pnpm package` builds `out/mac-arm64/iStack.app` (Apple silicon, ad-hoc signed, no
  Developer ID) with electron-builder. `pnpm e2e:mac` packages it and runs the e2e suite against
  it (`ISTACK_APP` names the `.app` to test). Mac only; CI doesn't build it.

## Conventions
- Relative imports carry the `.ts` extension and code uses only erasable TypeScript (no enums,
  namespaces or parameter properties), so `node` runs the engine's sources directly; `tsc`
  enforces both.
- The engine's HTTP contract lives in `engine/src/api.ts`; change it there first.

## Context
- **Vision:** `docs/vision.md`. Every brief links to it. Only the orchestrator edits it, with my
  approval.
- **Architecture:** `docs/architecture.md` holds the codemap, the feature map and the invariants.
  Read it before working in an unfamiliar area.
- **Plans:** big work gets a plan file in `docs/plans/`; see its README.
- **Agents:** project specialists live in `.claude/agents/`. Global ones (reviewer, tester,
  implementer) fill the gaps.

## Slow-down areas (in addition to the global list)
- <areas where agents tend to go wrong in this codebase, or that need my sign-off>

## Gotchas and decisions
The orchestrator folds agents' doc notes in here at the end of each phase. Keep it short.
- 2026-12-16: worker worktrees live in `.worktrees/<ticket-slug>` inside the main checkout
  (gitignored), never as sibling folders in the home folder. The orchestrator creates the worktree
  and starts the worker session inside it, so transcripts carry the right `gitBranch` for the
  ledger. Remove a worktree and its local branch once its PR merges.
- 2026-12-16: the packaged app spawns its engine with `ELECTRON_RUN_AS_NODE=1` from inside
  `app.asar` (`app/src/main.ts`). Never turn off Electron's RunAsNode fuse (`electronFuses`
  in `package.json`), or the packaged engine won't start. The engine imports only `node:`
  built-ins, so the bundle carries no `node_modules`; adding a runtime dependency to the
  engine means adding it to electron-builder's `files` list. `.istack/agents.yaml` is in that list
  too, because the engine reads it at run time; any other repo file the engine reads at run time
  must be added there as well, or the packaged app won't find it.
- 2026-12-17: the test-change guard (`test-guard` commit status) fails any PR that
  modifies, renames or deletes an existing test, or a check that judges the tests, until it has the
  `tests-approved` label. Approval is tied to the head the PR had when a person last added the
  label, worked out afresh each run from label events and trigger runs (never from the bot's
  comment, which any workflow can fake); protected changes after that commit remove the label.
  One status per head, failing if any open PR on that head fails. The user owns
  that label: agents never add or remove labels, and list their test changes in the PR's Test
  changes section instead. Adding a test needs no label; adding a workflow does. The guard runs on
  `workflow_run` from the default branch with a write token, so it must never check out, install
  or run PR code. It isn't on `pull_request_target`: GitHub restricts that trigger on public repos
  by default (our run 50077247395 ended in `startup_failure` saying so; see
  https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target).
  A ruleset matches `test-guard` by name, so the user's own `gh` login (or an agent using it) can
  post a passing one with `gh api .../statuses/<sha>`; pin the ruleset check's source to GitHub
  Actions to block that. A workflow with `statuses: write` (a same-repo PR can add one) can still
  post one, so the guard is only as strong as the review of workflow changes. A GitHub App key, if
  one is added later, goes in an environment limited to `main`, not a repo secret.
- 2026-12-17: conductor workers (`engine/src/conductor/`, details in `docs/architecture.md`,
  "Runs"). `--restricted` ignores the user's settings, so `--settings` must set `attribution`
  or the worker adds a Co-Authored-By trailer. Bash rules split commands on newlines, `&&`, `;`
  and pipes, so workers get one command per call and write text to files. In `dontAsk` mode a
  denial's message never names the command; take it from the result's `permission_denials`.
  Workers run only in Claude Code's Bash sandbox, with no gh and no excluded commands. Each run
  gets a private clone (`isolation.ts`) of the engine's own bare mirror (`~/.istack/mirrors`),
  never a worktree of the user's checkout: Claude Code opens a worktree's common `.git` to
  sandboxed commands, so a worker could forge objects `main` reads. Clone with `--no-local`
  (a local clone hardlinks objects). The engine, not the worker, pushes and opens PRs: one
  hardened fetch of the run's branch into the mirror, run from the mirror (never git in the
  clone, whose config and hooks the worker could write), then checks, a secret scan and the
  push from the mirror; `upload-pack --strict` follows a gitfile, so `harvest` checks `.git` is
  still the folder it made. Claude Code adds `Edit` allow rules to the sandbox's writable paths,
  so the allow rules name folders (never `Edit(*)`). `pnpm install` doesn't work in the sandbox
  (pnpm's file locks are denied). `pnpm start` or a rebuild that replaces the engine mid-run
  stops every run (recorded `orphaned` before the old engine exits, not counted). The worker's
  environment is an allowlist (`workerEnv`); a new variable a worker needs goes in
  `WORKER_VARIABLES` or `runEnv`. `CLAUDE_CODE_TMPDIR` must be a short path, or Claude Code
  puts sandboxed commands' TMPDIR back in the shared `/tmp/claude-<uid>`. The secret scan reads
  every object a push adds, never a diff (the push sends every commit).
