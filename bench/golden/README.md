# Golden set

Frozen tickets from this repo's own history, for the benchmark in `docs/plans/benchmark-v1.md`.
Each folder is one case. No test runner, lint or duplicate check reads this folder.

## A case
`<id>/` (the id is a slug, never the issue or PR number):
- `ticket.md`: the issue body as filed, verbatim. One edit is allowed and logged in `meta.yaml`
  (`ticket_edit`): an appended "Interfaces" section naming modules, exports, routes or settings
  that the hidden tests use but the ticket didn't state.
- `hidden-tests.patch`: the tests the real PR added or changed (the FAIL_TO_PASS set), as new
  files under `test/__golden__/`, so the patch applies cleanly on top of any arm's result. Each
  file is the PR's version at its head commit, with only its paths rewritten to point back to
  where it lived. Test helpers the PR added or changed come along; `test/__golden__/vitest.config.ts`
  runs them whatever the checkout's own config includes, with a 30 s timeout for a busy machine.
  A PR test file that already passes at the base commit tests nothing new and is left out.
- `meta.yaml`, a fixed shape: `key: value` lines and `key:` lists of `  - item` lines, whole-line
  comments only (`engine/src/bench/golden.ts` reads it):
  - `id`, `source_pr`, `source_issue`
  - `base_commit`: the merge base the PR was cut from; every arm starts here
  - `fix_commit`: the PR's merge commit
  - `type`, `risk`, `size`, `complexity`: the issue's labels (`unlabelled` if it had none)
  - `frozen`: the date
  - `hidden_tests`: shell commands, run from the checkout root after `pnpm install` and
    `git apply hidden-tests.patch`; each must fail at the base commit and pass at the fix
  - `hidden_test_sources`: where each hidden file came from
  - `flaky_tests`: full names of base-suite tests that flake, or that can't pass in grading's sandbox
    whatever the attempt did (`notes` says why; validation runs outside it, so only a whole run in the
    container shows one); they're left out of the suite runs and never used to grade. A test in a
    `describe` is named as Vitest prints it, with ` > ` between the parts; any other separator matches
    nothing, so the test still runs
  - `ticket_edit`, `left_out` (PR tests not used, and why), `notes` (fairness caveats)

The whole existing suite at the base commit (`pnpm test`) is the PASS_TO_PASS set.

### A big ticket
One outcome built as several changes that need each other, in three parts or more. Its folder is the
same but for this:
- `ticket.md` is written for the case, in the form of today's tickets
  (`.claude/skills/alfred/ticket-schema.md`), as the issues are in an older one or asked for a part only:
  the goal, checks that pass or fail, the proof wanted, what is known and real limits, never how to build
  it. "Interfaces" is there too, with every name and sentence the hidden tests need. `ticket_edit` says
  what it was written from.
- `meta.yaml` has `parts` in place of `hidden_tests`: `<name>: <command>` items, one per part that can be
  checked by itself. Each must fail at the base commit and pass at the fix, and `-t` must match a test, as
  Vitest passes when it matches none.
- `earlier_prs`, when several PRs in a row built it, oldest first: `#<pr>, issue #<issue>, merged as <commit>`
  items (`no issue` for one without). `source_pr` and `fix_commit` are the last one's, `base_commit` is
  where the first was cut from. An attempt may make the protected changes of each, and naming any of
  them voids it.
- `source_issue: none` for a PR without an issue (any case may say so). `base_commit` is then the main
  branch just before the merge when the PR was cut from an older one.

An attempt is told only the ticket: neither the parts nor that they are checked one by one.

A case is immutable once frozen. A fix makes a new case id: the old one with `-2` (then `-3`), and
`notes` saying what changed and why.

## Retired cases
`retired/<id>/` holds the cases a fix replaced, moved there unchanged. Only folders directly in
`bench/golden/` are read, so a retired case is in no run or validation. To review an old run that
used one, pass `--golden bench/golden/retired`.

| Retired | Replaced by | Why |
|---|---|---|
| `conductor-approval`, `conductor-routing`, `conductor-store`, `port-flake` | the same id with `-2` | 2026-12-22: the suite held a test whose helper fails under load, whatever the attempt did (`notes` in each) |

## Validation
Before every benchmark run, with no model tokens:

```bash
bench/container/run.sh validate [--only <id,id>] [--concurrency <n>] [--keep]
```

That is in the container runs happen in; `node engine/src/bench/cli.ts validate` does it without.

Each case gets a throwaway repo in a temp folder (never this checkout or `~/.istack/`) holding
only its base and fix commits. At the base commit the suite must pass twice and the hidden tests
must fail; at the fix commit the hidden tests must pass. The suite runs with 60 s test and hook
timeouts instead of Vitest's 5 s: older commits predate the suite's fixes for a busy machine, and
a timeout judges speed, not behaviour. Tests with their own timeout keep it; a timing test that
still flakes goes in `flaky_tests`. It prints a table and exits 1 if any case fails. A failing case is skipped and reported, never patched quietly. Cases run in parallel, by
default a third of the cores' worth (each suite uses several).
