### Type
feature

### Goal
Every synced ticket in `state = new` whose issue is open gets a stored route: agent, model, effort,
budget (minutes and dollars by size) and a plain reason naming the matched rule, the registry facts
behind it and the fallback. Routed tickets wait in `awaiting_approval`; tickets that are too big or
have no available agent go to `needs_user` with the reason. Routing runs from an engine route and
from `pnpm conductor route`, and the conductor's `gh` calls work from any folder, including the app
launched from Finder.

### Why
Phase 2 of the conductor (`docs/plans/conductor-v1.md`, criterion 2). Plain rules with stated
reasons make routing predictable and cheap, and the reason is what the user approves in phase 3 and
what the ledger learns from (`docs/plans/layer-goals.md`, Layer 3). The `gh` fixes carried from the
phase 1 review unblock syncing from the packaged app.

### Done criteria
- [ ] Each `new` ticket with `github = open` gets agent, model, effort, budget and a reason, e.g.
  "type docs, size S → codex/cheap (rule small-mechanical-to-cheap); codex has no adapter yet →
  fallback claude-code/default". The first matching rule in `.istack/agents.yaml` wins. Check: a
  table-driven test with one row per rule.
- [ ] An agent switched off in settings (`agent.<name>=off`) or without an adapter (only
  `claude-code` has one in v1) sends the ticket to the rule's fallback, and the reason says so; if
  the fallback is unavailable too, the ticket goes to `needs_user` with the reason. Check: unit
  tests for each case.
- [ ] Effort is medium by default, high for high-risk tickets and retries, low for S chores (type
  chore, docs or test), the user's `effort=` setting where no rule sets one, and never above high.
  Check: unit tests, including a property test over every label combination.
- [ ] Size L, any size without a budget, or no size goes to `needs_user` with "too big: split it".
  Check: unit test.
- [ ] Routes are stored by a new migration (never editing migration 1), the state moves
  `new → awaiting_approval`, and the route survives a restart. Check: a restart test and a test
  that upgrades a v1 database.
- [ ] An engine route declared in `engine/src/api.ts` routes and returns tickets with their
  routes, and `pnpm conductor route` does the same. Check: server and CLI tests, plus a real
  `pnpm conductor sync` then `pnpm conductor route` on this repo against a scratch `ISTACK_DB`,
  recorded in `docs/proof/conductor-routing/README.md`.
- [ ] Every conductor `gh` call carries `-R owner/repo`, and the engine finds `gh` when launched
  from Finder. Check: a test that each `gh` call gets `-R`, and a test of the PATH the engine gives
  `gh`.
- [ ] An `awaiting_approval` ticket whose issue closes, loses its label or is gone leaves the
  approval queue; `needs_user → new` happens only through an explicit engine route (for phase 3).
  Both are documented in `docs/architecture.md`. Check: unit and server tests, and the doc diff.
- [ ] Suite passes. Check: `pnpm test`, `pnpm lint`, `pnpm dupes`, CI green.

### Scope
In: routing code in `engine/src/conductor/`, reading the routing table from the registry, the
store migration, the engine routes, the CLI, the `gh` runner, tests, `docs/architecture.md`, the
proof page.
Out: the approval UI (phase 3); dispatch, budget enforcement and an atomic `setState` (phase 4);
the Codex adapter; the app; `docs/vision.md`.

### Decisions already made
- First matching rule wins; no model breaks ties in v1 (the user, in the approved plan).
- An agent with no adapter counts as off; only `claude-code` has one in v1 (same).
- Effort is never above high (the user, 2026-12-16).
- Lean defaults for the open phase 1 review questions (the orchestrator's brief): a withdrawn
  `awaiting_approval` ticket goes back to `new`; `needs_user → new` only through an engine route.
- No new dependency; tests never touch the real `~/.istack/` (`AGENTS.md`).
- Code ownership: new code in the existing engine style; migration 1 is never edited.

### Context
- `docs/plans/conductor-v1.md`, including "Carried from the phase 1 review"
- `docs/plans/layer-goals.md`, Layer 3
- `docs/architecture.md`, "Conductor"
- `.istack/agents.yaml`, `.istack/risk.yaml`
- `engine/src/conductor/`, `engine/src/gh.ts`, `engine/src/settings.ts`, `engine/src/registry.ts`

### Files likely touched
- `engine/src/api.ts`
- `engine/src/server.ts`
- `engine/src/main.ts`
- `engine/src/gh.ts`
- `engine/src/registry.ts`
- `engine/src/lines.ts`
- `engine/src/conductor/`
- `engine/test/`
- `test-support/github-fake.ts`
- `.istack/agents.yaml`
- `docs/architecture.md`
- `docs/proof/conductor-routing/README.md`

### Depends on
#14

### Risk
medium

### Risk reason
`.istack/risk.yaml` medium: a behaviour change across several areas (store, routing, engine routes,
`gh` runner), and `.istack/agents.yaml` is a medium path.

### Size
M

### Blockers and approvals
Stop and report if: a criterion fails after three rounds, an existing test would have to be
loosened, or routing needs a new dependency. Push through: ordinary type or lint friction.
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
- `engine/src/conductor/route.ts` (new): `decideRoute`, `routeTickets`, `requeue`, `unavailableAgents`
- `engine/src/registry.ts`: `readRepo`, `parseRepo`, `readRoutingTable`, `parseRoutingTable`
- `engine/src/conductor/store.ts`: `MIGRATIONS`
- `engine/src/gh.ts`: `ghPath` (the PATH the engine gives `gh`)
- `ROUTES` in `engine/src/api.ts`: `conductorRoute` (`/conductor/route`), `conductorRequeue` (`/conductor/requeue`)
