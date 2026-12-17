# Proof: conductor ticket store and sync (phase 1)

Ticket: #14. Plan: `docs/plans/conductor-v1.md`, criterion 1. Rerun on 2026-12-17 after review
fixes (repo key, `gone`, migration race, 0600, atomicity).

## Real sync of this repo
Run from the worktree with `ISTACK_DB` pointing at a scratch file, through the user's own `gh`
login. #13 was open and labelled at the first run (2026-12-16) and has since closed, so the store
is seeded with #13 as it was then. Sync asks GitHub about it and marks it closed, keeping the row.
The second run changes nothing. The store file is `-rw-------` (0600).

```
# store seeded with #13 as it was at the first run (open, status:triage)
$ pnpm conductor sync
Synced: 2 added, 1 updated, 3 in the store.
ticket               state      github     type       risk       size       title
ichiu03/iStack#2     new        open       research   low        M          Research a risk and complexity rubric with starting routing defaults
ichiu03/iStack#13    new        closed     bugfix     medium     S          Lock settings writes shared by the engine and Alfred's voice-mode.sh
ichiu03/iStack#14    new        open       feature    medium     M          Sync triage issues into the conductor's ticket store

$ pnpm conductor sync   # again
Synced: 0 added, 0 updated, 3 in the store.
ticket               state      github     type       risk       size       title
ichiu03/iStack#2     new        open       research   low        M          Research a risk and complexity rubric with starting routing defaults
ichiu03/iStack#13    new        closed     bugfix     medium     S          Lock settings writes shared by the engine and Alfred's voice-mode.sh
ichiu03/iStack#14    new        open       feature    medium     M          Sync triage issues into the conductor's ticket store
```

The same store through the engine route, from a separately started engine (`pnpm engine`, a
fresh process): nothing added or updated, and the timestamps are the CLI run's. The JSON answer is
shown one line per ticket.

```
$ curl -s -X POST -H "content-type: application/json" -d "{}" http://127.0.0.1:<port>/conductor/sync
repo: ichiu03/iStack added: [] updated: []
ichiu03/iStack#2 new open created_at=2026-12-17T05:06:40.482Z updated_at=2026-12-17T05:06:40.482Z
ichiu03/iStack#13 new closed created_at=2026-12-17T05:06:40.326Z updated_at=2026-12-17T05:06:40.482Z
ichiu03/iStack#14 new open created_at=2026-12-17T05:06:40.482Z updated_at=2026-12-17T05:06:40.482Z
```

## The migration race, before the fix
`engine/test/conductor-concurrency.test.ts` opens one fresh store from 8 processes at once, five
times. Against the first version of `store.ts` (version read outside the lock, one transaction per
migration) it failed both ways the review saw, on separate runs:

```
Error: database is locked
Error: table tickets already exists
```

Taking the lock before re-reading the version fixed "already exists". "Database is locked" was
rarer (about 1 open in 1,400 under load) and came from the switch to WAL: SQLite fails it at once,
without waiting, while another connection writes in the old journal mode. Shown directly:

```
connection A: BEGIN IMMEDIATE (default journal mode)
connection B (5 s busy timeout): PRAGMA journal_mode=WAL -> "database is locked" after 0 ms
```

So the switch retries for up to 5 s, and a second test reproduces that case every time: a child
process holds a write lock for 300 ms while the test opens the store.

## Each test seen failing
Every new test first failed with the store missing (`Cannot find module
'../src/conductor/store.ts'`). Then, on the final code, each behaviour was broken on purpose, one
at a time, and the tests that guard it failed (the code was restored after each):

