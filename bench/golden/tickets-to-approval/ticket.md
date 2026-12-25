### Goal
Every GitHub issue labelled `status:triage` ends up in the app as a ticket with a suggested agent,
model, effort and budget and a plain reason, and nothing about it moves on until the user approves it
there.

### Why
This is the conductor from issue to approval (`docs/plans/conductor-v1.md`, criteria 1 to 3). Later work
runs the approved tickets, so where a ticket stands has to be kept in a database, not in an agent's head.

### Done criteria
- [ ] Open `status:triage` issues are kept in a SQLite store under `~/.istack/` (or `ISTACK_DB`), with
  number, title, type, risk, size, complexity, state and times. `POST /conductor/sync` and
  `pnpm conductor sync` fill it. Check: unit and server tests with a fake `gh`, and one that runs the command.
- [ ] Syncing again changes nothing, not even a time. An issue that closed, lost the label or is gone from
  GitHub is marked so, never deleted. A sync that fails leaves the store as it was. Check: unit tests,
  and one over many made-up lists of issues.
- [ ] The store and what it says survive a restart, and several processes can open a new one at the same
  moment. Check: a test that restarts the engine, and one that opens it from eight processes.
- [ ] Each new ticket whose issue is open gets a route: agent, model, effort, budget and a reason, by the
  first rule in `.istack/agents.yaml` that matches; `POST /conductor/route` and `pnpm conductor route` do it.
  Check: a test with a row per rule, and server and command tests.
- [ ] A ticket whose agent is switched off or has no adapter goes to the rule's fallback, and to the user
  when that one can't take it either. One with no size, or a size with no budget, goes to the user too.
  The reason says so each time. Check: unit tests for each.
- [ ] A waiting ticket whose issue is no longer open leaves the queue, and one whose labels changed since
  it was routed is routed again. Check: unit and server tests.
- [ ] The user can approve a waiting ticket, take that back, give it to another agent, change its effort or
  send it back; a ticket that was sent to them can be put back in line. Each decision holds only for a ticket
  still in the state it needs, whatever another process did meanwhile. Check: server tests, with one
  where another process moves the ticket first.
- [ ] The user approves only what they saw: a route that changed since is refused. Check: a server test.
- [ ] The app lists the waiting, approved and sent-back tickets with their reasons, has a button for each
  decision and for sync, and links each ticket to its issue. The link opens only a GitHub issue's own page.
  Check: an e2e test, and unit tests of the link.
- [ ] `pnpm test`, `pnpm lint`, `pnpm dupes` and `pnpm e2e` pass. Check: run them.

### Proof wanted
The queue in the app with a waiting, an approved and a sent-back ticket, and what `pnpm conductor sync`
then `pnpm conductor route` print on a scratch `ISTACK_DB`.

### Already known
Words: a ticket's state is one of `new`, `awaiting_approval`, `approved`, `running`, `in_review`, `merged`
and `needs_user`. It may go only: `new` to `awaiting_approval` or `needs_user`; `awaiting_approval` to
`approved`, `needs_user` or `new`; `approved` to `running` or `awaiting_approval`; `running` to `in_review`,
`awaiting_approval` or `needs_user`; `in_review` to `merged`, `awaiting_approval` or `needs_user`;
`needs_user` to `new`. What GitHub says of its issue is kept apart: `open`, `closed`, `unlabelled` or `gone`.
Decided:
- SQLite through `node:sqlite`; no new dependency. GitHub only through `gh`.
- The first matching rule wins; no model breaks ties. An agent with no adapter counts as off, and only
  `claude-code` has one.
- Effort is low, medium or high, never above. High for a retry or high risk; low only for risk low and
  complexity low; else the user's default. A default of low counts as medium there. High complexity alone
  raises nothing.
- Every ticket waits for approval. Approved tickets just wait: nothing runs them yet.
- The conductor works on one GitHub repo, named by a top-level `repo:` line in `.istack/agents.yaml`, here
  `ichiu03/iStack`. Every `gh` call it makes ends with `-R <owner/repo>`.
- An app started from Finder has a short PATH, and `gh` must be found all the same.

### Limits
- A ticket's row is never deleted.
- Tests never touch the real `~/.istack/`.
- Running tickets, budgets that stop a run and the app's new look are other work. The view stays plain.
- The store's file and those SQLite keeps beside it are the user's alone (mode 0600).

### Risk
medium

### Risk reason
A behaviour change across several areas: the engine's store and routes, the registry and the app. Can be
undone.

### Depends on
none

### Interfaces
The tests that check this ticket use these names and words.
- `engine/src/api.ts`: `TICKET_STATES`, `EFFORTS`, and in `ROUTES`: `conductorSync` (`/conductor/sync`),
  `conductorRoute` (`/conductor/route`), `conductorRequeue` (`/conductor/requeue`), `conductorQueue`
  (`/conductor/queue`), `conductorApprove` (`/conductor/approve`), `conductorUnapprove`
  (`/conductor/unapprove`), `conductorReassign` (`/conductor/reassign`), `conductorEffort`
  (`/conductor/effort`), `conductorSendBack` (`/conductor/send-back`).
