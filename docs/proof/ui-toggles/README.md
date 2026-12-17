# Proof: app controls, agent switches, default effort and a ledger view (issue #11)

Recorded 2026-12-16 on the user's Mac, from branch `istack/ui-toggles/claude-code/11`. Every app
launch set `ISTACK_NO_FOCUS=1`, and every test used a temp settings file (`ISTACK_SETTINGS`) and a
temp or fixture ledger (`ISTACK_LEDGER`), never the user's real `~/.istack/`.

## The window

![The iStack window with the voice toggle, agent switches, effort picker and a filled ledger panel](window.png)

`window.png` comes from the e2e test "the ledger panel shows the same groups and figures as pnpm
ledger report" (`e2e/app.spec.ts`). The ledger is a fixture the test writes, with dates relative
to the day it runs. The agents come from the repo's `.istack/agents.yaml`, so Devin starts off.

## Each new test failed first

Before the code existed:

- Engine and app unit tests: 18 failed and 58 passed (`pnpm test`). The failures were every new
  route test, the settings tests for effort and agents, the report-as-data test, the registry file
  (import failed) and the `buildId` subfolder test. The engine-client tests failed with
  `getAgents is not a function`.
- E2E: all five new tests failed (agent switches, effort, ledger filled, ledger empty, ledger
  malformed). Errors were `element(s) not found`, `toBeChecked`, `toHaveCount` and
  `toHaveAttribute`.
- The concurrency test ("keeps every key when different keys are written at once") also fails if
  the settings write queue is taken out. That was checked by removing the queue for one run.
- The interop checks were run against broken copies of each side:
  - `voice-mode.sh` changed to drop `agent.` and `effort` lines: `test-voice-mode.sh` reported
    `FAIL on keeps the app's agent and effort lines and unknown lines`, and two interop tests
    failed.
  - the engine's writes changed to drop the `voice=` line: the interop test "the engine's agent
    and effort writes keep the voice line and unknown lines" failed.
  - `voice-mode.sh` changed to read any key's value: `FAIL agent and effort lines don't change
    what voice reads`.

  Both files were restored after each run. `voice-mode.sh` itself is unchanged.

## Final runs

| Check | Result |
|---|---|
| `pnpm test` | 12 files, 85 tests passed |
| `pnpm lint` (Biome and `tsc`) | clean |
| `pnpm dupes` | 0 clones |
| `pnpm e2e` | 10 passed |
| `pnpm e2e:mac` (packaged `iStack.app`, which reads the registry from `app.asar`) | 10 passed |
| `bash .claude/skills/alfred/test-voice-mode.sh` | 9/9 PASS (also run inside `engine/test/alfred-interop.test.ts`) |