```
== M1: upsert always writes (not idempotent)
      Tests  4 failed | 58 passed (62)
 FAIL  conductor-route.test.ts › POST /conductor/sync › keeps a ticket's state across an engine restart
 FAIL  conductor-route.test.ts › pnpm conductor sync › syncs through the gh on PATH into ISTACK_DB and prints the tickets
 FAIL  conductor-store.test.ts › sync idempotency (property) › syncing any list of issues twice equals syncing it once, and never deletes
 FAIL  conductor-store.test.ts › syncTickets › changes nothing on a second sync, not even timestamps
== M2: sync never rechecks tickets missing from the list
      Tests  4 failed | 58 passed (62)
 FAIL  conductor-store.test.ts › syncTickets › marks a closed issue closed and keeps its row
 FAIL  conductor-store.test.ts › syncTickets › marks a deleted issue gone, keeps its row, and carries on
 FAIL  conductor-store.test.ts › syncTickets › marks a reopened or relabelled issue open again
 FAIL  conductor-store.test.ts › syncTickets › marks an issue that lost status:triage unlabelled and keeps its row
== M3: store kept in memory (no persistence)
      Tests  5 failed | 57 passed (62)
 FAIL  conductor-route.test.ts › POST /conductor/sync › keeps a ticket's state across an engine restart
 FAIL  conductor-route.test.ts › pnpm conductor sync › syncs through the gh on PATH into ISTACK_DB and prints the tickets
 FAIL  conductor-store.test.ts › ticket state › keeps the store and its WAL files private to the user (0600)
 FAIL  conductor-store.test.ts › ticket state › refuses a store written by a newer schema
 FAIL  conductor-store.test.ts › ticket state › survives closing and reopening the store, and a sync that updates the ticket
== M4: sync resets state on update
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › ticket state › survives closing and reopening the store, and a sync that updates the ticket
== M5: sync rechecks every missing ticket, gone or not
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › syncTickets › asks GitHub about a gone ticket once, not on every later sync
== M6: no limit check
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › syncTickets › refuses a list as long as its limit, rather than miss issues
== M7: setState skips the transition check
      Tests  37 failed | 25 passed (62)
 FAIL  conductor-store.test.ts › ticket state › refuses a transition the state machine doesn't allow, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses approved → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses approved → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses approved → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses approved → needs_user, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses approved → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses awaiting_approval → awaiting_approval, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses awaiting_approval → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses awaiting_approval → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses awaiting_approval → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses awaiting_approval → running, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses in_review → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses in_review → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses in_review → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses in_review → running, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → awaiting_approval, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → needs_user, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses merged → running, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → awaiting_approval, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → needs_user, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses needs_user → running, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses new → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses new → in_review, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses new → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses new → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses new → running, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses running → approved, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses running → merged, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses running → new, changing nothing
 FAIL  conductor-store.test.ts › ticket state › refuses running → running, changing nothing
== M8: sync route skips the JSON check
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-route.test.ts › POST /conductor/sync › needs application/json, like every write
== M9: transaction() loses BEGIN/COMMIT/ROLLBACK
      Tests  2 failed | 60 passed (62)
 FAIL  conductor-store.test.ts › syncTickets › writes nothing from a sync that fails partway through its writes
 FAIL  conductor-store.test.ts › ticket state › lands all of a transaction or none of it
== M10: migration trusts the version read before taking the lock
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-concurrency.test.ts › opening a fresh store from several processes at once › never fails, and leaves one migrated store
== M11: a deleted issue fails the sync
      Tests  2 failed | 60 passed (62)
 FAIL  conductor-store.test.ts › sync idempotency (property) › syncing any list of issues twice equals syncing it once, and never deletes
 FAIL  conductor-store.test.ts › syncTickets › marks a deleted issue gone, keeps its row, and carries on
== M12: sync ignores which repo a ticket belongs to
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › syncTickets › leaves another repo's tickets alone
== M13: store created with default permissions
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › ticket state › keeps the store and its WAL files private to the user (0600)
== M14: a refused open leaves its connection open
      Tests  1 failed | 61 passed (62)
 FAIL  conductor-store.test.ts › ticket state › refuses a store written by a newer schema
== M15: switching to WAL without the retry
      Tests  1 failed | 1 passed (2)
 FAIL  conductor-concurrency.test.ts › switching a fresh store to WAL › waits out another process's write lock instead of failing
```

M7's list is every move `TRANSITIONS` doesn't allow (36 of them), plus the original single case.

## Unit tests
`engine/test/conductor-store.test.ts`, `conductor-route.test.ts` and
`conductor-concurrency.test.ts`, against a fake `gh` (`test-support/github-fake.ts`) and temp
stores, never the real `~/.istack/`:
- adds open triage issues with repo, type, risk, size, state `new` and timestamps
- a second sync changes nothing, not even timestamps; property test over 300 seeded random
  GitHub worlds (issues filed, relabelled, closed, deleted): syncing any list twice equals syncing
  it once, and no row ever disappears
- closed → `closed`; label removed → `unlabelled`; deleted → `gone` (last facts kept, sync carries
  on); reopened → `open` again; rows kept; another repo's tickets untouched
- a gone ticket is asked about once; a failing `gh` leaves the store unchanged; a list at gh's
  limit is refused
- a write that fails partway (a NOT NULL title) leaves the store unchanged, through `transaction()`
  and through a whole sync
- state moves only along `TRANSITIONS` (every disallowed move refused, changing nothing); state
  survives closing and reopening and a sync that updates the ticket
- a store from a newer schema is refused and its connection closed; fresh stores opened from 8
  processes at once never fail, nor while another process holds a write lock; the store and its WAL files are 0600
- the route: syncs and answers, needs `application/json`, answers 500 with gh's error, and keeps a
  ticket's state across an engine restart
- `pnpm conductor sync` (the real script, with a fake `gh` on `PATH` and `ISTACK_DB`) prints the
  tickets and is idempotent
