# Benchmark report: istack against control

Run run-1: 12 cases, 87 attempts. Intervals: bootstrap over cases, 10000 resamples, seed 1.

## Decision

**Keep control.** Decided on minutes per correctly shipped ticket: istack (treatment) against control (reference). Adopt only when every rule holds; otherwise keep the simpler option.

| Rule | Holds | Numbers |
| --- | --- | --- |
| Resolved count at least the reference's minus 1 | yes | 12 of 12 against 10 of 12 |
| No hard regression (always resolved by the reference, never by the treatment) | yes | none |
| Point estimate at least 20% cheaper (ratio ≤ 0.80) | no | ratio 1.31 |
| 90% upper bound below 1.0 | no | 90% interval 0.21 to 6.95 |

Dollars, judged second by the same rule, would adopt:

| Rule | Holds | Numbers |
| --- | --- | --- |
| Resolved count at least the reference's minus 1 | yes | 12 of 12 against 10 of 12 |
| No hard regression (always resolved by the reference, never by the treatment) | yes | none |
| Point estimate at least 20% cheaper (ratio ≤ 0.80) | yes | ratio 0.59 |
| 90% upper bound below 1.0 | yes | 90% interval 0.43 to 0.81 |

## Comparison

- Quality: mean paired difference in resolved rate per case +0.11 (90% interval -0.00 to +0.22, over 12 cases).
- Discordant tickets (a majority of repeats resolved by one arm only): 2, 2 for istack and 0 for control. Exact sign test p = 0.500. With fewer than 6 discordant tickets no split can reach p < 0.05, so this is not evidence of no difference.
- The user's review minutes per correctly shipped ticket: 0.14 min against 0.11 min, ratio 1.31 (90% interval 0.21 to 6.95, over 6 cases).
- Dollars per correctly shipped ticket: $5.16 against $8.78, ratio 0.59 (90% interval 0.43 to 0.81, over 12 cases).
- Hard regressions (always resolved by control, never by istack; read their transcripts): none.

## Per arm

| Arm | Cases | Attempts | Repeats resolved | pass@1 | pass^k (every repeat) | Cases resolved (majority) | Dollars per shipped | Wall clock per ticket | Review min per shipped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| istack | 12 | 43 | 34 of 36 | 94% | 83% | 12 of 12 | $5.16 | 17.4 min | 0.14 (6 timed) |
| control | 12 | 44 | 30 of 36 | 83% | 67% | 10 of 12 | $8.78 | 18.2 min | 0.11 (6 timed) |

## Per case

| Case | istack resolved | istack dollars | control resolved | control dollars | Flags |
| --- | --- | --- | --- | --- | --- |
| g01 | 3/3 | $9.71 | 2/3 | $20.71 |  |
| g02 | 3/3 | $12.06 | 3/3 | $19.52 |  |
| g03 | 2/3 | $27.66 | 1/3 | $43.81 | discordant: istack |
| g04 | 3/3 | $12.77 | 3/3 | $10.18 |  |
| g05 | 3/3 | $8.78 | 3/3 | $17.72 |  |
| g06 | 3/3 | $10.00 | 1/3 | $20.76 | discordant: istack |
| g07 | 3/3 | $14.50 | 3/3 | $12.85 |  |
| g08 | 3/3 | $11.30 | 3/3 | $18.08 |  |
| g09 | 2/3 | $25.47 | 3/3 | $19.66 |  |
| g10 | 3/3 | $14.81 | 2/3 | $40.41 |  |
| g11 | 3/3 | $15.36 | 3/3 | $19.85 |  |
| g12 | 3/3 | $13.13 | 3/3 | $19.72 |  |

## The reviewer against the user

On 12 timed reviews the user said 8 ship, 3 fix, 1 reject. The reviewer agreed on ship or not ship in 8 (67%).

## Cost totals

List-price equivalents from the transcripts, through the ledger's reader and price table; on the subscription these are plan usage, not charges.

| Arm | Attempts | Dollars | Tokens | Wall clock |
| --- | --- | --- | --- | --- |
| istack | 43 | $175.55 | 31,335,675 | 10.4 h |
| control | 44 | $263.27 | 46,993,695 | 10.9 h |
| total | 87 | $438.82 | 78,329,370 | 21.4 h |
