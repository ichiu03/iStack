### Goal

The window's title says how many tickets wait for the user, such as "iStack (3)".

### Why

The user leaves iStack behind other windows and looks at the title to see whether anything needs them.
Out of scope: the Dock badge, notifications.
Decided: the number is left out when nothing waits, because a (0) reads like an alert (the user).
Guesses: failed tickets count too, since they wait for the user as well.

### Done criteria

- [ ] With three tickets waiting, the title is "iStack (3)". Check: an e2e test that reads the title
- [ ] With none waiting, the title is "iStack". Check: the same e2e test, after the last one is approved

### Risk

medium

### Risk reason

Other behaviour changes: what the window shows. Can be undone.

### Depends on

none

### Size

S

### Complexity

low
