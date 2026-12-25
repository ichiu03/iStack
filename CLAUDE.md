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
  `pnpm engine` (from the TypeScript sources, so the app replaces it: another build).
  Agents launching the app set `ISTACK_NO_FOCUS=1` (the e2e tests always do): it never takes the
  user's focus, and on a Mac its window is never on screen. Leave it out only for a window the user
  will use, as try-it's last step does.
- Test: `pnpm test` (Alfred's shell tests, then Vitest). Alfred's alone: `pnpm test:alfred`, which
  runs `.claude/skills/alfred/test-*.sh` (bash, against a fake `gh` and a temp settings file).
- Fast tests: `pnpm test`. Set as `FAST_TEST_CMD` in `.claude/hooks/fast-tests.sh`, so they run
  when the implementer (or a specialist listed in `GATED_AGENTS`) finishes.
- E2E tests: `pnpm e2e` (builds first; on Linux without a display, `xvfb-run pnpm e2e`)
- Lint/format: `pnpm lint` (Biome and `tsc`); `pnpm format` fixes formatting
- Duplicate check: `pnpm dupes`
- Ledger (`~/.istack/ledger.jsonl`, or `ISTACK_LEDGER`): conductor runs write their own row. For
  other PRs, `pnpm ledger record --pr <n> [--review-minutes <n>]`; for a session launched outside
  its worktree, add `--transcript <session.jsonl>` and `--from`/`--to` (ISO times) to pick the
  PR's part of it. `pnpm ledger mark --pr <n> --outcome <merged|closed|reverted>` records a later
  outcome. `pnpm ledger report --window <7d|30d|all>`.
- Reviewer: `pnpm review --pr <n> [--adapter fake|claude] [--post]` prints a PR's review; only
  `--post` comments on the PR (`docs/architecture.md`, "Reviewer"). The conductor reviews in-review
  tickets by itself only while `review.enabled` is true in `.istack/agents.yaml`.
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
- **Mistakes:** `docs/mistakes.md` logs them, so a repeat shows and earns a check. Go as high on
  this ladder as fits: the code itself (its design and types), a lint rule or a hook, a test. Words last.
- **Agents:** project specialists live in `.claude/agents/` (none yet; its README says how to add
  one). Global ones (reviewer, tester, implementer) fill the gaps. Coding agents the conductor
  routes to are different: see "Adding an agent" below.

## Slow-down areas (in addition to the global list)
- <areas where agents tend to go wrong in this codebase, or that need my sign-off>

## Gotchas and decisions
The orchestrator folds agents' doc notes in here at the end of each phase. Keep it short; where
`docs/architecture.md` has the detail, point there.
- **pnpm:** not on PATH here and corepack is broken, so run `npx pnpm@12.29.0 <script>` (the
  version `packageManager` pins).
- **Orchestrator worktrees** (sessions the main session starts, not conductor workers) live in
  `.worktrees/<slug>` inside the main checkout (gitignored), never as sibling folders; start the
  session inside it so transcripts carry the right `gitBranch`. Remove the worktree and its local
  branch once its PR merges.
- **Conductor workers** (architecture, "Runs"): each run gets a private `--no-local` clone of the
  engine's mirror (`~/.istack/mirrors`), never a worktree, and the engine runs git only from the
  mirror, never in the clone.
  - The secret scan reads every object a push adds, never a diff.
  - A variable a worker needs goes in `WORKER_VARIABLES` or `runEnv`; its environment is an
    allowlist.
  - `CLAUDE_CODE_TMPDIR` must be short, or Claude Code puts sandboxed commands back in the shared
    `/tmp/claude-<uid>`.
  - The engine pre-installs packages before the worker starts; never widen the sandbox for pnpm's
    file locks.
  - `--restricted` ignores the user's settings, so `--settings` must set `attribution`. Bash rules
    split on newlines, `&&`, `;` and pipes: one command per call. A `dontAsk` denial is named only
    in the result's `permission_denials`.
- **Adding an agent:** it needs an adapter in `engine/src/conductor/workers.ts` plus a registry
  entry in `.istack/agents.yaml` with `strengths:` and a rule that sends it work (or
  `fallback_only: true`). `pnpm conductor check` enforces this.
- **Shell locks and temp folders:** CI's Ubuntu uses uutils coreutils, whose `mkdir` can report
  success to two racing callers, so never use `mkdir` as a lock; use an O_EXCL create (noclobber
  in bash). On macOS bare `mktemp` ignores `TMPDIR`; give it an explicit template
  (`"${TMPDIR:-/tmp}/x.XXXXXX"`).
- **Fakes:** a fake that rewrites an outbox file writes a temp file and renames it into place, or a
  reader can see it half-written (the T10 flake, #88).
- **`ensureEngine`:** the app's `spawn` must return the real child pid: the app trusts only the
  engine with that pid and stops it on failure.
- **e2e ports:** `freePort` (`test-support/helpers.ts`) picks from 20000–32767, clear of the
  engine's default and the OS's ephemeral range.
- **Timing tests:** local timing tests are unreliable under heavy load; CI is the judge. Don't
  pad them with sleeps.
- **Benchmark** (architecture, "Benchmark runs"): `sandbox-exec` needs metadata reads on the
  parent folders of what it allows; pnpm 12 takes its locks in
  `/tmp/pnpm-store-operation-locks-<uid>`; a clean `CLAUDE_CONFIG_DIR` needs
  `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`).
- **Packaged app:** the engine is spawned with `ELECTRON_RUN_AS_NODE=1` from inside `app.asar`;
  never turn off Electron's RunAsNode fuse. The engine imports only `node:` built-ins, so a
  runtime dependency, or any repo file the engine reads at run time (like `.istack/agents.yaml`
  and `prices.yaml`), must go in electron-builder's `files` list.
- **Test-change guard** (details and the status-spoofing gap: architecture, Features): the `test-guard` status fails a PR
  that modifies, renames or deletes an existing test or a check that judges tests, until the user
  adds `tests-approved`; approval is tied to the head they labelled. Agents never add or remove
  labels; they list test changes in the PR's Test changes section. The guard runs on
  `workflow_run` from `main` with a write token, so it must never check out or run PR code
  (`pull_request_target` is restricted on public repos: run 50077247395).
