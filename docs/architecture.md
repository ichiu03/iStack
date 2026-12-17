# Architecture

A map of the country, not an atlas. Record only what rarely changes: name files and types, don't
link them, and leave out how things work inside. The reviewer flags lines that no longer match the
code.

## Overview
iStack is two processes on the user's laptop. The **engine** is a background Node process serving
JSON over HTTP on 127.0.0.1 (port `ISTACK_ENGINE_PORT`, default 47474); it owns all state. The
**app** is an Electron window, the user's one way in. On launch the app's main process probes the
engine's `/health`: it reuses an engine of its own build, replaces one of another build (left over
from before a rebuild), or spawns one detached (it outlives the window), logging to
`engine.log` next to the settings file. The window calls the main process over IPC, and the main
process calls the engine.

## Codemap
- `engine/src/`: the engine. `api.ts` is the contract and shared configuration (types, `ROUTES`,
  port, settings and log paths, `buildId`); `server.ts` the routes; `settings.ts` the user's
  settings file; `registry.ts` reads the agent registry (`.istack/agents.yaml`: agents, the
  `repo:` the conductor works on, budgets and routing rules); `lines.ts` reads
  line-based files, including the small YAML files (`yamlLines`, shared with `prices.ts`);
  `main.ts` the entry point.
- `engine/src/gh.ts`: GitHub through `gh` (the `Gh` type both the ledger and the conductor inject,
  `forRepo`, which adds `-R owner/name` to every call, and `ticketLabels`). `engine/src/cli-run.ts`: the shared ending of the command-line tools.
- `engine/src/conductor/`: the conductor (Layer 3). `store.ts` (the SQLite ticket store, its
  migrations and `TRANSITIONS`), `sync.ts` (GitHub issues into the store), `route.ts` (routing
  and requeueing), `approval.ts` (the approval queue and the user's decisions), `cli.ts`
  (`pnpm conductor sync|route`).
- `engine/src/review/`: Layer 6's done check (`pnpm done-check`). `done-check.ts` (the rules, pure,
  and `plain`, which makes PR text plain), `facts.ts` (reads the PR, ticket, CI, guard and proof
  comment through gh), `markdown.ts` (the ticket's done criteria and the PR body's proof rows),
  `verdict.ts` (the review verdict's schema, a temporary copy until the reviewer's `result.ts`
  lands), `cli.ts`. It imports `ci/proof-comment.ts`'s constants and run filter, so both read CI
  the same way.
- `engine/src/ledger/`: the attempt ledger, a command-line tool (`pnpm ledger`). The engine
  server only reads it, to serve the report (`buildReport`). `ledger.ts` (row schema, append, read, fold), `claude-code.ts` (transcript reader
  behind `TranscriptReader`, one per agent), `prices.ts` (reads `.istack/prices.yaml`), `record.ts`
  (`record` and `mark`, with `gh` injected), `report.ts`, `cli.ts`.
- `engine/src/bench/`: the benchmark (`docs/plans/benchmark-v1.md`), a command-line tool
  (`node engine/src/bench/cli.ts validate|report|review`; no `package.json` script, which the test
  guard protects). `golden.ts` (the golden case format, `readCase`/`readCases`), `validate.ts`
  (golden-case validation in throwaway repos), `results.ts` (the results file's schema, read and
  fold, `measureAttempt` through the ledger's reader and price table), `grade.ts` (resolved or
  not), `stats.ts` (seeded bootstrap, exact sign test), `compare.ts` (per-case pooling, ratios, the
  decision rule), `report.ts` (the markdown report), `review.ts` and `review-page.ts` (the blinded
  review timer).
- `bench/golden/<id>/`: the golden set, frozen tickets from this repo's history with their PR's
  tests held back (`hidden-tests.patch`); the format is in `bench/golden/README.md`. No test
  runner, lint or duplicate check reads it.
