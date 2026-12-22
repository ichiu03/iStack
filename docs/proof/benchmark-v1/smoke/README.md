# Smoke run (one case, one repeat, both arms, about $21 at most)

The first one ran on macOS on 2026-12-19 and is inconclusive: no packages were preinstalled, graded
tests couldn't use 127.0.0.1, and the run cap left one arm without its retry. Runs now happen in a
container (`docs/architecture.md`, "Benchmark container"). Not run there yet.

To run it, the user, in their own terminal, from the main checkout on `main`:

```sh
brew install orbstack && open -a OrbStack   # once; any Docker engine will do
bench/container/run.sh check                # once; must end in PASS (no token, no model)
claude setup-token                          # prints a token; copy it, it isn't saved anywhere
bench/container/run.sh run --cases port-flake-2 --repeats 1 --cap-usd 21 --attempt-usd 2.5 --attempt-minutes 20 --concurrency 1
```

The check shows that agents' commands and graded code can't reach this Mac's own 127.0.0.1, where
iStack's engine listens. No Linux CI run can show that, so don't run the benchmark if it fails.

`run.sh` asks for the token with a hidden prompt: don't put it on a command line.

What it can spend: up to two attempts in each arm at $2.50 each, and the AI reviewer's verdict on
each attempt that passes the other checks, at most $2.50 a review (the lower of port-flake-2's S
review budget, $5 under `review:` in `.istack/agents.yaml`, and `--attempt-usd`). That is
4 × $2.50 + 4 × $2.50 = $20. The cap is $21 because an attempt can end a message past its own:
the block starts by reserving both first attempts and their reviews, (2.50 + 2.50) × 2 = $10, and
the second arm's retry needs $5 free after both first attempts and their reviews (up to $10) and
the first retry's reservation ($5): 21 − 10 − 5 = $6, so each first attempt may overrun by up to
$0.50. With the old $11 cap the block would start, but a retry could find only $1 free and be
refused, and the report would say "Inconclusive". Reviews are counted in the run's cap and
reported on their own, never in an arm's dollars.

The cap only decides what may start, so the run can end a little past $21: caps are checked on
each message, so an attempt can end about one message past its own, and a review is stopped by
Claude Code's `--max-budget-usd`, which can also end a message past it. Expect at most about $21.

What it will probably spend: about $6 to $9, an estimate (no real attempt's cost is recorded
yet). Assume each first attempt uses most of its $2.50, as an Opus session on an S ticket may; a
real review of a small PR cost $0.53 (`docs/proof/reviewer-core/`), so say $0.50 to $1 for each
attempt that passes: 2 × $2.50 + 2 × $0.75 ≈ $6.50. A retry adds up to $2.50 and, if it passes,
its review, so a run with one retry is nearer $9.

Then read the report (no container or token needed):

```sh
node engine/src/bench/cli.ts report --results ~/.istack/bench/<run-id>/results.jsonl
```

Why an attempt failed is in `grade/<attempt>.log` in that folder. Copy the run's `results.jsonl`,
`run.json` and logs here only after checking them for private details.
