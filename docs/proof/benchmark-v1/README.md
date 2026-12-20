# Benchmark v1 proof

Phase 3 (scoring and report) dry run, on synthetic results only: no model ran.

- `synthetic-results.jsonl`: a seeded synthetic run (12 cases × 3 repeats × 2 arms, a retry after
  each failed try), as the harness will write it. From `dryRun()` in
  `test-support/bench-fixtures.ts`.
- `dry-run-report.md`: its report. No reviews are timed, so it decides on dollars.
- `review-view.jpg`: the blinded review page on that run (review 1 of 12; the arm is hidden).
- `synthetic-results-reviewed.jsonl`: the same run after clicking through all 12 reviews in that
  page, which appended 12 `review` lines. The minutes are seconds of clicking, not real reviews.
- `dry-run-report-reviewed.md`: its report, which now decides on minutes and shows dollars second,
  and the reviewer's agreement with the (clicked) verdicts.

Regenerate:

```sh
node test-support/bench-synth-cli.ts <dir>
node engine/src/bench/cli.ts report --results <dir>/results.jsonl --out report.md
node engine/src/bench/cli.ts review --results <dir>/results.jsonl --golden <dir>/golden
```

## Phase 2: harness and isolation
- `harness/`: the e2e proofs against a fake `claude` (`engine/test/bench-harness.test.ts`), and
  `mutate.py`, which breaks each guarded piece in turn (the decoy, the history-free clone, the
  push block, the `gh` block, the clean config, the run cap, the leak scan, the attempt caps,
  hidden tests only after the run; and after PR #81's review: the live engine's files and the
  other attempt's temp folder in the sandbox's deny lists, grading's sandbox and the home folders
  it hides, the fix-reachable refusal and its error line, the leftover-process sweep, stopping a
  run, the secret scan, the home-folder check on `--repo`/`--golden`/`--root`, and the leak scan
  ignoring Edit and Write content; and after the re-check: `deny default` and the named escapes
  (`open`, `pbpaste`, `osascript`), `--ignore-scripts`, grading's process groups, sweep and
  stopping, and a second Ctrl-C), runs the test that should catch it and restores the file.
  Grading's sandbox is macOS only, so its hostile-commit test (a commit whose suite reads a decoy
  in the home folder and connects to a local listener) runs only there: CI is Linux.
  `mutate.out` is its output: every mutant fails its test. Re-run with
  `python3 docs/proof/benchmark-v1/harness/mutate.py [name …]` from a clean tree.
- `smoke/`: the one real smoke run (one case, one repeat, both arms, $5 cap), see its README.
