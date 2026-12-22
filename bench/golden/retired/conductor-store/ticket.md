### Type
feature

### Goal
Open GitHub issues labelled `status:triage` appear in the conductor's SQLite ticket store, with
their number, title, type, risk, size, a conductor state and timestamps. Syncing runs from an
engine route and from `pnpm conductor sync`, and a ticket's state survives an engine restart.

### Why
Phase 1 of the conductor (`docs/plans/conductor-v1.md`, criterion 1). Ticket state must live in a
database, not in an agent's context (`docs/plans/layer-goals.md`, Layer 3), so later phases can
route, approve and run tickets from it.

### Done criteria
- [ ] Open `status:triage` issues land in a SQLite store built on Node's `node:sqlite` (no new
  dependency), under `~/.istack/` or an env override, never in the repo. Each ticket holds number,
  title, type, risk, size, conductor state and timestamps. Check: unit tests with a fake `gh`.
- [ ] Syncing again changes nothing. Check: a property test that syncing any list of issues twice
  equals syncing it once.
- [ ] State survives an engine restart. Check: a restart test.
- [ ] An issue that closed or lost its `status:triage` label is marked so, never deleted. Check:
  unit tests for both cases.
- [ ] Sync is an engine route declared in `engine/src/api.ts` first, and `pnpm conductor sync`.
  Check: a server test, and a real sync of this repo's open issues recorded in
  `docs/proof/conductor-store/README.md`.
- [ ] The schema and state machine leave room for routing, approval, runs and attempts (phases
  2-4), and the state machine is written in `docs/architecture.md`. Check: the doc diff.
- [ ] Suite passes. Check: `pnpm test`, `pnpm lint`, `pnpm dupes`, `pnpm e2e`, CI green.

### Scope
In: a conductor folder in the engine (store, sync, CLI), the route, its tests, the architecture doc,
the proof page.
Out: routing, the approval UI, dispatch and budgets (phases 2-4); the app; `docs/vision.md`.

### Decisions already made
- SQLite through `node:sqlite`, stored in `~/.istack/` (the user, in the approved plan).
- GitHub only through `gh` with the user's existing login; tokens are never handled (same).
- Never delete a ticket row (the orchestrator's brief).
- Code ownership: new code in the existing engine style; no restructuring of other areas.

### Context
- `docs/plans/conductor-v1.md`
- `docs/plans/layer-goals.md`, Layer 3
- `docs/architecture.md`
- `engine/src/api.ts`, `engine/src/server.ts`
- `engine/src/ledger/record.ts` (how `gh` is injected and faked)

### Files likely touched
- `engine/src/api.ts`
- `engine/src/server.ts`
- `engine/src/main.ts`
- `engine/src/conductor/`
- `engine/test/`
- `package.json`
- `docs/architecture.md`
- `docs/proof/conductor-store/README.md`

### Depends on
none

### Risk
medium

### Risk reason
`.istack/risk.yaml` medium: a behaviour change across several areas (engine store, route, CLI).

### Size
M

### Blockers and approvals
Stop and report if: `node:sqlite` is unusable on Node 26 without a flag or dependency, or an
existing test has to be loosened. Push through: ordinary type or lint friction.
Needs the user's approval before: merging; touching the real `~/.istack/` from tests (never).

### Working setup
None beyond `AGENTS.md`.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: a worker can build and prove it from
this ticket, the plan and `AGENTS.md`.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as outcome, with reason | yes | Goal, Why |
| 2 | Testable criteria | yes | Done criteria |
| 3 | Verification named | yes | Done criteria checks |
| 4 | Scope and out-of-scope | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level | yes | `AGENTS.md` Working a ticket |
| 7 | Time and spend limits | yes | `AGENTS.md` (M: 2 h, $25) |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked | yes | Context |
| 10 | Subagent guidance | yes | `AGENTS.md` |
| 11 | Verification tools available | yes | all checks run from the branch; CI on the PR |
| 12 | Rules carry when and why | yes | Decisions, `AGENTS.md` |
| 13 | Report format | yes | `AGENTS.md` Report format |
</details>

### Interfaces
The tests that check this ticket use these names:
- `engine/src/conductor/store.ts`: `openStore`, `storePath`, `TRANSITIONS`
- `engine/src/conductor/sync.ts`: `syncTickets`
- `engine/src/api.ts`: `TICKET_STATES`, and `ROUTES.conductorSync` (`/conductor/sync`)
- `engine/src/conductor/cli.ts`: the entry point behind `pnpm conductor sync`; `ISTACK_DB` overrides the store's path
