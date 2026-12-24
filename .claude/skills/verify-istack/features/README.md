# iStack's verification map

The maintained list of what a user can do in iStack's window, and how to prove each works. Read this
page before driving, then use the matching file as the recipe.

## Before any recipe
- Launch and run the doctor (`SKILL.md`). Never drive a window this skill didn't open.
- Every recipe starts from a fresh run unless its preconditions say otherwise.
- The samples:

| Ticket | Where | What it is for |
| --- | --- | --- |
| #901 Fix a typo in the README | Needs your yes | Small. Its run waits until `finish`, so you can see it working. |
| #902 Show today's spend in the window title | Needs your yes | Two done items. Its run opens a pull request. |
| #903 Let the weekly summary email… | Needs your yes | A very long title and no goal or done items. Its first run fails. |
| #904 Encrypt saved settings on disk | Needs your yes | High risk, so its first run plans. The run after the okay is stopped for something it may not do. |
| #7 Remember the last open list | Ready to check | One done item proven, one not. Pull request #107. |
| #3, #5 | Shipped | #3 has a question of taste. #5 was merged by iStack itself. |

## Driving
- Commands are for `drive.ts` and are literal. Targets are test ids, the same in every look.
- Wait with `see`, `gone` or `attr` with a value, never with a sleep.
- Words differ between looks. Check a button's own label and the state, not a look's headings.

## Proof, and what was skipped
- Capture the action and what came of it. A change also needs a second view: `github`, `board`,
  `settings` or `links`.
- Say which feature id and which way in you used.
- Report what you couldn't reach, with the command and why.
- Don't report a way in as checked when you used another one.

## What a feature file holds
A title and one paragraph, then four sections in this order: `Sub-features`,
`How to get to it (user POV)`, `Driving it with drive.ts` and `Gotchas`. Leave out how the code works.

## Features
- [Tickets and approving](tickets.md): reading a ticket, saying yes, undo, sending back, a run.
- [Alfred](alfred.md): a request, his question, drafts, filing, cancelling, changing a ticket.
- [Settings and looks](settings.md): the three looks, switches, effort and agents' names.
- [Proof and results](proof.md): what is proven on a finished ticket, and the numbers.
- [Merge switch and report](merge-report.md): "Merge by itself" and "What you missed".
