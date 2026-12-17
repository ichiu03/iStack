# Proof: conductor routing with reasons (phase 2)

Ticket: #17. Plan: `docs/plans/conductor-v1.md`, criterion 2. Run on 2026-12-17.

## Real sync and route of this repo
Run from the worktree with `ISTACK_DB` and `ISTACK_SETTINGS` pointing at scratch files (never the
real `~/.istack/`), through the user's own `gh` login. #17 (this phase's ticket) was the repo's
only open `status:triage` issue. A medium-risk M feature matches only the `default` rule, so it
goes to `claude-code` with the default effort and the M budget. Routing a second time changes nothing.
The store file is `-rw-------` (0600).

```
$ pnpm conductor sync
Synced: 1 added, 0 updated, 1 in the store.
ticket               state              github     type       risk       size       title
ichiu03/iStack#17    new                open       feature    medium     M          Route each new ticket to an agent, effort and budget, with a plain reason
$ pnpm conductor route
Routed: 1 to approval, 0 to you, 0 withdrawn.
ticket               state              agent        effort  budget        title
ichiu03/iStack#17    awaiting_approval  claude-code  medium  120 min, $25  Route each new ticket to an agent, effort and budget, with a plain reason
    any ticket → claude-code/default (rule default); fallback codex/default; effort medium (default); budget 120 min, $25
$ pnpm conductor route
Routed: 0 to approval, 0 to you, 0 withdrawn.
ticket               state              agent        effort  budget        title
ichiu03/iStack#17    awaiting_approval  claude-code  medium  120 min, $25  Route each new ticket to an agent, effort and budget, with a plain reason
    any ticket → claude-code/default (rule default); fallback codex/default; effort medium (default); budget 120 min, $25
```

## From another folder, with the PATH an app launched from Finder gets
`gh` isn't on that PATH (the last command shows it), yet sync finds it in Homebrew's folder and
works on the `repo:` named in `.istack/agents.yaml`, passing `-R` on every call, from a folder that
isn't a git repo.

```
$ cd <another folder>; env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin node <repo>/engine/src/conductor/cli.ts sync
Synced: 0 added, 0 updated, 1 in the store.
ticket               state              github     type       risk       size       title
ichiu03/iStack#17    awaiting_approval  open       feature    medium     M          Route each new ticket to an agent, effort and budget, with a plain reason
exit 0
$ env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin sh -c "command -v gh"
exit 1
```

## Tests
Each new test was seen failing first: before the code existed, and again against a deliberate
break of the behaviour it covers (for example: last rule wins, the fallback check skipped, the
settings switch ignored, `-R` dropped, Homebrew's folders dropped, the size check skipped, routes
not stored, no withdrawal, requeue from any state, complexity ignored or not synced).

| Criterion | Test (`engine/test/`) |
|---|---|
| A route per rule; first match wins | `conductor-routing.test.ts` "routing rules": one row per rule in `.istack/agents.yaml`, plus first-match and all-fields cases, and the budget by size |
| Off and no-adapter fallbacks, reason says so | `conductor-routing.test.ts` "fallbacks": no adapter (the exact reason), switched off in settings, off in the registry |
| Agent and fallback both unavailable → `needs_user` | `conductor-routing.test.ts` "fallbacks", and `conductor-route.test.ts` "obeys the user's agent switches" |
| Effort: medium default, high for high risk and retries, low exactly for risk low and complexity low at any size (a user default of low gives medium elsewhere), no rule for high complexity, never above high | `conductor-routing.test.ts` "effort", including a property test that checks the whole rule over every label, retry and default combination |
| Too big (L, larger, no size, or a size naming an inherited property like `constructor`) → `needs_user` | `conductor-routing.test.ts` "too big" |
| The registry's `repo:`, match keys, budgets, agents and models are checked | `conductor-routing.test.ts` "repo" and "routing table" |
| Routes stored, state moves, survive a restart | `conductor-routing.test.ts` "routing the store", and `conductor-route.test.ts` "keeps stored routes across an engine restart" |
| Migration from a v1 store | `conductor-routing.test.ts` "store migration" |
| Engine route and `pnpm conductor route` | `conductor-route.test.ts` `POST /conductor/route`, `POST /conductor/requeue`, "pnpm conductor route" |
| `-R` on every gh call, the ledger's too; gh found from Finder | `conductor-routing.test.ts` "gh"; the conductor's fake gh (`test-support/github-fake.ts`) and the ledger's (`ledger-record.test.ts`) refuse any call without `-R` |
| Withdrawal and requeue | `conductor-routing.test.ts` "withdraws ..." and "requeues ..." |
