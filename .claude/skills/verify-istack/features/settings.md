# Settings and looks

One panel sets how iStack looks and works: three looks, voice mode, which agents take work, and
the agents' names. Every change is saved at once and is still there after a restart.

## Sub-features
- `look` changes the whole window at once and keeps the open ticket.
- `switches` turns voice mode, merging by itself, the daily money limit, testing the final check and each
  agent on or off.
- `models` changes the model and effort of each of Claude's roles.
- `names` adds and removes agents' names, and puts the first ones back.
- `sync` asks GitHub for tickets now.

## How to get to it (user POV)
- Click the sliders button at the right of the bar.
- Tab to it and press Enter. Escape closes it.

## Driving it with drive.ts
Preconditions:
- A fresh run in midnight.

- **Open.** `click bar-settings`, `see panel:settings`.
- **A look.** `click settings-look:arcade`, `attr window data-look arcade`, `shot arcade`. The same with
  `kitchen`. `settings` says `look=kitchen`.
- **A switch.** `click settings-toggle:voice`, `attr settings-toggle:voice aria-checked true`. `settings`
  says `voice=on`.
- **The daily money limit.** `see panel:settings "not a charge"`,
  `attr settings-toggle:daily_limit aria-checked true`, `click settings-toggle:daily_limit`,
  `attr settings-toggle:daily_limit aria-checked false`. `settings` says `daily_limit=off`.
- **Testing the final check.** `see panel:settings "wrong on purpose"`,
  `attr settings-toggle:planted aria-checked true`, `click settings-toggle:planted`,
  `attr settings-toggle:planted aria-checked false`. `settings` says `planted=off`.
- **A model.** `see settings-role:builder "Building"`. Its two lists are the system's own, so changing one is
  left to `e2e/roles.spec.ts`.
- **A name.** `type settings-name-input "Zelda"`, `press Enter`, `see settings-name:Zelda`. Then
  `click settings-name-remove:Zelda`, `gone settings-name:Zelda`.
- **A bad name.** `long settings-name-input 300`, `press Enter`, `see settings-names-error`. It says how
  long a name may be.
- **Still there.** `restart`, `attr window data-look kitchen`, `click bar-settings`,
  `attr settings-toggle:voice aria-checked true`.
- **Smallest window.** In each look: `size 1100 720`, `fits`, `shot`, with the panel open and closed.
- **Proof.** A `shot` in each look, and `settings`.

## Gotchas
- A switch takes a moment to save. Give `attr` the value to wait for, or you read the old one.
- The panel scrolls, so a picture shows only part of it. Names are at the end.
- Test ids are the same in every look, but headings aren't ("Name tags", "Agents' names").
- In kitchen, `fits` also fails when the whole room has slid sideways. That is the app, not the recipe:
  take a `shot` and report it with the steps before it.
- Turning on `auto_merge` changes what quitting does: see [merge-report.md](merge-report.md).
