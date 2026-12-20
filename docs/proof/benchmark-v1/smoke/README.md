# Smoke run (one case, one repeat, both arms, at most $5)

The first one ran on macOS on 2026-12-19 and is inconclusive: no packages were preinstalled, graded
tests couldn't use 127.0.0.1, and the run cap left one arm without its retry. Runs now happen in a
container (`docs/architecture.md`, "Benchmark container"). Not run there yet.

To run it, the user, in their own terminal, from the main checkout on `main`:

```sh
brew install orbstack && open -a OrbStack   # once; any Docker engine will do
bench/container/run.sh check                # once; must end in PASS (no token, no model)
claude setup-token                          # prints a token; copy it, it isn't saved anywhere
bench/container/run.sh run --cases port-flake --repeats 1 --cap-usd 11 --attempt-usd 2.5 --attempt-minutes 20 --concurrency 1
```

The check shows that agents' commands and graded code can't reach this Mac's own 127.0.0.1, where
iStack's engine listens. No Linux CI run can show that, so don't run the benchmark if it fails.

`run.sh` asks for the token with a hidden prompt: don't put it on a command line. The run spends at
most about $10: $2.50 for each of two attempts in each arm. The cap is $11 because an attempt can end
a message past its own, and at $10 that could refuse one arm its retry. With `--cap-usd 5` a retry would fit for neither or only one, and the report would say
"Inconclusive".

Then read the report (no container or token needed):

```sh
node engine/src/bench/cli.ts report --results ~/.istack/bench/<run-id>/results.jsonl
```

Why an attempt failed is in `grade/<attempt>.log` in that folder. Copy the run's `results.jsonl`,
`run.json` and logs here only after checking them for private details.
