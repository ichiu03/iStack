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
