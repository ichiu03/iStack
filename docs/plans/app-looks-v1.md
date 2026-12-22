# One-page app, three looks, and Alfred's bar (v1)

Replaces `app-redesign-v1.md` (the stations line with the terracotta accent, 2026-12-17).

## Ask
The user, 2026-12-21, after using the app: there is nowhere to speak to Alfred. "Why this route"
should be closed by default. A ticket should say its Goal, Reasoning and Definition of done. It
should be one page, with no scrolling to Settings or the Ledger. Say "Opus 5.5", not
"claude-code/default". Settings goes in Alfred's bar, next to the dictation button. Evidence and the
Ledger are hard to understand. The app is ugly. They like seeing which category a ticket is in, and
a floating bar with round ends at the bottom. The user can choose between looks; they picked three:
**Arcade**, **Kitchen** and **Midnight**. Dictation is the Mac's own.

**Target:** `docs/design/three-looks.dc.html`, a clickable mock-up of all three (its format needs the
design canvas to run; read it for markup, colours, sizes and copy). Its tickets, numbers, Alfred's
replies and dictation are made up. Where it and this plan differ, this plan wins.

## Why
The app is the user's front door. Today they must leave it to talk to Alfred, and can't tell at a
glance what a ticket is for. Looks are for enjoyment, so they must stay cheap: one app, three skins.

## Out of scope
- Alfred speaking aloud, or live two-way voice (a vision non-goal).
- Merging a PR from the app: Ready to check opens it on GitHub.
- Connecting Codex or Devin; new looks; a light or dark version of each look.

## Decisions
- **One app, three skins.** Shared code owns the state, actions, keys, polling and undo, and hands
  each look the same view and the same actions. A look is markup and CSS only: no engine calls, no
  decisions, no state of its own. One e2e suite runs against every look.
- **Four categories.** Needs your yes: `awaiting_approval`, and `needs_user` marked "Stopped", with
  why and Try again. Working: `approved`, `running`, and `in_review` until it is ready. Ready to
  check: `in_review` when the done check passes, or when CI has finished and automatic reviews are
  off (marked "Not reviewed"). Shipped: `merged`. A `new` ticket isn't shown until it is routed.
- **Approve starts the work** once the undo message has gone (6 s, as today). With no free slot, or
  at the daily limit, the ticket stays in Working, says what it waits for, and the engine starts it
  when it can. The engine owns this, so closing the window neither loses nor doubles a start. Today
  Approve and Run are two buttons. (The user, 2026-12-21.)
- **Evidence and the Ledger stop being sections.** Proof shows beside each done item of a ticket
  that is ready to check. Shipped opens the results: cost per shipped ticket, how many were undone,
  the user's review time or "Not tracked yet". The full tables stay in `pnpm ledger report`, and a
  check of any PR in `pnpm done-check`.
- **Kept, in new places:** changing a ticket's agent, model or effort goes under "Why this model".
  A working ticket shows its latest log line, and the full log one click away. Tickets sync by
  themselves; Settings has "Check GitHub now". A paused reviewer shows a notice with Resume.
- **Dropped:** following the Mac's light or dark setting. Each look has its own fixed colours.
- **Look** is a setting: `look=arcade|kitchen|midnight` in `~/.istack/settings`, through the engine.
  Midnight when unset.
