# Merge switch and report

"Merge by itself" lets iStack merge a pull request that passed everything. "What you missed" tells the
user what happened since they last looked: what was merged and why, what waits for them, and the cost.

## Sub-features
- `merge-switch` is off at first, and its line says who merges.
- `report-ask` makes a report when the user asks.
- `report-proof` shows what a merge went by.
- `report-go` leads from the report to a ticket or a pull request.
- `report-quit` makes one as the app quits, while the switch is on.

## How to get to it (user POV)
- Settings, then the switch "Merge by itself".
- Click the page button in the bar, beside the sliders.
- After a quit with the switch on, open the app: the button says "New" and a line offers the report.

## Driving it with drive.ts
Preconditions:
- A fresh run. #5 was merged by iStack, #3 by the user.

- **The switch.** `click bar-settings`, `attr settings-toggle:auto_merge aria-checked false`,
  `see settings-toggle:auto_merge "You merge each pull request"`, `click settings-toggle:auto_merge`,
  `attr settings-toggle:auto_merge aria-checked true`. Its line now says what is merged and what still
  waits. `settings` says `auto_merge=on`.
- **By quitting.** `press Escape`, `quit`, `open`, `see bar-report-new`. `see notice` offers the report.
- **The report.** `click bar-report`, `see report-summary`, `text report`. It says 1 merged by iStack, 1
  merged by you, and what waits.
- **Why it merged.** `click report-proof`, `see report-group:merged "The date shows"`.
- **To a ticket.** `click report-entry@1/report-button@1`, `gone panel`, `see ticket`.
- **Read once.** `count bar-report-new` is 0 after it was opened.
- **Proof.** A `shot` of the switch on, the "New" mark and the report, and `settings`.

## Gotchas
- A merge as it happens can't be seen here: the pretend GitHub doesn't answer everything iStack asks
  before it merges, so #7 keeps waiting. Report that as not checked. Its rules have tests of their own
  (`engine/test/`).
- For the same reason the report says "GitHub couldn't be read in time".
- `restart` stops the engine first, so it makes no report. Use `quit` and `open`.
- With the switch on, a quit can take up to 6 seconds.
