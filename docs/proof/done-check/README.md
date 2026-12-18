# Done check proof (reviewer-v1 phase 3, ticket #64)

Real runs of `pnpm done-check` from branch `istack/done-check/claude-code` on 2026-12-17 (re-run
after the review fixes), against
merged PRs of this repo, read live from GitHub through `gh`:

- `pr-56.txt`: PR #56 (closes #52). Not done, gates pass, not reviewed: CI, `test-guard` and the
  proof comment pass on its head; C2 and C3 are proven (named test files at the head whose
  `pnpm test` step passed, and named CI steps); C1's row names no test, step or screenshot, so it
  is unproven and flagged; its rows carry no C-numbers, so they were matched by order (flagged);
  with no review verdict it isn't done (plan rule 4).
- `pr-35.txt`: PR #35 closes no ticket, so it has no done criteria to check: not done.
- `pr-56-verdict-sample.txt` and `pr-56-verdict-stale-sample.txt`: PR #56 with `--verdict`, using
  the hand-written sample verdicts `verdict-56-sample.json` (ship on the head: done, flagged) and
  `verdict-56-stale-sample.json` (ship on another commit: not done, stale). They are not reviews;
  no reviewer exists yet.
- `evidence-pr-56.png`: the app's Evidence view on PR #56, the built app with the real `gh`.
- `evidence-e2e-fake-pr.png`: the same view in the e2e test, on a fake PR whose row holds hostile
  text (shown as text).
- `mutants.md` and `mutate.py`: each test seen failing, by breaking the code it covers.