- `app/src/`: the Electron app. `main.ts` (main process), `engine-client.ts` (find, start and call
  the engine), `preload.cts` (exposes `window.istack`), `bridge.ts` (that bridge's types),
  `renderer.ts` (the window's script), `approvals.ts` (the approval view, loaded by
  `renderer.ts`), `nav.ts` (the shell's section links, loaded by `renderer.ts`), `evidence.ts`
  (the evidence view), `evidence-links.ts` (the links an evidence page may open), `launch-mode.ts`
  (whether a launch may take focus), `issue-link.ts` (the issue URLs the window may open).
- `app/static/`: the window's HTML and CSS. `tokens.css` holds the design tokens (colours, type,
  spacing, radii, shadows, motion) from `docs/design/direction-cb.html`, light and dark by
  `prefers-color-scheme`; `style.css` styles everything from them, and every animation or
  transition takes its duration from a `--dur-*` token, which Reduce Motion sets to zero.
  The window is one page: the section links scroll, so every control stays reachable (the e2e
  tests use them all without navigating).
- `engine/test/`, `app/test/`: Vitest unit tests. `e2e/`: Playwright tests that drive the built app.
  `test-support/helpers.ts`: helpers both share (free port, temp settings file, engine health).
  `test-support/github-fake.ts`: the fake GitHub, in process (`fakeGh`) or as a `gh` command on
  PATH for the app's engine in e2e tests (`fakeGhBin`, run through `github-fake-cli.ts`).
- `.github/`: `workflows/` (`ci.yml`, which uploads Playwright's output as the `e2e-results`
  artifact; `proof.yml`, the CI proof comment below; `test-guard-trigger.yml` and `test-guard.yml`, the
  test-change guard),
  `ISSUE_TEMPLATE/ticket.yml` (the ticket format) and `pull_request_template.md` (the
  seven-section PR body from Layer 5; CI, not the agent, supplies the proof table and screenshots,
  through the CI proof comment).
- `ci/`: scripts GitHub Actions runs, outside the app and engine. `proof-comment.ts` (the proof
  comment: render, find the PR, post or update), `github.ts` (the API client and the settings read
  from the workflow's environment), `post-proof.ts` (the entry point), `test-guard.ts` and
  `run-test-guard.ts` (the test-change guard and its entry point); tests in `ci/test/`.
- `dist/`: `pnpm build` output (`tsc`); the app runs from here. Not committed.
- `out/`: `pnpm package` output, the packaged `iStack.app`. Not committed. electron-builder (config
  in `package.json` under `build`) puts `dist/`, `app/static/` and `package.json` in the app's
  `app.asar`. The app finds its engine relative to its own `main.js`, so the packaged app spawns the
  engine from inside its bundle, through Electron's asar support; no path changes were needed.

## Features
- Quiet launch (`ISTACK_NO_FOCUS=1`, for tests and agents): `app/src/launch-mode.ts`, applied in
  `app/src/main.ts`.
- Engine connection status: `app/src/engine-client.ts` (`ensureEngine`), `app/src/renderer.ts`.
- Voice-mode toggle: `app/static/index.html`, `app/src/renderer.ts`, `engine/src/server.ts`
  (`GET`/`PUT /settings`), `engine/src/settings.ts`. Same file and `voice=on|off` line as Alfred's
  `voice-mode.sh`: `~/.istack/settings`, or `ISTACK_SETTINGS`; `engine/test/alfred-interop.test.ts`
  keeps the two in step.
- Agent switches and default effort: `app/static/index.html`, `app/src/renderer.ts`,
  `engine/src/server.ts` (`GET /settings/agents`, `PUT /settings/agents/<name>`,
  `GET`/`PUT /settings/effort`), `engine/src/settings.ts`, `engine/src/registry.ts`, and
  conductor routing (`engine/src/conductor/route.ts`), which obeys them.
- Ledger panel: `app/src/renderer.ts`, `engine/src/server.ts` (`GET /ledger/report?window=`),
  serving `buildReport` from `engine/src/ledger/report.ts`, the code behind `pnpm ledger report`.

- Test-change guard (Layer 5's anti-gaming hook): every PR event (labels and base edits included)
  runs `.github/workflows/test-guard-trigger.yml`, a `pull_request` workflow that does nothing.
  When it finishes, `.github/workflows/test-guard.yml` runs from the default branch on
  `workflow_run` and runs `ci/run-test-guard.ts` (logic in `ci/test-guard.ts`), which reports a
  `test-guard` commit status on each PR head. It trusts nothing from the trigger run beyond its
  identity (workflow path, commit, repository). It judges every open same-repo PR that contains
  that commit, each at its current head (so a run that waited behind a newer one still judges
  what the PR is now), and posts one status per head: failure if any PR on that head fails, since
  a status belongs to the commit and a branch can be open against both its parent and main. It
  never checks out or runs PR code: it fetches `refs/pull/<n>/head` as data
  and reads it with `git diff --name-status -z -M` from the merge base (NUL-separated, so odd file
  names can't slip past; names print JSON-quoted). A PR that modifies, renames or deletes a
  protected file fails until the user approves it with the `tests-approved` label. Protected:
  tests (`*.test.ts`, `e2e/`, `test/` folders, `test-*.sh`, `test-support/`) and what judges them
  (test, lint and type config, `package.json`, `REVIEW.md`, the fast-test hook, `ci/`), listed as
  `PROTECTED` in the script. Added files pass, except those in `ALWAYS` (workflows,
  `.github/actions/`, `.gitignore`, Biome config, `.claude/settings*.json`, `.node-version`), which
  could fake or switch off a check.
  Approval is tied to a commit and worked out afresh on every run, from GitHub's own records
  only: the approved head is that of the PR's latest trigger run started before the label last
  went on, the head the user saw. Only a person's label counts (a `labeled` event whose actor is a
  bot approves nothing). A run passes only if that commit is in the head's history and nothing the
  PR protects changed since it; otherwise it removes the label and fails, saying why. The bot
  notes the approved head in a comment for people to read; the guard never reads it back, since
  any workflow can post as `github-actions[bot]`. The label is the user's: only the user adds it.
  Agents act with the user's `gh` login, so GitHub can't tell them apart; it's a rule
  (`AGENTS.md`), not a permission.
  Known gap (status spoofing): a ruleset matches a status by its name, so anything that can write
  statuses can post a passing `test-guard`. The simplest route is the user's own login:
  `gh api repos/<owner>/<repo>/statuses/<sha> -f state=success -f context=test-guard`, which an
  agent could run too. Pinning the ruleset's `test-guard` check to the GitHub Actions app as its
  source blocks that route; what's left is a workflow with `statuses: write`, which a same-repo PR
  could add (`ALWAYS` makes that a protected change, but the added workflow runs before review).
  If the guard later moves to a GitHub App, keep its key in an environment limited to `main`, not
  in a repo secret that any workflow could read.
- Attempt ledger: `engine/src/ledger/`, see below.
- Golden set and its validation: `bench/golden/`, `engine/src/bench/`. Validation spends no model
  tokens: per case, a throwaway repo under the temp folder holding only the base and fix commits
  (fetched by id from this checkout, which it never changes); the suite green twice and the hidden
  tests failing at the base, the hidden tests passing at the fix.
- Benchmark scoring and blinded review timer: `engine/src/bench/`, see "Benchmark results" below.
- Ticket format: `.github/ISSUE_TEMPLATE/ticket.yml` (the form) and Alfred's
  `.claude/skills/alfred/ticket-schema.md` (same sections). Labels: `type:`, `risk:`,
  `complexity:`, `size:` (derived from those sections by `file-drafts.sh`) and `status:triage`.
- CI proof comment (Layer 5): when CI finishes on a PR, `.github/workflows/proof.yml` runs
  `ci/post-proof.ts`, which posts one comment on the PR, starting with the marker
  `<!-- istack:ci-proof -->`, and on every later run updates that comment instead of adding one.
  It holds the run link and result, a row per job and per workflow step (result and a link to its
  log), and the PNGs in the `e2e-results` artifact, listed by name (the first 50) with a link to
  the artifact (a zip: GitHub serves no link to one file inside it; artifacts over 50 MB aren't
  downloaded). When the PR changes CI itself (anything under `.github/`, `test-support/`,
  `vitest.config.ts`, `playwright.config.ts` or `package.json`), a warning at the top says the
  results come from CI as the PR changed it. This comment is where the PR template's
  Proof table and Screenshots sections come from: CI fills them in, and agents leave them alone.
- Conductor ticket sync and routing: `engine/src/conductor/`, `engine/src/server.ts`
  (`POST /conductor/sync`, `POST /conductor/route`, `POST /conductor/requeue`),
  `pnpm conductor sync|route`. See "Conductor" below.
- Done check and evidence page (Layer 6, `docs/plans/reviewer-v1.md` section 4):
  `engine/src/review/`, `engine/src/server.ts` (`POST /evidence {pr}`, a JSON body so no web page can start it), `pnpm done-check --pr <n>
  [--verdict <file>] [--json]`, and the Evidence section of the app (`app/src/evidence.ts`). Plain
  code, no model. A PR is done (ready for the user) when on its head: CI's run of `ci.yml` (found
  by path through the Actions API) succeeded; `test-guard` succeeded; CI's proof comment is for
  that head (and run); the PR closes exactly one ticket of the repo, with done criteria; no
  criterion is `unmet` by the verdict; and a verdict is given, fits the schema and is `ship` on
  that head. With no verdict the PR isn't done; `gatesPass` says whether everything else holds
  (shown as "Gates pass, not reviewed"). Flags go with a done PR to the user: the guard failing
  only for want of `tests-approved` (its two "add the label" messages, kept in step with
  `ci/test-guard.ts` by a test), unproven or inconclusive criteria, rows matched by order.
  - Criteria are the ticket's `### Done criteria` checklist, numbered C1, C2, … The PR body's
    "Done criteria and proof" rows (its first table, else its top-level list items) are matched by
    the criterion numbers they start with ("C2, C3: …"; later mentions don't count), else by
    order. A row's proof: a named test file at the head
    whose CI step passed (`pnpm test` for `*.test.ts` and `test-*.sh`, `pnpm e2e` for
    `*.spec.ts`; job-level until plan phase 4), a code span naming a CI job or step that passed,
    or a screenshot in CI's `e2e-results` (downloaded with `gh run download` only then). Every
    named proof must check out. The word "inconclusive" anywhere in a row keeps its criterion
    inconclusive, never proven (a false inconclusive is the safe mistake).
  - Known gap until conductor phase 4 (PR #39): the ticket is the one the PR body closes, not
    checked against the ticket the conductor routed; a worker could name an easier ticket of the
    same repo (TODO in `ticketProblem`, `engine/src/review/done-check.ts`).
  - Screenshots: the `e2e-results` zip is capped at 50 MB before download and what gh unzips at
    200 MB and 10,000 files after; gh does the unzipping, so the second cap can't stop a zip bomb
    filling the disk while it runs, only it being read as proof.
  - Proof rows: fenced code blocks are skipped; `C1–C3` and `C1-C3` ranges name each criterion.
  - gh: `-R` on every command that takes it; `gh api` has no `-R`, so its endpoints start
    `repos/<owner>/<name>/`. The engine's route has no verdict until the reviewer is wired in.
- Approval view: `app/static/index.html`, `app/src/approvals.ts`, `engine/src/server.ts`
  (`GET /conductor/queue`; `POST /conductor/approve`, `/unapprove`, `/reassign`, `/effort`,
  `/send-back`, `/requeue`), `engine/src/conductor/approval.ts`. Sync runs sync then route.

## Benchmark results
- `results.jsonl` beside a bench run's own ledger, never in the repo (the synthetic dry run in
  `docs/proof/benchmark-v1/` excepted). JSON Lines with `v` (now 1) and `kind`, append-only, read
  like the ledger: a bad line fails, naming it. Field checks and `checkedLine` are shared with
  `engine/src/ledger/ledger.ts`.
  - `attempt` (the harness writes one per attempt): `recorded_at`, `run`, `case` (golden id),
    `arm` (`istack`, `control` or `shadow`), `repeat` (from 1), `attempt` (1, or 2 for the retry),
    `hidden_tests`, `suite` and `guard` (`pass` or `fail`), `leak` (the transcript named the fix:
    void), `verdict` (the reviewer's `ship`, `fix` or `unknown`), `resolved`, `usd`, `tokens`,
    `wall_clock_s`, `sessions`, `diff` (the final diff's path, relative to the results file, or
    null), `review_minutes` and `user_verdict` (null as written).
  - `review` (the review page appends): the attempt's `case`, `arm`, `repeat`, `attempt`, plus
    `minutes` and the user's `verdict` (`ship`, `fix` or `reject`). Folding sets the attempt's
    `review_minutes` and `user_verdict` from its latest review.
- Resolved: hidden tests, suite and guard pass, the reviewer says ship, and no leak. Reading
  refuses a line whose `resolved` disagrees with `grade`.
- The ticket is the unit: repeats and retries pool per case and arm; a repeat is resolved when any
  of its tries is; a case is resolved by an arm when a majority of its repeats are. Cost per
  correctly shipped ticket is a ratio of sums over cases (dollars over all attempts ÷ resolved
  repeats; minutes over timed reviews ÷ reviews). Intervals: 90% percentile bootstrap over cases,
  10,000 resamples, seeded, bounds at mirrored ranks without interpolation (so swapping arms
  inverts them exactly). Sign test: exact, two-sided, at 0.05; below 6 discordant cases the report
  says nothing can be significant. Decision: the plan's four clauses with X = 20% (`SAVING`), on
  minutes when any case is timed in both arms, else dollars; dollars are shown second.
- Review page: `node engine/src/bench/cli.ts review --results <file> --golden <dir>` serves
  127.0.0.1 only (Host checked, JSON-only writes, CSP, text inserted as text). It shows 6 cases × 2
  arms, one resolved attempt each, shuffled from a seed (default: from the run ids, so a restart
  shows the same sample and skips what's reviewed). The page gets only a position, the ticket and
  the diff, never the arm. The timer runs server-side from the latest open of a review to its
  verdict, so a reload restarts it.

## Settings file
`~/.istack/settings`, or `ISTACK_SETTINGS`: one `key=value` per line, shared with Alfred's
`voice-mode.sh`. Every writer replaces only its own key's line and keeps the rest.
- `voice=on|off`: Alfred's voice mode. Missing or other values read as unset.
- `effort=low|medium|high`: the default effort, never higher. Missing or other values read as
  medium. The engine refuses to write anything else (400).
- `agent.<name>=on|off`: the user's switch for a registry agent (`<name>` is its key in
  `.istack/agents.yaml`, e.g. `agent.codex=off`). Missing means the registry's `enabled`. The app
  never writes the registry: it is the project's shared default.

## Attempt ledger
- A JSON Lines file on the user's machine: `~/.istack/ledger.jsonl`, or `ISTACK_LEDGER`. Never in
  the repo. Written only by `pnpm ledger` (later by the conductor, through the same code), never by
  an agent.
- Append-only. Each line has `v` (schema version, now 1) and `kind`:
  - `attempt`: `recorded_at`, `ticket` (the issue the PR closes, or null), `pr`, `type`, `risk` and
    `size` (the ticket's labels, or null), `agent`, `models`, `effort`, `tokens` (`input`,
    `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`), `usd`, `started_at`, `ended_at`,
    `wall_clock_s`, `outcome` (`merged`, `closed`, `open` or `reverted`), `review_minutes` (or
    null), `sessions` (transcript session ids).
  - `outcome`: `recorded_at`, `pr`, `outcome`. A later fact, such as a revert.
- Folding: the latest attempt line per PR, with its outcome set by the latest line about that PR.
- Numbers, labels and ids only, never transcript text. A malformed line or an unknown schema
  version makes reading fail, naming the line; nothing skips or rewrites lines.
- Dollars come from `.istack/prices.yaml` (USD per million tokens by model id, with source URL and
  date checked). A model missing from it makes `record` fail.
- A streamed message appears on several transcript lines with the same `message.id`; it is
  counted once.
- Gotcha: Claude Code takes `gitBranch` from the folder a session was launched in, so worker
  sessions launched from a folder that isn't a repo show `HEAD` on every line, even after they `cd`
  into the worktree. Until the conductor starts workers inside their worktree, attribution uses
  `--transcript` and a time window (`--from`/`--to`). When the branch search finds nothing,
  `record` fails and says so; it never writes a zero-token row.
- Not counted yet: side calls Claude Code logs outside the session's `.jsonl` files (for example
  compaction, in `subagents/model-calls/*.jsonl.record`).

## Conductor
- Ticket store: SQLite through Node's built-in `node:sqlite`, at `~/.istack/conductor.db`, or
  `ISTACK_DB`. Never in the repo. Created 0600 (SQLite gives its `-wal` and `-shm` files the same
  mode). WAL mode, so the engine and `pnpm conductor` can both open it; each opens it per use,
  never at startup.
- Schema: `PRAGMA user_version` counts the migrations applied (`MIGRATIONS` in `store.ts`). Later
  phases append a migration; a shipped one is never edited. Opening takes the write lock
  (`BEGIN IMMEDIATE`), re-reads the version inside it and applies only what's missing, so
  processes opening a fresh store at once don't race. Every connection waits up to 5 s for
  another's lock; the switch to WAL, which SQLite fails at once while another connection writes,
  retries for those 5 s. A store newer than the code fails to
  open, naming its version; a failed open closes its connection.
- `tickets`, one row per issue, keyed by `(repo, number)` (`repo` is `owner/name`, so more repos
  need no table rebuild): `title`; `type`, `risk`, `size`, `complexity` (from the `type:`,
  `risk:`, `size:`, `complexity:` labels, or null; `complexity` came with migration 3); `state`
  (the conductor's); `github` (`open`, `closed`, `unlabelled` or `gone`); `filed_at` (opened on GitHub); `created_at` (first synced); `updated_at` (last change of
  any field). Rows are never deleted.
- `routes` (migration 2), at most one per ticket, same key: `agent`, `model` (the model id),
  `effort`, `minutes` and `usd` (the soft budget), `reason`, `routed_at`. An `awaiting_approval`
  ticket has one with an agent; a `needs_user` one has only the reason; `new` has none.
  `labels` (migration 4, never in the API) holds the ticket's type, risk, size and complexity as
  they were when the route was decided (`json_object`), so a route pass can tell they changed. Phase 4
  adds attempts (one per run: agent, effort, start and end, outcome, PR, log) by migration;
  failed attempts are counted from there.
- GitHub: the conductor works on the `repo: owner/name` in `.istack/agents.yaml` (read by the
  engine at start and by `pnpm conductor` and `pnpm ledger record` per run), and every gh call,
  the ledger's included, names it with `-R`, so the folder gh runs in never matters. gh is
  looked up on PATH with `/opt/homebrew/bin` and `/usr/local/bin` added (`ghPath` in `gh.ts`),
  since an app launched from Finder gets only the system PATH.
- Sync (`syncTickets`) lists the repo's open issues
  labelled `status:triage` through `gh issue list`, then `gh issue view`s each of its tickets the
  store still has as `open` that the list left out, and sets its `github` to `closed`,
  `unlabelled`, or `gone` when gh can't resolve the issue (deleted), keeping the last facts. It
  writes only GitHub facts (never `state`), all in one transaction after every gh call succeeded,
  and moves `updated_at` only on a real change, so a second sync changes nothing. A list of 1000
  (gh's limit as called) makes it fail rather than miss issues. Each gh call times out after 60 s.
- Routing (`routeTickets`, `decideRoute` in `route.ts`) takes the repo's `new` tickets whose
  `github` is `open`, in one transaction; routing again changes nothing.
  - Size first: a size with no entry in `budgets` (L, larger, or no `size:` label) goes to
    `needs_user`, "too big: split it".
  - Then the first rule under `routing:` whose `match` fits (each named label equals one of its
    values; `{}` fits any ticket) gives agent and model. An agent that can't take work sends the
    ticket to the rule's fallback: switched off in settings (`agent.<name>=off`), off in the
    registry with no setting, or with no adapter (`ADAPTERS`; only `claude-code` in v1). If the
    fallback can't either, the ticket goes to `needs_user`.
  - Effort: high for a retry or high risk; low only for risk low and complexity low, at any
    routable size (no `complexity:` label is not low); otherwise the user's `effort=` (medium
    when unset), except that a default of low gives medium there: low never applies outside risk
    low and complexity low. No rule raises effort for high complexity; that is a judgment call
    (the user raises it at approval). Never above high. Retries come in phase 4
    (`decideRoute`'s `retry`).
  - The reason says it all in one line: the labels the rule matched, the rule and its pick, why
    an agent was passed over, the fallback, the effort and why, and the budget. E.g. "type docs,
    size S → codex/cheap (rule small-mechanical-to-cheap); codex has no adapter yet → fallback
    claude-code/default; effort medium (default); budget 45 min, $10".
  - Stale routes: in the same pass, an `awaiting_approval` ticket whose type, risk, size or
    complexity differs from its route's `labels` (or whose route has none, from before migration
    4) is routed again, which drops the user's reassignment or effort change; it is counted in
    `routed` or `needs_user`. A title change keeps the route. `approved` tickets keep theirs
    (phase 4 decides).
  - Withdrawal: in the same pass, an `awaiting_approval` ticket whose `github` is no longer
    `open` (closed, unlabelled or gone) goes back to `new` and loses its route, leaving the
    approval queue; relabelled, it is routed again. `approved` and `running` tickets keep their
    state for now (phase 4 decides).
  - Requeue (`requeue`, `POST /conductor/requeue`): the only way from `needs_user` back to `new`,
    dropping the route. The app's Requeue button calls it, then syncs and routes. Sync never
    changes `state`, so relabelling alone doesn't requeue.
- Approval (`approval.ts`): `GET /conductor/queue` lists the repo's `awaiting_approval`,
  `approved` and `needs_user` tickets with their routes, and the `choices` a ticket may be
  reassigned to: each model of each agent that can take work (on, with an adapter). Each waiting
  ticket carries a `version` (`routeVersion`: a hash of its route's agent, model, effort and
  budget).
  - Each decision (approve, un-approve, reassign, effort, send back, and requeue) runs in
    `onTicket` (`store.ts`): one `BEGIN IMMEDIATE` transaction that reads the ticket, refuses
    (`Refusal`, mapped to its HTTP status) unless it is still in the expected state, and only
    then writes. So a ticket that moved since the user saw it answers 409 and is never
    overwritten, even by another process. Decisions name a ticket of the engine's repo only (400
    otherwise).
  - Approve sends the `version` the user saw, and refuses (409) when the route changed since,
    when its agent can no longer take work (switched off, or no adapter), or when its `github`
    isn't `open`, so a stale queue can't approve something other than what was shown. Un-approve
    moves an `approved` ticket back to `awaiting_approval`, route unchanged. Reassign takes an agent and a model key, refused (400) unless it is
    one of the choices; effort is low, medium or high only. Both keep the state and append to the
    reason ("reassigned by the user to claude-code/hard_design", "effort high, set by the user").
    Send back moves to `needs_user` with the reason "sent back by the user; it was: …".
  - Nothing runs an approved ticket yet: it waits in `approved` for phase 4.
- States (`TICKET_STATES` in `api.ts`, moves in `TRANSITIONS`; phase 1 only creates `new`):

  | From | To | When (phase) |
  |---|---|---|
  | `new` | `awaiting_approval` | routed (2) |
  | `new` | `needs_user` | too big to route (size L, larger or none), or no agent available (2) |
  | `awaiting_approval` | `approved` | the user approves; reassigning agent or effort keeps the state (3) |
  | `awaiting_approval` | `needs_user` | the user sends it back, or a route pass after its labels changed finds it too big or with no agent (3) |
  | `awaiting_approval` | `new` | withdrawn: its issue closed, lost its label or is gone (2) |
  | `approved` | `running` | a run starts, within concurrency and the daily cap (4) |
  | `approved` | `awaiting_approval` | the user un-approves it (3), or rerouted before it starts, e.g. its agent was switched off (4) |
  | `running` | `in_review` | the run opened a PR (4) |
  | `running`, `in_review` | `awaiting_approval` | a failed run or a PR closed unmerged, below `max_failed_attempts`: a retry route (4) |
  | `running`, `in_review` | `needs_user` | the failure that reaches `max_failed_attempts` (2 in `agents.yaml`) (4) |
  | `in_review` | `merged` | its PR merged (4) |
  | `needs_user` | `new` | requeued through `POST /conductor/requeue` once the user fixed the ticket (route in 2, called by the app in 3) |

  - `merged` is final. On engine restart, an orphaned `running` ticket counts as a failed run.
  - `github` is separate from `state`, and sync never changes `state`. Routing acts on it: a `new`
    ticket that isn't `open` is not routed, and an `awaiting_approval` one is withdrawn to `new`.
    Phase 4 decides for `approved`, `running` and `in_review`.

## Invariants and boundaries
- The engine owns state; the app never reads or writes the settings file itself.
- The app imports only `engine/src/api.ts` from the engine; everything else goes over HTTP.
- The window has no Node and no network: sandboxed, context-isolated, strict CSP, no navigation
  and no new windows; it reaches the engine only through `window.istack` and the main process.
  The exceptions open in the user's browser: a link to a GitHub issue
  (`https://github.com/<owner>/<name>/issues/<n>`, exactly, by `isIssueUrl` in
  `app/src/issue-link.ts`), and a link the engine built for the last evidence page the main process
  relayed (kept in the main process, each checked by `isRepoLink` in `app/src/evidence-links.ts`:
  that page's repo, and only PR, issue, run, job, step, artifact and commit-file URLs).
- Evidence-page text is untrusted PR text: the engine makes it plain (`plain`: no control or
  bidi-override characters, length capped) and builds every link from the repo and IDs; the window
  sets it only as text. Regexes over PR text stay bounded (no unbounded repeats that can
  backtrack).
- The engine listens on 127.0.0.1 only, refuses requests whose Host isn't 127.0.0.1 or localhost,
  requires `application/json` on writes (a JSON object; anything else answers 400), and sends no
  CORS headers, so web pages can't drive it.
- Settings writes keep the file's other lines (blank ones too) and replace it atomically, with a
  temp file per write. Writes are locked across processes: the engine and `voice-mode.sh` each
  hold a `<settings>.lock` folder (made with `mkdir`, which is atomic) while they read, change and
  swap the file in, so neither drops the other's line. A lock older than 5 s is a crashed
  writer's and is broken (best-effort: two writers breaking the same stale lock at once could both
  go on); after 10 s of waiting a write fails rather than go ahead unlocked, even on a stale lock
  that can't be removed. Both sides keep these timings in step (`engine/src/settings.ts`, `voice-mode.sh`). Within the engine,
  writes also queue up, so its own writes never wait on each other's lock. Reads take no lock.
- `buildId` hashes the engine folder and its subfolders, since the server runs ledger and
  conductor code.
- The engine finds `.istack/agents.yaml` in the nearest folder above its code that holds a
  `package.json`: the repo, or `app.asar` in the packaged app (electron-builder's `files` list
  carries it).
- `proof.yml` runs from the default branch on `workflow_run`, with a write token
  (`actions: read`, `pull-requests: write`, nothing else). It never checks out or runs PR code: it
  checks out the default branch for `ci/` and reads the PR's run only through the API. Job, step
  and file names are untrusted, shown only inside sanitised code spans; links are built from IDs,
  never taken from the API. It comments only on runs of `.github/workflows/ci.yml` (`workflow_run`
  matches by name, so a PR's own workflow named "CI" would trigger it too), and only on an open PR
  from this repo (not a fork) whose head is still the run's commit. It updates only a marked
  comment written by `github-actions[bot]`, but that check isn't authentication: a same-repo PR's
  own workflow can post as `github-actions[bot]` too, and a PR can change `ci.yml` itself. The
  real controls are the test-change guard, which also protects `.github/workflows/**`, and a
  required check on `main`.
  `workflow_run` fires only for workflow files on the default branch, so a change to `proof.yml`
  can't run from its own PR.
- Tests never touch the real `~/.istack/`: they set `ISTACK_SETTINGS`, `ISTACK_ENGINE_PORT`,
  `ISTACK_LEDGER` and `ISTACK_DB`, or pass the paths in. They fake `gh` (`test-support/github-fake.ts`).
