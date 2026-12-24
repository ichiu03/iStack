# Alfred

The user tells Alfred what they want in the bar at the bottom. He asks a question when it is vague,
shows drafts, and files them on GitHub only after the user says so.

## Sub-features
- `alfred-ask` asks one question, with buttons, or with boxes to tick when all could be true.
- `alfred-draft` shows one draft or several.
- `alfred-file` files them once, and they show up in Needs your yes.
- `alfred-change` changes the drafts from more words.
- `alfred-cancel` drops a change, or the whole request.
- `alfred-revise` changes a ticket that was sent back.
- `alfred-fail` says so when he can't answer, and takes another try.

## How to get to it (user POV)
- Type in the bar and press Enter, or click Send.
- Click the Alfred button in the bar to open his panel again.
- Send a ticket back: he asks what should change.
- The microphone button starts the Mac's dictation. Don't press it here.

## Driving it with drive.ts
Preconditions:
- A fresh run, or no request open: `count open-alfred` is 0, or his panel says Cancelled or filed.

- **A question.** `type bar-input "Add dark mode"`, `press Enter`, `see alfred-choice`. Under five
  words gets a question with three buttons. `click alfred-choice@2`.
- **A checklist.** Under five words with "tick" in them, such as "Tick my dark mode", get the question
  with three boxes, none ticked and the first marked Recommended. `see alfred-tick`,
  `click alfred-tick@1`, `click alfred-tick@3`, type a word in the bar and press Enter. The draft's goal
  takes in both ticks and the word.
- **A draft.** `see alfred-draft`. It shows a goal, reasoning and done items. `github` has no new issue.
- **File it.** `dblclick alfred-file`, `see alfred-status filed`. `github` has exactly one new issue,
  and `see group:needs_yes/card:905` shows it.
- **Straight to a draft.** `type bar-input "Make the sidebar easy to hide"`, `press Enter`,
  `see alfred-draft`.
- **Several.** Words with "two tickets" in them give two drafts: `see alfred-draft@2`. Each takes its
  own yes: the button says "Yes to 1 of 2", then "Yes to 2 of 2", and only the last press files.
- **Change.** With a draft on show, type more words and press Enter. The goal takes them in.
- **Cancel a change.** Put "slowly" in the words, so he takes 20 seconds. `click alfred-cancel`, then
  `see alfred-file`: the drafts are back.
- **Cancel it all.** With a draft on show, `click alfred-cancel`, `gone alfred-draft`. The panel says
  Cancelled, and `github` is unchanged.
- **He fails.** Put "fail please" in the words, then `see alfred-error`. Ask again and he answers.
- **Change a filed ticket.** `click card:902`, `press s`, `see panel:alfred`,
  `type bar-input "Show it in the menu bar instead"`, `press Enter`, `see alfred-file "Update #902"`,
  `click alfred-file`, `see alfred-status "updated on GitHub"`. `github` shows the new title.
- **Proof.** A `shot` of the question, the draft and the filed line, and `github` before and after.

## Gotchas
- The words are practice words. The question, the draft and the checks on them go through the real
  engine, but what Alfred would really ask or write can't be judged here.
- After Cancel on a change, Cancel and File it do nothing for a moment, on purpose, so a double click
  doesn't lose the drafts.
- After a restart with a draft open, his panel opens by itself. Clicking `open-alfred` then closes it.
- Old drafts stay on show while he changes them, so `see alfred-draft` is true at once. Wait for
  `alfred-file`, or for a word from the new draft.
- Voice mode on: the question has no buttons and no boxes. Answer in the bar.