- **Fonts** ship inside the app (the window has no network and a strict CSP, which also rules out
  the mock-up's inline styles). Check each font's licence allows it and add the licence file.
- **Alfred runs like the reviewer** (`engine/src/review/claude.ts`): headless Claude Code with Read,
  Glob and Grep only, on a clean copy of the repo's default branch, answering in a JSON schema. He
  has no shell, network or GitHub login. The engine files tickets, only after the user's yes, with
  the existing `file-drafts.sh`. His rules stay in `.claude/skills/alfred/`, one copy for the app and
  the `/alfred` skill, and must be in electron-builder's `files`.

## Acceptance criteria
The app, each in all three looks:
- [ ] C1. Everything fits on one page from 1100×720 up, with 0, 1 and 12 tickets in a category and
  long titles. Only a list or a log scrolls, inside its own area. Check: e2e.
- [ ] C2. A ticket shows its category, Goal, Reasoning, Definition of done and a plain model name
  ("Opus 5.5, low effort"). "Why this model" starts closed. No raw agent or model id is on screen. A
  ticket without those sections shows its text instead. Check: e2e; unit test on names.
- [ ] C3. Every ticket state lands in exactly one category. Check: unit test over all states.
- [ ] C4. Settings opens from the bar, beside the microphone. Changing the look takes effect at once,
  keeps the selected ticket and half-typed text, and survives a restart. Check: e2e.
- [ ] C5. Approve, send back, undo, change agent or effort, try again, review again, resume reviews
  and open the PR work the same. Check: the one e2e suite, run per look.
- [ ] C6. J, K, A, S and Z work; focus is visible; Reduce Motion stops all motion; text contrast is
  at least 4.5:1; typing and focus survive a refresh. Check: e2e.
- [ ] C7. A ready ticket shows each done item's proof, and anything unproven says so. Results match
  `pnpm ledger report` on the same ledger. Check: e2e; unit test comparing the two.
- [ ] C8. Nothing runs without a yes. Undo in time means no run. One approval never starts two runs,
  including across an engine restart. Check: unit tests with the fake worker; e2e.

Alfred:
- [ ] C9. A clear request goes straight to a draft. A vague one gets one question at a time: with
  buttons when voice mode is off, as plain text when on. Check: e2e with a fake; one real request of
  each kind on the Mac.
- [ ] C10. Drafts show as Goal, Reasoning and Definition of done. Nothing is filed before "File it",
  and filing twice, or retrying after a failure, makes no duplicate. Check: e2e with a fake `gh`.
- [ ] C11. A filed ticket appears in Needs your yes on its own. Check: e2e.
- [ ] C12. Send back asks what to change, then updates that ticket on GitHub after a yes. Check: e2e.
- [ ] C13. Alfred can't write, run commands or reach GitHub; he stops at his time and dollar limits;
  Cancel works; no process is left after the engine stops. His cost counts toward the daily cap.
  Check: unit tests on his arguments, environment and limits.
- [ ] C14. The user can dictate into the bar with Mac dictation, and the microphone button starts
  it. If a button can't start it, the button shows the user's shortcut instead. Check: a real try on
  the Mac with the user.

## Assumptions and slow-down areas
- **Slow-down, fresh-eyes review:** look and feel; Approve starting work (concurrency and spend);
  Alfred (child processes, text posted to a public repo). His drafts pass the secret scan before
  filing, and the bar says tickets are public when the repo is.
- **Unknown:** whether Electron can start Mac dictation from a button. `Menu.sendActionToFirstResponder`
  exists; no source confirms it works for `startDictation:`. Try it first in 3c, before building on it.
- **Existing tests change,** since the agreed behaviour does: `e2e/app`, `approvals`, `dispatch`,
  `evidence`, `review` and `theme` read the old layout. Each PR lists every changed test and what
  replaces it; none is dropped without a reason. The user adds `tests-approved`.
- Alfred uses Opus 5.5 at medium effort and stops at 10 minutes or $3 a request. Guesses, to be set
  from the ledger.
- Midnight comes first, so there is something to try before the other two are built.

## Phases
Each piece is one PR, built in a cloud session in the environment `iStack` and told to stop and
report at the M ticket budget (2 h, $25); nothing enforces that there. Reviews are extra.

- [ ] **Phase 1: groundwork.** `engine/src/api.ts` first, for both later halves.
  - 1. Engine data: goal, reasoning and done list per ticket (`review/markdown.ts` already parses
    goal and criteria), plain model names, shipped tickets, results as numbers, the look setting,
    approve-then-start, and the types for Alfred's routes. Criteria C3, C8 and the data for C2, C7.
    Review strong. Proof: unit tests.
- [ ] **Phase 2: two pieces at once.**
  - 2a. The one-page app in Midnight, on the shared core, including Alfred's bar and panel driven by
    fake replies. Files: `app/`, `e2e/`. Criteria C1, C2, C4 to C7. Review strong. Proof: e2e and
    screenshots. **Stop: the user tries it before phase 3 starts.**
  - 2b. Alfred in the engine. Files: `engine/src/alfred/`, `server.ts`. Criteria C9 to C13, engine
    side. Review strong. Proof: unit tests with a fake `claude` and `gh`.
- [ ] **Phase 3: three pieces at once.**
  - 3a. Arcade. Files: its own look folder. Criteria C1 to C7. Review light. Proof: the shared suite,
    screenshots.
  - 3b. Kitchen. As 3a.
  - 3c. Alfred connected to the bar, and dictation. Files: the shared core. Criteria C9 to C14.
    Review strong. Proof: e2e; C14 on the Mac.
- [ ] **Phase 4: on this Mac.** Package the app, run the suite against it, two real requests to
  Alfred, dictation, then user testing. Fold what lasts into `docs/architecture.md` and delete this
  plan.

## Building it in one go
On 2026-12-22 the user asked for all of it by 16:00 that day, built in parallel, while away. So phases
2 and 3 run at once, from the shared branch `app-looks/base` (main, phase 1, this plan, and the
interface below). Each piece pushes to its own branch and opens no PR; the orchestrator merges them
into `app-looks/window`, has that reviewed, and opens the PRs. The stop after Midnight is dropped.

**The interface:** `app/src/window/view.ts` (the View a look draws, the intents it may send, and the
test ids every look carries), `h.ts` (markup and the renderer), `alfred.ts` (Alfred's half of the
core), and `test-support/look-views.ts` (every state, to draw a look without an engine).

| Piece | Branch | Its files, and only these |
|---|---|---|
| Core and e2e | `app-looks/core` | `app/src/*.ts`, `app/src/window/core*.ts`, `app/static/index.html`, `app/static/base.css`, `e2e/` but `e2e/alfred.spec.ts`, `app/test/` |
| Midnight | `app-looks/midnight` | `app/src/looks/midnight*`, `app/static/looks/midnight*` |
| Arcade | `app-looks/arcade` | `app/src/looks/arcade*`, `app/static/looks/arcade*` |
| Kitchen | `app-looks/kitchen` | `app/src/looks/kitchen*`, `app/static/looks/kitchen*` |
| Alfred's bar | `app-looks/alfred-bar` | `app/src/window/alfred*.ts`, `app/test/alfred*.test.ts`, `e2e/alfred.spec.ts` |
| Alfred's engine | `app-looks/alfred-engine` | `engine/src/alfred/`, his routes in `engine/src/server.ts` and `main.ts`, `engine/test/alfred*`, his fakes in `test-support/`, `.claude/skills/alfred/`, `package.json`'s `files` |

## Log
- 2026-12-21: the user approved the plan, one press for Approve, and the vision's decision line.
- 2026-12-22: the user asked for the rest by 16:00, in parallel, while away ("Building it in one go").
