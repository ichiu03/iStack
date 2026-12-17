# Mutation runs: each test seen failing

The done check was written before its tests, so each test was proven by breaking the code it
covers and watching it fail. `mutate.py` applies one change at a time to the sources, runs the
named test files, records which tests fail, and restores the file. Run it from the repo root:
`python3 docs/proof/done-check/mutate.py "$PWD" /tmp/mutants.json` (`ONLY=<name>` runs one).

Final run on 2026-12-17, branch `istack/done-check/claude-code` at 5cbf55f: 34 of 34 caught (a
mutant is caught when at least one test fails).

| Mutant | Tests failing |
|---|---|
| CI failure counted as success | 1 |
| CI runs not matched by path or repo | 2 |
| guard label-only failure not recognised | 3 |
| every guard failure treated as label-only | 1 |
| a row with no proof counts as proven | 1 |
| a missing row counts as proven | 2 |
| a named test needn't be at the head | 1 |
| a test's CI step needn't pass | 1 |
| a screenshot needn't be in e2e-results | 1 |
| inconclusive ignored | 5 |
| inconclusive read anywhere in a row | 1 |
| criterion numbers read anywhere in a row | 1 |
| stale verdict accepted | 1 |
| non-ship verdict accepted | 2 |
| unparseable verdict accepted | 1 |
| unmet criterion ignored | 1 |
| proof comment not required | 2 |
| stale proof comment accepted | 1 |
| bot authorship of the proof comment not checked | 1 |
| PR with no ticket accepted | 2 |
| order matching not flagged | 1 |
| no-verdict not flagged | 1 |
| plain() keeps control characters | 3 |
| plain() doesn't cut length | 1 |
| guard link taken from target_url | 1 |
| CRLF not normalised | 1 |
| HTML comments kept | 1 |
| tables not read | 1 |
| continuation lines dropped | 2 |
| rows always matched by order | 5 |
| unbounded path regex (backtracking) | 1 |
| link rule: no repo prefix check | 1 |
| link rule: no round-trip check | 3 |
| pageLinks keeps other repos' links | 1 |

History: on the first run three mutants survived (HTML comments kept, the unbounded regex, the
link round-trip check); each got a test. A dot-segment check in the link rule was redundant with
the round-trip check, so it was removed rather than tested. The two row-reading fixes found by
running the check on PR #73 itself were tested first (both tests failed before the fix).

The e2e test was checked the same way: rendering the PR's claim with `innerHTML` instead of as
text made "the evidence view shows a PR's criteria, proof, gates and result, PR text as text" fail
(the hostile `<img>` was parsed, so the text it expects was missing).
