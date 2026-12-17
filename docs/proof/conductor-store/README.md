# Proof: conductor ticket store and sync (phase 1)

Ticket: #14. Plan: `docs/plans/conductor-v1.md`, criterion 1.

## Real sync of this repo's open triage issues (2026-12-16)
Run from the worktree with `ISTACK_DB` pointing at a scratch file, through the user's own `gh`
login. The second run changes nothing.

```
$ pnpm conductor sync
Synced: 3 added, 0 updated, 3 in the store.
ticket     state      github     type       risk       size       title
#2         new        open       research   low        M          Research a risk and complexity rubric with starting routing defaults
#13        new        open       bugfix     medium     S          Lock settings writes shared by the engine and Alfred's voice-mode.sh
#14        new        open       feature    medium     M          Sync triage issues into the conductor's ticket store

$ pnpm conductor sync   # again
Synced: 0 added, 0 updated, 3 in the store.
ticket     state      github     type       risk       size       title
#2         new        open       research   low        M          Research a risk and complexity rubric with starting routing defaults
#13        new        open       bugfix     medium     S          Lock settings writes shared by the engine and Alfred's voice-mode.sh
#14        new        open       feature    medium     M          Sync triage issues into the conductor's ticket store
```

The same store through the engine route, from a separately started engine (`pnpm engine`, a
fresh process): nothing added or updated, and `created_at`/`updated_at` are the first run's. The
JSON answer is shown one line per ticket.

```
$ curl -s -X POST -H "content-type: application/json" -d "{}" http://127.0.0.1:<port>/conductor/sync
added: [] updated: []
#2 new open created_at=2026-12-17T04:46:54.717Z updated_at=2026-12-17T04:46:54.717Z
#13 new open created_at=2026-12-17T04:46:54.717Z updated_at=2026-12-17T04:46:54.717Z
#14 new open created_at=2026-12-17T04:46:54.717Z updated_at=2026-12-17T04:46:54.717Z
```

The store's schema version after the run: `PRAGMA user_version` = 1.

## Each new test seen failing
Every new test first failed with the store missing (`Cannot find module
'../src/conductor/store.ts'`). Then each behaviour was broken on purpose, one at a time, and the
tests that guard it failed (the code was restored after each):

```
== M1: upsert always writes (not idempotent)
 FAIL  conductor-route.test.ts › POST /conductor/sync › keeps a ticket's state across an engine restart
 FAIL  conductor-route.test.ts › pnpm conductor sync › syncs through the gh on PATH into ISTACK_DB and prints the tickets
 FAIL  conductor-store.test.ts › syncTickets › changes nothing on a second sync, not even timestamps
 FAIL  conductor-store.test.ts › sync idempotency (property) › syncing any list of issues twice equals syncing it once, and never deletes
      Tests  4 failed | 16 passed (20)
== M2: sync never asks about tickets missing from the list
1
 FAIL  conductor-store.test.ts › syncTickets › marks a closed issue closed and keeps its row
 FAIL  conductor-store.test.ts › syncTickets › marks an issue that lost status:triage unlabelled and keeps its row
 FAIL  conductor-store.test.ts › syncTickets › marks a reopened or relabelled issue open again
      Tests  3 failed | 17 passed (20)
== M3: store kept in memory (no persistence)
 FAIL  conductor-route.test.ts › POST /conductor/sync › keeps a ticket's state across an engine restart
 FAIL  conductor-route.test.ts › pnpm conductor sync › syncs through the gh on PATH into ISTACK_DB and prints the tickets
 FAIL  conductor-store.test.ts › ticket state › survives closing and reopening the store, with sync keeping it
 FAIL  conductor-store.test.ts › ticket state › refuses a store written by a newer schema
 FAIL  conductor-store.test.ts › ticket state › refuses a store written by a newer schema
      Tests  4 failed | 16 passed (20)
== M4: sync resets state on update
      Tests  20 passed (20)
== M4: sync resets state on update
 FAIL  conductor-store.test.ts › ticket state › survives closing and reopening the store, and a sync that updates the ticket
      Tests  1 failed | 19 passed (20)
== M5: sync re-asks about every missing ticket, gone or not
 FAIL  conductor-store.test.ts › syncTickets › asks GitHub about a gone ticket once, not on every later sync
      Tests  1 failed | 19 passed (20)
== M6: no limit check
 FAIL  conductor-store.test.ts › syncTickets › refuses a list as long as its limit, rather than miss issues
      Tests  1 failed | 19 passed (20)
== M7: setState skips the transition check
 FAIL  conductor-store.test.ts › ticket state › refuses a transition the state machine doesn't allow, changing nothing
      Tests  1 failed | 19 passed (20)
== M8: sync route skips the JSON check
 FAIL  conductor-route.test.ts › POST /conductor/sync › needs application/json, like every write
      Tests  1 failed | 19 passed (20)
```

## Unit tests
`engine/test/conductor-store.test.ts` and `engine/test/conductor-route.test.ts`, against a fake
`gh` (`test-support/github-fake.ts`) and temp stores, never the real `~/.istack/`:
- adds open triage issues with type, risk, size, state `new` and timestamps
- a second sync changes nothing, not even timestamps; property test over 300 seeded random
  GitHub worlds: syncing any list twice equals syncing it once, and no row ever disappears
- closed → `github: closed`; label removed → `github: unlabelled`; reopened → `open` again; rows
  kept
- a gone ticket is asked about once, not on every sync; a failing `gh` leaves the store unchanged;
  a list at gh's limit is refused
- state moves only along `TRANSITIONS`; state survives closing and reopening the store and a sync
  that updates the ticket; a store from a newer schema is refused
- the route: syncs and answers, needs `application/json`, answers 500 with gh's error, and keeps a
  ticket's state across an engine restart
- `pnpm conductor sync` (the real script, with a fake `gh` on `PATH` and `ISTACK_DB`) prints the
  tickets and is idempotent
