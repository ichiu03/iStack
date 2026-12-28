# Tickets and approving

The window lists tickets in four groups: Needs you, Working, Ready to try and Shipped. The user
reads one, says yes or sends it back, can undo for a few seconds, and watches it being built.

## Sub-features
- `ticket-read` shows a ticket's goal, reasoning and done items.
- `ticket-approve` starts the work after about 6 seconds.
- `ticket-undo` takes a yes back in that time.
- `ticket-send-back` returns it, and Alfred asks what to change.
- `ticket-run` shows who works on it, the last line and the full log.
- `ticket-model` says why this model, and changes it.
- `ticket-plan` shows a high-risk ticket's plan, with one button to okay it and a box to change it.
- `ticket-taste` shows a finished ticket's question of taste, and takes another answer.

## How to get to it (user POV)
- Click a ticket's card, or move with `J` and `K`.
- Click Approve or press `A`. Click Send back or press `S`. Click Undo or press `Z`.
- Click Full log on a ticket that is being worked on.
- Click Why this model.

## Driving it with drive.ts
Preconditions:
- A fresh run; #901 to #904 are in Needs you (`board`).

- **Read.** `click card:902`, then `text ticket`. It shows the goal, the reasoning and two done items.
- **Approve.** `click card:901`, `click ticket-action:approve`, `see group:working/card:901`. The note
  says "Approved. Work starts in 6 seconds."
- **Undo.** At once: `click ticket-action:undo`, `see group:needs_yes/card:901`. `board` says
  `awaiting_approval`.
- **Keyboard.** `click card:901`, `press j`, `press k`, `press a`, `see group:working/card:901`,
  `press z`, `see group:needs_yes/card:901`. Each `press` says where the keyboard is.
- **Run.** Approve #901 again and don't undo. `see ticket-latest "working on #901"`, `click open-log`,
  `see log-text "working on #901"`, `press Escape`. Then `finish` and
  `see ticket-action:openPr`.
- **Send back.** `click card:902`, `press s`, `see panel:alfred "What should change in #902?"`. Go on
  in [alfred.md](alfred.md), or `press Escape` and `press z`.
- **Model.** `click card:902`, `click ticket-why`, `text ticket-why-text`. `click ticket-effort:high`
  changes the effort, and `board` keeps the ticket where it was.
- **Plan first.** `click card:904`, `click ticket-action:approve`, `see ticket-action:approve "Okay the plan"`,
  `text ticket-plan`. Nothing is built yet: `github` has no new pull request.
- **Taste.** `click card:3`, `text ticket-taste`, `click ticket-taste-pick:1-0-1`,
  `see panel:alfred "Oldest"`. It is a draft: `github` has no new issue until File it.
- **A run that fails.** `click card:903`, `click ticket-action:approve`,
  `see group:working/card:903`, then `see group:needs_yes/card:903`. The ticket should say its run
  failed; the report does ([merge-report.md](merge-report.md)).
- **Proof.** A `shot` before and after, and `board`.

## Gotchas
- Undo lasts only until the work starts. After that there is no Undo button.
- The seconds in that note are only on screen: a screen reader has "Work starts in a few seconds".
- With merging by itself off, Ready to try is empty and says how many finished ones wait in Needs you.
- A `see` in the old group right after approving can catch the card before it moves. Wait for the
  group it goes to.
- A new pull request stays in Working with "Its review is waiting": the pretend GitHub doesn't answer
  what a review reads. Use #7 for a finished one.
- `see` on a group waits for the card to be in view. In a small window a list may need scrolling;
  `count` finds it anyway.
