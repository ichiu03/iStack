### Type
feature

### Goal
The app shows the conductor's approval queue. For each ticket waiting for approval the user sees
its number and title (linked to the issue), agent, model, effort, budget and the plain reason, and
can approve it, reassign the agent, change the effort or send it back. Tickets that need the user
are listed with their reason and a Requeue button. A Sync button runs sync then route. Approved
tickets just wait: nothing runs without approval.

### Why
Phase 3 of `docs/plans/conductor-v1.md` (criterion 3): every ticket waits for the user's one-tap
approval (Layer 3, "Dispatch approval and routing reasons"), and the user raises effort on hard
tickets there until model-judged routing is benchmarked.

### Done criteria
- [ ] Approve moves `awaiting_approval → approved`, re-checking inside one `BEGIN IMMEDIATE`
  transaction that the state hasn't moved and the issue is still open; otherwise 409. Check: engine
  tests, including a state race from another process, and an e2e test.
- [ ] Reassign offers only agents that are on and have an adapter, and the stored route and reason
  say the user chose it. Check: engine tests and an e2e test.
- [ ] Effort can be set to low, medium or high only, noted in the reason. Check: engine tests and an
  e2e test.
- [ ] Send back moves `awaiting_approval → needs_user`; `needs_user` tickets show their reason and
  Requeue (`POST /conductor/requeue`), and are marked when their issue is no longer open. Check:
  e2e test.
- [ ] A route pass re-routes an `awaiting_approval` ticket whose type, risk, complexity or size
  changed since it was routed. Check: engine test.
- [ ] Nothing runs without approval: approved tickets stay `approved`, and no worker starts. Check:
  e2e test with a fake `claude` on PATH.
- [ ] Proof screenshot in `docs/proof/conductor-approval/`; `pnpm test`, `pnpm lint`, `pnpm dupes`,
  `pnpm e2e` and CI pass.

### Scope
In: engine routes (declared in `engine/src/api.ts` first), the ticket store, routing, the app's
approval view, tests, docs.
Out: dispatch, budget enforcement and worker runs (phase 4), the app redesign, the AI reviewer,
`.github/workflows/` and the Playwright config.

### Decisions already made
- Every ticket waits for approval in v1; no auto-approve (the user, `docs/plans/conductor-v1.md`).
- Effort is low, medium or high, never higher (the user, Layer 3).
- Styling stays plain and matches the current app; the redesign is separate (the user).
- No new dependency.

### Context
- `docs/plans/conductor-v1.md` (criterion 3, phase 3, carried review items)
- `docs/architecture.md`, "Conductor"
- `engine/src/conductor/`, `engine/src/server.ts`, `app/src/`, `e2e/app.spec.ts`

### Files likely touched
`engine/src/api.ts`, `engine/src/server.ts`, `engine/src/conductor/store.ts`,
`engine/src/conductor/route.ts`, `app/src/renderer.ts`, `app/src/main.ts`, `app/static/index.html`,
`app/static/style.css`, `e2e/app.spec.ts`, `docs/architecture.md`

### Depends on
#14, #17

### Risk
medium

### Risk reason
`.istack/risk.yaml` medium: a behaviour change across several areas (engine, store, app). The store
gains one additive migration (a nullable column, no data deleted), on a local store only.

### Complexity
high

### Complexity reason
A, B, C, D (5): the API and stale-route check are left open; many behaviours (approve, reassign,
effort, send back, requeue, races); engine, store and app; persisted state with concurrency.

### Size
M

### Blockers and approvals
Stop and report if: the state machine needs a transition not in `TRANSITIONS`, or the work needs a
new dependency. Push through: layout choices.
Needs the user's approval before: none.

### Working setup
None; `AGENTS.md` defaults apply.

### Interfaces
The tests that check this ticket use these names:
- `app/src/issue-link.ts` (new): `isIssueUrl`
- `ROUTES` in `engine/src/api.ts`: `conductorQueue` (`/conductor/queue`), `conductorApprove` (`/conductor/approve`), `conductorReassign` (`/conductor/reassign`), `conductorEffort` (`/conductor/effort`), `conductorSendBack` (`/conductor/send-back`), `conductorUnapprove` (`/conductor/unapprove`)
