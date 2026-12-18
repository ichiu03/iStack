### Type
feature

### Goal
In the iStack window the user can:
- switch each registered agent on or off
- pick a default effort of low, medium or high (medium preselected)
- read the ledger report for 7 days, 30 days or all time
These sit beside the existing voice toggle. The choices are saved in the user's settings file, so
they survive a restart and the conductor can obey them when it exists.

### Why
The desktop app is the user's one way in (`docs/plans/layer-goals.md`, "Shape and stack"). The
agreed toggles are voice mode, agents on/off and the effort picker (Layer 3, "Effort level"). The
conductor doesn't exist yet, so the agent and effort settings are stored now and read later. The
ledger view is useful at once: the ledger already holds real rows, and Layer 8 says reporting
moves into the UI. The user chose this scope on 2026-12-16 ("Toggles plus ledger").

### Done criteria
- [ ] The window shows one on/off switch per agent in `.istack/agents.yaml`, labelled by name.
  - A switch starts from the user's saved choice if there is one, else from the registry's
    `enabled` value, so Devin starts off.
  - Flipping one saves it to the settings file (`~/.istack/settings` or `ISTACK_SETTINGS`), and
    the choice survives an app restart.
  Check: an e2e test flips Codex off, reads the temp settings file, relaunches the app and sees
  the switch still off.
- [ ] The window shows a default-effort picker with exactly low, medium and high. Medium is chosen
  when nothing is saved, and a choice is saved and survives a restart. The engine rejects any
  other value (e.g. `max` or `xhigh`) with a 400 error and leaves the file unchanged. Check: an
  e2e test for pick-and-restart, plus an engine unit test for the rejection.
- [ ] The settings file stays shared with Alfred's `voice-mode.sh`:
  - writing an agent or effort choice keeps the `voice=` line and any unknown lines
  - `voice-mode.sh on|off` keeps the new lines
  Check: an engine unit test, and a test run with `test-voice-mode.sh` against a file that holds
  the new keys (extend the existing interop test).
- [ ] A ledger panel shows the report for a chosen window (7 days, 30 days, all time), with the
  same groups and figures as `pnpm ledger report`. The data comes from a new engine endpoint
  that reuses the report code, without parsing the text output.
  - An empty or missing ledger shows "No attempts recorded yet".
  - A malformed ledger shows the reader's error (with the line number) instead of crashing.
  Check: e2e tests against fixture ledgers (via `ISTACK_LEDGER`): one normal, one empty, one
  malformed.
- [ ] The new routes are declared in `engine/src/api.ts` first, as `CLAUDE.md` requires, and each
  has an engine unit test.
- [ ] Proof: a screenshot of the window with all controls and a filled ledger panel, under
  `docs/proof/ui-toggles/`. It's taken with `ISTACK_NO_FOCUS=1` against a fixture ledger, never
  the user's real one. Check: the proof file.
- [ ] `pnpm test`, `pnpm lint`, `pnpm dupes`, `pnpm e2e` and CI are green. `docs/architecture.md`
  lists the new settings keys and routes. Check: the CI run on the PR.

### Scope
In: engine routes and settings code, the registry reader, renderer and page changes, styling for
the new controls, tests, docs.
Out:
- the conductor reading these settings
- a per-ticket effort picker or dispatch approval
- talking to Alfred from the app (text box or voice)
- approvals
- charts
- editing `.istack/agents.yaml` from the app
- recording ledger rows from the app
Don't touch `.claude/skills/alfred/` beyond extending its interop test, and don't touch
`docs/vision.md` or `docs/plans/`.

### Decisions already made
- Effort is low, medium or high, never higher, and medium is the default (the user, Layer 3).
- The user's switches live in their settings file. The repo's `.istack/agents.yaml` stays the
  project default and is never written by the app, because the repo is shared and public (Alfred).
- Settings keys:
  - `agent.<name>=on|off`, where `<name>` is the registry key, e.g. `agent.codex=off`
  - `effort=low|medium|high`
  These go alongside the existing `voice=on|off`, one `key=value` per line.
- The app stays lean: no UI framework, no chart library, no new dependency. Reuse the existing
  YAML reader from `engine/src/ledger/prices.ts` if it fits, or share one with it. Don't add a
  second one.
- Match the existing window's look. Keep it plain and readable.
- Code ownership: extend `app/` and `engine/` in their current style. Don't restructure them.

### Context
- `docs/plans/layer-goals.md` ("Shape and stack", Layer 1 "Voice mode", Layer 3 "Effort level",
  Layer 8 "Form")
- `docs/architecture.md`, `CLAUDE.md`, `AGENTS.md`, `.istack/agents.yaml`
- `engine/src/api.ts`, `engine/src/settings.ts`, `engine/src/server.ts`,
  `engine/src/ledger/report.ts`
- `app/src/renderer.ts`, `app/static/index.html`, `app/static/style.css`, `e2e/app.spec.ts`

### Files likely touched
The files above, plus new tests and `docs/proof/ui-toggles/`.

### Depends on
none.

### Risk
medium

### Risk reason
`.istack/risk.yaml` medium: a behaviour change across several areas (app, engine, and the settings
file shared with Alfred's script).

### Size
M. A few hours of human work.

### Blockers and approvals
Stop and report if:
- sharing the settings file with `voice-mode.sh` can't be done without changing Alfred's script
  beyond its tests
- the controls need a new dependency
Push through: small layout choices. Match what's there.
Needs the user's approval before: adding a dependency.

### Working setup
None; `AGENTS.md` defaults apply. Every app launch sets `ISTACK_NO_FOCUS=1`.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: not yet run.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as an outcome, with the reason | yes | Goal, Why |
| 2 | Testable completion criteria | yes | Done criteria |
| 3 | Verification named, no double-check steps | yes | each criterion's Check |
| 4 | Scope and out-of-scope, files not to touch | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level | yes | `AGENTS.md` Effort (medium) |
| 7 | Time and spend limits, which way to lean | yes | `AGENTS.md` Time and spend (M) |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked, no step scripts | yes | Context |
| 10 | Subagent guidance | yes | `AGENTS.md` Subagents |
| 11 | Verification tools available | yes | e2e runs locally and in CI |
| 12 | Rules carry when and why | yes | Decisions already made |
| 13 | Report format | yes | `AGENTS.md` Report format |
</details>

### Interfaces
The tests that check this ticket use these names:
- `engine/src/registry.ts` (new): `parseRegistry`, `readRegistry`, `registryPath`
- `engine/src/settings.ts`: `readAgentChoices`, `writeAgent`, `readEffort`, `writeEffort`
- `engine/src/ledger/report.ts`: `buildReport` (the report as data)
- `app/src/engine-client.ts`: `getAgents`, `putAgent`, `getEffort`, `putEffort`, `getReport`
- `ROUTES` in `engine/src/api.ts`: `agents` (`/settings/agents`), `effort` (`/settings/effort`), `ledgerReport` (`/ledger/report`)
