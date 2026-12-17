### Type
bugfix

### Goal
When the engine and Alfred's `voice-mode.sh` write the user's settings file (`~/.istack/settings`,
or `ISTACK_SETTINGS`) at nearly the same moment, both lines survive. No write silently drops the
other's line.

### Why
Both writers read the file, change one line and write it back, with no lock between processes.
PR #12's review measured 52 lost lines in 400 trials when `voice-mode.sh on` and an engine write
started within 0-30 ms of each other. A lost line means a voice, agent or effort choice the user
made quietly reverts.

### Done criteria
- [ ] A race test runs the two writers many times with a tiny gap between them and loses no line.
  It must be seen failing without the lock. Check: the new test in
  `engine/test/alfred-interop.test.ts`, run with and without the lock.
- [ ] Existing Alfred tests and the full suite pass. Check: `pnpm test`, `pnpm lint`,
  `pnpm dupes`, `pnpm e2e` locally, and CI green on the PR.
- [ ] The `docs/architecture.md` invariant says settings writes are locked across processes.
  Check: the doc diff.

### Scope
In: `engine/src/settings.ts`, `.claude/skills/alfred/voice-mode.sh` and its test, the interop
test, the architecture invariant.
Out: other settings keys or routes, the app, the ledger, `docs/vision.md`, `docs/plans/`.

### Decisions already made
- One lock both sides respect: a `mkdir` lock directory next to the settings file, because
  `mkdir` is atomic and works from bash and Node alike (the user, via the orchestrator).
- A short, safe stale-lock timeout, so a crashed writer can't block settings forever (same).
- Keep the engine's in-process write queue (same).
- No new dependency (same).
- Code ownership: minimal change in the existing style; this ticket may change `voice-mode.sh`.

### Context
- `engine/src/settings.ts`
- `.claude/skills/alfred/voice-mode.sh`
- `engine/test/alfred-interop.test.ts`
- `docs/architecture.md`, "Invariants and boundaries"
- PR #12 (the review that found the race)

### Files likely touched
- `engine/src/settings.ts`
- `.claude/skills/alfred/voice-mode.sh`
- `.claude/skills/alfred/test-voice-mode.sh`
- `engine/test/alfred-interop.test.ts`
- `docs/architecture.md`

### Depends on
none

### Risk
medium

### Risk reason
`.istack/risk.yaml` medium: a behaviour change across several areas (engine and Alfred skill),
plus test changes.

### Size
S

### Blockers and approvals
Stop and report if: a lock both sides respect turns out impossible without a new dependency, or an
existing test has to be loosened. Push through: flaky timing in the race test (fix its cause, never
retry or sleep it to green).
Needs the user's approval before: merging; touching the real `~/.istack/settings` (tests use temp
files only).

### Working setup
None beyond `AGENTS.md`.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: a worker can build and prove it from
this ticket and `AGENTS.md` alone.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as outcome, with reason | yes | Goal, Why |
| 2 | Testable criteria | yes | Done criteria |
| 3 | Verification named | yes | Done criteria checks |
| 4 | Scope and out-of-scope | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level | yes | `AGENTS.md` Working a ticket |
| 7 | Time and spend limits | yes | `AGENTS.md` (S: 45 min, $10) |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked | yes | Context |
| 10 | Subagent guidance | yes | `AGENTS.md` |
| 11 | Verification tools available | yes | all checks run from the branch; CI on the PR |
| 12 | Rules carry when and why | yes | Decisions, `AGENTS.md` |
| 13 | Report format | yes | `AGENTS.md` Report format |
</details>

### Interfaces
The tests that check this ticket use these names:
- the lock folder is `<settings file>.lock`
- `engine/src/settings.ts`: `lockTimings`, an object whose `waitMs` (how long a writer waits for the lock) and `staleMs` (when a lock counts as left by a crashed writer) tests may change
- `voice-mode.sh` reads its wait for the lock, in seconds, from `ISTACK_SETTINGS_LOCK_WAIT`
