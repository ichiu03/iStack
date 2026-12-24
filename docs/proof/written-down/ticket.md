---
title: Show sleepers in the catch-up report, with a nudge
type: feature
---
### Goal
The catch-up report ("What you missed") lists the sleepers in a group of their own. A nudge at the top of that
group names the oldest one and what it is stuck on.

### Why
Tickets that wait for another ticket go quiet and the user forgets them. Today they are under "Being worked
on", which says what each waits for but not for how long, and that group is left out of a report with no news.
How waiting and the report work: `docs/architecture.md`, "Waiting for other tickets" and "Catch-up report".

Words:
- Sleeper: a ticket that has sat waiting for another ticket for more than a week.
- Nudge: one line that names the oldest sleeper and says what it's stuck on.
- Stray: a ticket the user filed by hand on GitHub, one that never went through Alfred.

Out of scope: strays. One is never a sleeper, and is shown where it is today. iStack can't always tell one yet:
a ticket filed from the app's bar carries Alfred's hidden mark, one filed on a call carries none.

Decided:
- The nudge is at the top of the sleepers' group, not of the whole report.
- The group shows on quiet days too, when nothing else has happened.
- Sleepers move out of "Being worked on".
- The week counts from when the ticket started to wait, not from the user's yes, because a ticket they approve
  late has already been forgotten.
- iStack never drops or closes a sleeper by itself, however old. A tool once closed a month of the user's ideas
  on its own, and they never want that again.

Guesses:
- A ticket started to wait when it was filed, if it named the other ticket then or iStack can't tell; else when
  iStack first saw that it did.
- A sleeper that also needs something from the user, such as a yes, is in the group and under "Waits for you".
- Oldest first. Of two equally old, the lower number is first, and is the one the nudge names.
- The nudge reads like: "#8, Say what the app does, has waited 12 days for #7, Name the app." When #7 itself
  needs the user, it says that too.
- A ticket that waits for a stray can be a sleeper.
- With no sleepers, neither the group nor the nudge shows. With some, a quiet report doesn't say "You're all
  caught up."
- A ticket filed on a call before this is built has no mark, so it counts as a stray.

### Done criteria
- [ ] A ticket that went through Alfred, hasn't started, and has waited more than 7 days for a ticket that
  hasn't merged is in the sleepers' group, with what it waits for and for how many days, and not under "Being
  worked on". At exactly 7 days it isn't there yet. Check: new tests in `pnpm test`.
- [ ] The week counts from when it started to wait, whenever the yes came: a ticket approved today that has
  waited 8 days is a sleeper, and one that was edited 2 days ago to wait for another isn't. Check: new tests in
  `pnpm test`.
- [ ] A sleeper that needs the user's yes is in the group and still under "Waits for you", with its
  recommendation. Check: a new test in `pnpm test`.
- [ ] The nudge is one line at the top of the group, names the oldest sleeper and what it is stuck on, and of
  two equally old names the lower number. Check: new tests in `pnpm test`.
- [ ] A report with no other news still shows the group and its nudge, and doesn't say "You're all caught up."
  With no sleepers there is no group and no nudge. Check: new tests in `pnpm test`.
- [ ] A ticket filed by hand is never in the group, even one filed with the repo's ticket form, and one Alfred
  files is told apart from it, whether filed on a call or from the bar. Check: new tests in `pnpm test`, with the
  fake `gh`.
- [ ] A sleeper a year old is still in the group, and nothing iStack did closed its issue or changed its labels
  or state. Check: a new test in `pnpm test`, on every call made to the fake `gh`.
- [ ] The tickets and reports iStack already has are still there and can be read, and the version of iStack
  before this change still opens its data. Check: a new test in `pnpm test`, and a real run of the version before
  on data written by the new one, with its output in the PR.
- [ ] The group and the nudge can be read in all three looks. Check: a new test in `pnpm e2e`, with a picture of
  each look.

### Risk
medium

### Risk reason
"Other behaviour changes" and "changes across several areas" in `.istack/risk.yaml`: the report, the window and
how Alfred files. Not "migrations": it only adds to what iStack keeps. Can be undone.

### Depends on
#130

### Size
M

### Complexity
medium
