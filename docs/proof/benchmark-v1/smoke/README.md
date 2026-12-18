# Smoke run (one case, one repeat, both arms, at most $5)

Not run yet: it needs `CLAUDE_CODE_OAUTH_TOKEN`. Each attempt gets an empty `CLAUDE_CONFIG_DIR`,
and Claude Code keys its stored login (the macOS Keychain entry too) to that folder, so the
user's login doesn't carry over (https://code.claude.com/docs/en/authentication, "Credential
management"). The harness refuses to start without the token.

To run it, the user (in their own terminal):

```sh
claude setup-token            # prints a one-year token; it isn't saved anywhere
export CLAUDE_CODE_OAUTH_TOKEN=<token>
node engine/src/bench/cli.ts run --cases port-flake --repeats 1 --cap-usd 5 --attempt-usd 2.5 --attempt-minutes 20 --concurrency 1
```

`--attempt-usd 2.5` keeps both arms' first attempts within the $5 cap (a block starts only when
the cap covers both at full cap; a retry only when what's left covers it). Then copy the run's
`results.jsonl`, `run.json` and logs here from `~/.istack/bench/<run-id>/`, after checking them
for private details.
