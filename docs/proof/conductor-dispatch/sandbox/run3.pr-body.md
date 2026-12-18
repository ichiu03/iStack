## What and why
Adds `docs/proof/README.md`: one bullet per subfolder naming the feature it proves. A test ticket for the conductor's headless sandbox run. Closes #57

## Done criteria and proof
- `docs/proof/README.md` exists with one bullet per subfolder: pass. It lists all eight (`alfred-v1`, `conductor-approval`, `conductor-routing`, `conductor-store`, `ledger-v1`, `mac-app`, `scaffold`, `ui-toggles`), checked against a glob of `docs/proof/`.
- No other file changes: pass. The commit touches only `docs/proof/README.md`.

## Proof table
<!-- CI fills this in. -->

## Screenshots or video
<!-- CI fills this in. -->

## Test changes
None.

## Risk and rollback
Low: one new docs file, no code. Roll back by reverting this PR.

## Out of scope
The folders' own files. `scaffold/` has no README, so its bullet comes from its two screenshot names.