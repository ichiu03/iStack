## What and why
Adds `docs/proof/README.md`: one bullet per subfolder of `docs/proof/`, naming the feature it proves. Test ticket for the conductor's headless run in a private clone. Closes #59

## Done criteria and proof
- `docs/proof/README.md` exists with one bullet per subfolder: pass. It lists all eight folders (alfred-v1, conductor-approval, conductor-routing, conductor-store, ledger-v1, mac-app, scaffold, ui-toggles), with names taken from each folder's README heading. `scaffold/` has no README, so its line comes from its two screenshots.
- No other file changes: pass. The commit touches only `docs/proof/README.md`.
- `pnpm test` and `pnpm lint` run once each:
  - `pnpm test`: **fail (couldn't run properly).** The pre-script `pnpm install` failed because the sandbox blocks the pnpm store lock. The Alfred shell tests then failed because `mktemp` was denied in the sandbox temp folder ("Operation not permitted"), and one risk test failed ("path no rule covers keeps its stated risk"). These failures come from the environment, not from this docs-only change.
  - `pnpm lint`: **fail (couldn't run).** The install failed the same way, then `biome: command not found` (exit 127) because dependencies were missing.

## Proof table

## Screenshots or video

## Test changes
None

## Risk and rollback
Low: one new docs file, no code. Roll back by reverting this PR.

## Out of scope
The folders' own files. I left the test and lint failures alone, as the ticket says, because they come from missing dependencies and the sandbox.
