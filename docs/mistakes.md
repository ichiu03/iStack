# Mistakes

One line per mistake, newest last, so a repeat shows and earns a check (global `CLAUDE.md`,
"Mistakes become checks"). Check: the hook, lint rule, test or CI step added, the one proposed and
waiting, or why none fits.

| Date | What went wrong | Caught by | Check |
|---|---|---|---|
| 2026-12-21 | A review's copy deleted its `.git` while git's detached maintenance still wrote there, so the review was lost (and `bench-judge` flaked). | CI on #105, a docs-only PR | `engine/test/git-maintenance.test.ts` |
