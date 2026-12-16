# iStack

A personal software factory: a voice/text front door (Alfred) aligns with me, turns intent into scoped tickets,
routes them to the best-fit coding agent, and brings back PRs with proof I review. Stack not chosen yet.

## Stack
- <language, framework, key libraries>

## Commands
- Install: `<command>`
- Run: `<command>`
- Test: `<command>`
- Fast tests: `<command>`. Once `FAST_TEST_CMD` in `.claude/hooks/fast-tests.sh` is set to this,
  they run when the implementer (or a specialist listed in `GATED_AGENTS`) finishes.
- E2E tests: `<command>`
- Lint/format: `<command>`

## Conventions
- <naming, file layout, patterns to follow or avoid>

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
- <YYYY-MM-DD: gotcha or decision, and why. Point to the file it concerns.>