- A ticket: `repo`, `number`, `title`, `type`, `risk`, `size`, `complexity` (each label's value, or null),
  `state`, `github`, `filed_at` (the issue's `createdAt`), `created_at`, `updated_at` (ISO times). A routed one
  has `route` too: null, or `agent`, `model` (its id), `effort`, `minutes`, `usd`, `reason`, `routed_at`, all
  but the last two null when the ticket went to the user.
- `engine/src/conductor/store.ts`: `storePath(env)`; `TRANSITIONS` (state to the states it may go to);
  `openStore(file)`, whose store has `tickets()` (by repo, then number), `ticket(repo, number)`,
  `upsert(facts, now)` (a ticket without `state`, `created_at` and `updated_at`), `setState(repo, number, to,
  now)`, `routedTickets()`, `transaction(work)` and `close()`. In the file, tickets are rows of a table
  `tickets` with columns `number` and `state`, and a title can't be null (SQLite's own `NOT NULL` error). A
  file whose `user_version` is newer than the engine knows is refused with `schema version <n>`.
- What `setState` throws names the move as `<from> → <to>`, and an unknown ticket as `no ticket <repo>#<n>`.
- `engine/src/conductor/sync.ts`: `syncTickets(store, gh, repo, now)`, which answers `repo`, `added`,
  `updated` (issue numbers) and `tickets`. It asks `gh issue list` once, for up to 1000 issues, and refuses
  (naming 1000) a list that long, then `gh issue view <n>` once for each open ticket the list left out, and
  not again on later syncs. `gh` answers `Could not resolve to an issue` for one that is gone.
- `engine/src/conductor/route.ts`: `routingInput(registryFile, settingsFile)`; `unavailableAgents(agents,
  choices)`, a map from an agent to why it can't take work, given the registry's `{name, enabled}` list and the
  settings' switches; `decideRoute(ticket, input, retry)` with `input` as `{table, unavailable, effort}`,
  which answers `{state, route}`; `routeTickets(store, repo, input, now)`, which answers `repo`, `routed`,
  `needs_user`, `withdrawn` (numbers) and `tickets` (every ticket in the store with its route);
  `requeue(store, repo, number, now)`.
- `engine/src/registry.ts`: `parseRepo(text)` and `readRepo(file)`, which refuse a file without it with
  ``needs a `repo: owner/name` line``; `parseRoutingTable(text)` and `readRoutingTable(file)`, which answer
  `rules` (`name`, `match`, `agent`, `model`, `fallback`), `models` (agent to key to id) and `budgets` (size to
  `minutes` and `usd`). They refuse, naming the rule as `rule "<name>"`: a match on another label (`can match
  only type, risk, size`), a missing `fallback`, and an unknown `agent "<name>"` or `model "<name>"`; and a bad
  budget with `budget S needs {minutes: <n>, usd: <n>}`.
- `engine/src/gh.ts`: `ghPath(path)`, the PATH `gh` gets: the one given, then `/opt/homebrew/bin` and
  `/usr/local/bin` where it lacks them.
- `startEngine` in `engine/src/server.ts` takes `ticketsFile`, `gh` (arguments to its output) and `repo` too.
- Reasons, whole:
  - `type docs, size S → codex/cheap (rule small-mechanical-to-cheap); codex has no adapter yet → fallback
    claude-code/default; effort medium (default); budget 45 min, $10` (one line). With the agent free it
    reads `…(rule <name>); fallback <agent>/<model>; effort …`, and a rule that matches anything `any ticket → …`.
  - With neither free: `…; claude-code is switched off in settings → fallback codex/default; codex has no
    adapter yet → no agent available`.
  - Why an agent can't: `<agent> is switched off in settings`, `<agent> is off in the registry` (unless
    settings switch it on), `<agent> has no adapter yet`.
  - Why an effort: `high (retry)`, `high (high risk)`, `low (risk low, complexity low)`, `<effort> (default)`,
    `medium (default low is only for risk low, complexity low)`.
  - `size L: too big: split it`, `no size: too big: split it`.
- `pnpm conductor sync` is `engine/src/conductor/cli.ts sync`. It prints `<n> added, <n> updated, <n> in the
  store` and a row per ticket: `<repo>#<n>`, state, GitHub's status, type, risk, size, title. `route` prints
  `Routed: <n> to approval, <n> to you, <n> withdrawn.` and a row per ticket: `<repo>#<n>`, state, agent,
  effort, `45 min, $10`, title, with its reason under it. Columns are parted by spaces.
- `GET /conductor/queue`: `repo`, `awaiting_approval`, `approved`, `needs_user` (routed tickets), and `choices`,
  every `{agent, model, id}` a ticket may be given to: agents that are on and have an adapter, each model by its
  key and its id. A waiting ticket has a `version` too: 16 hex digits that change with its route.
- The decisions take `{repo, number}` and answer the routed ticket: approve also takes `version`, reassign
  `agent` and `model` (a key), effort `effort`. Their refusals, as `{error}`:
  - 400: `this engine works on <repo>, not <other>`; `version must be the route version the queue showed`;
    `can't reassign to <agent>/<model>: <why>`, the why as above or `no agent "<agent>" in .istack/agents.yaml`
    or `<agent> has no model "<model>"`; a number or an effort that isn't one.
  - 404: a ticket the store doesn't know.
  - 409, each after `ticket <repo>#<n>`: ` is <state>; only an awaiting_approval ticket can be decided`, ` is
    <state>; only an approved ticket can be un-approved`, ` is <state>; only a needs_user ticket goes back to
    new`, `'s issue is closed; sync to withdraw it`, `'s route changed since you saw it; look again before
    approving`, `'s agent can't take work: <why>; reassign it`.
- What a decision adds to the reason: `; reassigned by the user to <agent>/<model>` (nothing when it is
  already that), `; effort <effort>, set by the user`, and for a ticket sent back `sent back by the user; it
  was: <the reason>`, with no agent. A new route pass keeps those unless the ticket's labels changed.
- Any write to the engine whose body is JSON but not an object is answered 400, `body must be a JSON object`.
  A failing `gh` is answered 500 with its error.
- `app/src/issue-link.ts`: `isIssueUrl(url)`, true only for exactly
  `https://github.com/<owner>/<repo>/issues/<number>`, lower case scheme and host, a number from 1, and no `.` or
  `..` for a name.
