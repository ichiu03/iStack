# Conductor dispatch: the first real run

Phase 4 of `docs/plans/conductor-v1.md`. A tiny docs ticket, #37 ("Add a short README to
docs/proof saying what its folders hold"), filed through Alfred, routed, approved and run by the
engine on real Claude Code (2.1.347, `claude-opus-5-5`, effort low). The engine ran from this
branch with a temp store, ledger and settings, and the main checkout as `ISTACK_CHECKOUT` (that
round's code: runs have used private clones, without that variable, since round 4).
Paths below are shortened (`~`, `<temp>`); nothing else is edited.

| Attempt | Started (UTC) | Wall clock | Cost | Outcome |
|---|---|---|---|---|
| 1 | 2026-12-17 15:33:37 | 31 s | $0.25 | `failed`: it pushed its branch but `gh pr create` was denied |
| 2 | 2026-12-17 15:36:47 | 26 s | $0.16 | `pr`: opened #38, ticket moved to `in_review` |

#38 was closed unmerged: it was only the proof.

## What each attempt showed
- **Attempt 1** found three gaps. The first two were fixed before attempt 2 (commit "Conductor
  worker: PR body from a file…"), the third after it:
  - A multi-line `gh pr create --body "…"` was denied, although `Bash(gh pr create *)` is
    allowed. Bash rules split commands on newlines, so the worker now writes the body to a file
    in its outbox (`--add-dir`) and runs `gh pr create --body-file`, on one line.
  - Its commit carried Claude Code's `Co-Authored-By` trailer: `--restricted` ignores the user's
    settings, so the default attribution came back. `--settings` now sets `attribution` to empty
    strings, and the brief says no attribution.
  - In `dontAsk` mode a denial's message doesn't name the command, so the attempt's reason
    repeated boilerplate. The reason and log now name each denied action from the result's
    `permission_denials` (see `attempts.json`: attempt 1's reason is the old form).
  - The engine behaved as designed: the failure was attempt 1 of 2, rerouted at effort high
    (the user's choice of effort low was put back for the retry through `POST
    /conductor/effort`, as in the app), and approved again.
- **Attempt 2**: one Write in the worktree, one in the outbox, `git add`, `git commit`, `git
  push -u origin istack/37/claude-code/2`, `gh pr create --body-file`. No denials, no
  attribution in the commit or the PR body, PR detected by `gh pr list --head`, ledger row
  written from the transcript.

## Files
- `attempt-N.log`: the run log the app shows (`~/.istack/runs/<owner>/<name>/issue-37-N.log`).
- `attempt-N.brief.md`: the brief on the worker's stdin.
- `attempt-N.transcript.jsonl`: the session's transcript, cut to text, tool calls, tool results
  (first 400 characters) and usage.
- `ledger.jsonl`: the two ledger rows the engine wrote (attempt 1 with `pr: null`, `outcome:
  failed`).
- `attempts.json`: the two rows of the store's `attempts` table.
- `sandbox/`: the review fixes' sandbox probes and two more real runs (#53, and #57 after the
  second review), with the worker in Claude Code's sandbox and the engine pushing and opening
  the PR. Since then the worker no longer pushes or runs gh at all, so the commands above are
  those of the first design.
