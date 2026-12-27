# Mistakes

One line per mistake, newest last, so a repeat shows and earns a check (global `CLAUDE.md`,
"Mistakes become checks"). Check: what stops it now, as high as fits on the ladder of the code itself (its design
and types), a lint rule or a hook, and a test; the one proposed and waiting; or why none fits.

| Date | What went wrong | Caught by | Check |
|---|---|---|---|
| 2026-12-21 | A review's copy deleted its `.git` while git's detached maintenance still wrote there, so the review was lost (and `bench-judge` flaked). | CI on #105, a docs-only PR | `engine/test/git-maintenance.test.ts` |
| 2026-12-24 | A reviewer cleaned up with `pkill -f "<name>" -P 1`. macOS's `pkill` reads no options after the first pattern, so `-P` and `1` became patterns, and it stopped every program of the user's with a "1" in its command line. | Another session, whose run it stopped | Proposed, waiting for the user: a hook that blocks `pkill` and `killall` in agents' commands. Until then, briefs say to stop only what you started, by its saved process id. |
