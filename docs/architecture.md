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
`engine.log` next to the settings file. After spawning it trusts only the engine it spawned (same
pid and build on `/health`); if that engine doesn't answer in time, or another one answers, it
stops the spawned engine's process group, so nothing is left running unowned. The window calls the main process over IPC, and the main
process calls the engine.

## Codemap
- `engine/src/`: the engine. `api.ts` is the contract and shared configuration (types, `ROUTES`,
  port, settings and log paths, `buildId`); `server.ts` the routes; `settings.ts` the user's
  settings file; `names.ts` cleans the user's list of agents' names and picks from it; `registry.ts` reads the agent registry (`.istack/agents.yaml`: agents, the
  `repo:` the conductor works on, the daily limit and routing rules); `roles.ts` says which model and effort each
  of Claude's roles runs on ("Models and effort"); `lines.ts` reads
  line-based files, including the small YAML files (`yamlLines`, shared with `prices.ts`);
  `main.ts` the entry point.
- `engine/src/gh.ts`: GitHub through `gh` (the `Gh` type both the ledger and the conductor inject,
  `forRepo`, which adds `-R owner/name` to every call, and `ticketLabels`). `engine/src/cli-run.ts`: the shared ending of the command-line tools.
- `engine/src/conductor/`: the conductor (Layer 3). `store.ts` (the SQLite ticket store, its
  migrations and `TRANSITIONS`), `sync.ts` (GitHub issues into the store), `route.ts` (routing
  and requeueing), `approval.ts` (the approval queue and the user's decisions), `dispatch.ts`
  (claiming an approved ticket for a run), `run.ts` (`Runner`: starts, watches, stops and settles
  runs through their agent's adapter), `worker.ts` (the worker port every adapter implements),
  `workers.ts` (the adapters this engine has: `WORKERS`, `ADAPTERS`), `claude-adapter.ts` (the
  Claude Code adapter: clone, launch, log, stop, PR, usage), `check.ts` (the registry check),
  `isolation.ts` (the engine's mirror of a repo, a run's private clone, and the snapshot,
  checks and push of its branch), `secrets.ts` (the secret scan of what a run pushes),
  `electron.ts` (Electron's download for a copy of a repo), `evidence.ts` (what a run showed, taken and checked),
  `evidence-kept.ts` (where it is kept, and for how long), `proof-brief.ts` (the brief's part that asks for it),
  `proof-desk.ts` (opens the app for a worker on a Mac), `package-desk.ts` (adds the packages a worker asks for; its
  program is `engine/src/packages/add.ts`), `asks.ts` (the look at what either is asked), `prove-tool.ts` (a run's copy of the tool that opens a web app), `copies-tool.ts` (the same of `engine/src/copies/copies.ts`, by which helpers build side by side),
  `browser.ts` (Playwright and its browser, downloaded once), `skill-edit.ts` (a worker's edit of the skill that proves its change),
  `claude-worker.ts` (Claude Code's flags, allowed list, sandbox, environment and stream-json),
  `brief.ts` (the worker's brief), `past-mistakes.ts` (its part on logged mistakes), `playbooks.ts` (pstack: a run's copy, and the brief's
  part on it), `outside.ts` (whether the engine's own GitHub call failed for a
  reason outside the run), `handed-in.ts` (what a worker says of its ticket and of other problems,
  made safe to show), `delete.ts` with its child `delete-child.ts` (the one way a copy, or any folder agents' code wrote in, is deleted),
  `unsaved.ts` with `copy-files.ts`, `git-folder.ts` and `fingerprint.ts` (what a copy holds that isn't on GitHub; its files, but for those made again; what is in its git folder that git didn't put there), `packages.ts` (which `node_modules` an install makes), `preinstall.ts` (the engine's own install, and its limits), `cleanup.ts` (`Cleanups`: the watch that deletes what a finished ticket left),
  `traces.ts` (where its runs' things are), `cleanup-rows.ts` (its `left_copies`, `left_saved` and
  `cleanup_failures` tables), `leftovers.ts` ("Clean up old leftovers"), `kept-rows.ts` (the `saved_work`, `save_points` and `spotted` tables), `left-out.ts` (what a save of a run's work
  leaves out, and why), `put-back.ts` (that work back in the next run's clone), `pstack-steps.ts` (its
  part on the two pstack skills every run follows), `public-text.ts` (a PR's text made public),
  `decision-log.ts` (a run's decision log: taken, checked and read), `decision-rows.ts` (its
  `decision_logs` table),
  `reviews.ts` (`Reviews`: the watch that has each in-review PR
  reviewed), `again.ts` (a ticket's next try, last look, and when neither starts by itself),
  `again-rows.ts` (its `yeses`, `yeses_before_picks`, `agreed`, `agreed_before`, `last_looks`, `resumed_runs`, `own_commits` and `left_conversations` tables), `conversations.ts` (where a
  ticket's conversation is kept), `cloud-adapter.ts` (the Claude Code adapter's run on GitHub's machines),
  `cloud-kept.ts` (what an engine keeps of one on disk), `private-file.ts` (files for the user alone), `cloud-parcel.ts` (all a run is
  asked, encrypted), `cloud-send.ts` (the step that sends a run's work while it works), `cloud-names.ts` (under which names),
  `cloud-saves.ts` (what the engine takes of that), `cloud-key.ts` (`pnpm cloud-key`), `cloud-strays.ts` (runs GitHub lists too late),
  `cloud-words.ts` (a conversation cut to its words), `needs-mac.ts` (how a ticket says it needs the Mac), `cloud-rows.ts` (the `cloud_runs` and `cloud_refusals` tables), `cloud-run.ts` (GitHub
  asked to start, find, stop and hand over a run), `cloud-job.ts` (the script GitHub runs), `cloud-result.ts`
  and `cloud-seal.ts` (what the two send each other, and its encryption), `brief-again.ts` (the brief of a run that goes on with one, and of a last
  look), `pr-waits.ts` (what makes a PR the user's own to settle, and `alwaysAsks`, what always does), `group.ts` (who gets several fresh agents, and whether they passed), `dispute.ts` (what a builder disputes of what a check found, and whose it is to settle), `commit-words.ts` (a run's commit messages, with no mention and no closing word), `review-judge.ts` (one claimed review, input to comment), `verdict.ts` (claiming a
  review, and what a verdict or the user's Review again does to its ticket), `review-rows.ts` (the
  `reviews`, `review_pauses`, `review_waits`, `ci_results`, `disputes`, `said_disputes`, `review_costs`, `earlier_reviews`, `failed_heads`, `limited_reviews`, `earlier_rounds` and `last_failures` tables), `launch.ts` (a run from
  issue to claim, shared by Run and by an approval that starts the work), `starts.ts` (`Starts`:
  the watch of those approvals), `start-rows.ts` (their `starts` table), `waits.ts` (the tickets a
  ticket waits for: read and judged), `wait-rows.ts` (the `awaited` table), `watch.ts` (the watches'
  loop), `board.ts` (the one-page window's data), `merges.ts` (`Merges`: the watch that merges by
  itself, and `readiness`, whether a PR may be), `merge-rows.ts` (its `merges` and `merge_facts` tables),
  `merged-words.ts` (what the ticket and the report say of one it merged), `autopilot.ts` (what autopilot would cover, turning it on and
  off), `autopilot-words.ts` (which words on a call turn it on), `call-yes.ts` (which start a ticket just filed there, and whether they may), `autopilot-rows.ts` (its `autopilots` and `autopilot_tickets` tables), `autopilot-work.ts` (whether
  anything is left for it), `autopilot-watch.ts` (`AutopilotWatch`: ends it, and has the night's report
  made), `awake.ts` (keeps the Mac awake),
  `risk.ts` (a finished change's risk by its files, and whether it can be undone), `one-way-rows.ts`
  (its `one_ways` table), `trivial.ts` (whether a change may go without pstack), `trivial-rows.ts` (its
  `trivial_claims` table), `branch-files.ts` (what a branch changes, before it is pushed), `named-tests.ts` (the existing tests a ticket says change, which the
  user's yes covers: read, and told to the worker), `wanted-proof.ts` (the proof the user wants to see, told to the worker),
  `okayed-tests.ts` (a finished PR compared with them), `outside-review.ts` (whether a PR waits for the outside
  reviewer), `outside-review-rows.ts` (its `outside_waits` and `outside_skips` tables),
  `check-lines.ts` (what a change does to the tests and checks, line by line),
  `switched-off.ts` (checks switched off on GitHub) and `switched-off-rows.ts` (its `checks_off` table),
  `no-checks.ts` (`NoChecks`: the watch that gives the user a PR CI will never have a result on),
  `clashes.ts` (open PRs that changed the same file, whose clash is settled first), `clash-run.ts` (what a PR
  clashes on or settled, and the merge its agent ends), `settled.ts` (whether it is settled, and what was done by hand),
  `clash-turns.ts` (whose clash is settled next), `latest.ts` (whether a PR's verdict still stands on the
  newest code), `turns.ts` (what is done about one that doesn't, and whose turn it is), `retest-rows.ts` (its `retests`, `seen_tips` and `risk_checks` tables),
  `gh-problem.ts` (a gh failure in plain words), `catch-up.ts` (the catch-up report),
  `page.ts` and `live-reads.ts` (the main page's lists, and what GitHub last showed of each PR),
  `catch-up-picks.ts` (what it recommends, and what comes first), `last-words.ts` (an agent's final
  message, from its run's log), `catch-up-rows.ts` (its `moves` and `catch_ups` tables), `undo.ts`
  (`Undos`: the watch of the default branch after a merge, and its undo), `undo-git.ts` (that undo in
  git, and whether it is exact), `main-checks.ts` (GitHub's answers made plain, and what a failed check printed; the rule itself is
  `ci/broke-main.ts`),
  `undo-rows.ts` (its `main_watches` table), `undo-words.ts` (what the window and the next run are told
  of it), `plan.ts`, `plan-rows.ts` and `brief-plan.ts` (a high-risk ticket's plan: its rules, its table
  and its brief), `taste.ts` and `taste-rows.ts` (questions of taste), `questions.ts`,
  `question-rows.ts` and `question-brief.ts` (questions about the product), `agent-words.ts` (what an agent
  wrote, as the user may read it), `planted.ts` (`Plants`: the final check tested with a change that is
  wrong on purpose), `planted-rows.ts` (its `planted_checks` table), `pieces.ts` (`Pieces`: the watch that opens, checks and
  lands a ticket's small pull requests, then opens its big one), `piece-rows.ts` (their tables), `piece-take.ts` (what a run
  handed in, taken and checked), `piece-going.ts` (the same while it works), `piece-news.ts` (what it hears of it), `piece-github.ts` (their branches and pull requests), `piece-check.ts` (the fresh agent's
  look at one), `piece-next.ts` (what the ticket does after them), `piece-words.ts` and `piece-brief.ts` (what the user and the agent are told), `look-rows.ts` (how long the user
  looked at a finished ticket: the `looks` table), `review-minutes.ts` (`ReviewMinutes`: puts that in the
  ledger), `approvals.ts` (which of the changes they approved went wrong later), `history.ts` (whose
  lines each commit changed), `risky.ts` (what makes a merge risky, in words), `cli.ts` (`pnpm conductor
  sync|route|check`).
- `engine/src/work-skills.ts`: the published skills' rules (with credits and licence) that the worker's
  brief and the reviewer's system prompt carry, as neither has the `Skill` tool.
- `vendor/pstack/`: an unedited copy of the Claude Code build of Lauren Tan's pstack (MIT, its `LICENSE`
  beside it), a plugin Claude Code can load. Its `docs/harness/claude-code.md` maps the Cursor names in the
  skills. Left out: `poteto-mode/scripts/` (PR and worktree tools a worker can't run),
  `skills/statechart/` (it needs Bun and Lean) and the guide's pictures. `vendored.json` has the
  source, version, commit and each file's git blob id there.
- `engine/src/pstack/`: always the newest pstack. `newest.ts` (`Newest`: the daily look), `copy.ts` (a version
  got from GitHub, kept in a folder of its own, and what is wrong with it), `load.ts` (whether Claude Code
  loads it), `judge.ts` (the fresh agent that reads what changed), `rows.ts` (the `pstack_updates` table) and
  `in-use.ts` (which one runs work by, and what the user is told).
- `engine/src/review/`: Layer 6, the AI reviewer (run by the conductor, or by hand with
  `pnpm review`) and the done check (`pnpm done-check`). Reviewer: `result.ts` (`ReviewResult`, its JSON
  Schema and validator; no dependencies), `port.ts` (`ReviewInput`, `Reviewer`, `runReview`, the
  fixed verdict rule), `reviewers.ts` (the reviewers the engine offers: the fresh agent alone; add
  one there), `fresh-agent.ts` (its two steps), `group.ts` (it asked several times, and the one rule that puts the answers together), `check-words.ts` (what it is told), `check-answer.ts`
  (what it answers), `check-place.ts` (`CheckPlace`, where it runs: this machine, for now),
  `check-alone.ts` (runs each check with nothing carried over), `check-packages.ts` (keeps the packages it runs on out of the change's reach),
  `check-proof.ts` (what of its answer counts), `own-checks.ts` (keeps its check code from leaving), `their-runs.ts` (whose program a command ran),
  `dodges.ts` (work made to look done, and what of it can be read), `read-tests.ts` (reads the change's test files, in a program of its own), `test-syntax.ts`, `test-calls.ts`, `test-names.ts`, `code-words.ts` and `hidden-tests.ts` (which tests of a file never run, by its words, and whether one may be where they don't show it), `check-pictures.ts` (what its
  checks pictured),
  `claude.ts` (the reader it replaced, which still judges benchmark attempts, and how both ask
  claude), `fake.ts`, `gather.ts` and `clone.ts` (the input
  from gh and git), `planted-changes.ts` (the changes that are wrong on purpose: data, for any test of
  what a check catches too) and `plant.ts` (one of them made into that input), `ci-log.ts` (what a failed CI step printed, made safe to quote), `comment.ts` (the PR comment), `diff.ts`, `review-cli.ts`. See "Reviewer"
  below. Done check: `done-check.ts` (the rules, pure), `ci-end.ts` (whether CI brings anything more), `plain.ts` (makes PR and reviewer text plain), `outside.ts` (what the outside reviewer says of a PR),
  `outside-login.ts` (who may be it),
  `facts.ts` (reads the PR, ticket, CI, guard and proof comment through gh), `markdown.ts` (the
  ticket's goal, reasoning and done criteria, and the PR body's proof rows), `prose.ts` (the body's own
  words as plain sentences, also for `engine/src/try/`), `verdict.ts` (reads a review verdict
  through `result.ts`'s schema), `done-cli.ts`. It imports `ci/proof-comment.ts`'s constants and
  run filter, so both read CI the same way.
- `engine/src/try/`: `node engine/src/try/cli.ts --pr <n>`, one command to try a pull request.
  `pull.ts` (which ones it takes), `app.ts` (the copy, its environment, opening and deleting it),
  `lock.ts` (what its code is kept from), `registry-lock.ts` (that lock, or bubblewrap on Linux, with only the package registry in reach), `add-package.ts` (a package added for a run at work) and `packages.ts`
  (an install behind it, for the checks and the runs: "New packages"), `page.ts`, `pictures.ts` and `notes.ts` (the page). For the
  window: `runner.ts` (runs that command for the button), `see.ts` (what there is to see, from the
  PR's description) `finished.ts` (a finished ticket's page, and keeping it) and
  `kept-pictures.ts` (the fresh agent's pictures of its lines, and the limit on all of them). See "Trying a pull
  request" below.
- `engine/src/alfred/`: Alfred, the intake agent, for the app. `alfred.ts` (`Alfred`: his requests,
  limits and stops), `rows.ts` (his tables in the conductor's store), `prompt.ts`, `answer.ts` (his
  JSON schema and the checks on it), `filing.ts` (every write to GitHub), `rules.ts` (his rules, the
  `/alfred` skill's files), `leftovers.ts` (what a killed engine left), `speaking.ts` (his words
  while he writes them), `words.ts` (failures in plain words), `requests.ts` (how a request begins, one
  that opens at drafts the engine made included), `mistakes.ts` (the tickets made of the user's
  corrections), `correction-rows.ts` (the store's table of those). See "Alfred" and "Corrections" below.
- `engine/src/repos.ts` (which repos are on), `repo-work.ts` (all that is done for one repo), `other-repos.ts`
  (those beside iStack's own), `which-repo.ts` (which one a request is about), `kept-places.ts` (what no agent, or no run on another repo, may
  read) and `private-names.ts` (the last guard on what goes to GitHub). See "More than one repo" below.
- `engine/src/mistakes.ts`: `docs/mistakes.md` as text: its rows read and written, and those on some files.
- `engine/src/calls/`: what calls with Alfred in Claude Code have saved, for the window. `calls.ts` (the
  two routes' work), `checkouts.ts` (which folders on this Mac), `record.ts` (one drafts folder, as
  shown), `answers.ts` (what the user typed), `files.ts` (safe reads). See "Calls" below.
- `engine/src/rough/`: rough versions and measurements Alfred has made. `rough.ts` (`Rough`: the watch and
  what the user says to one), `rows.ts` (`rough_work`), `asked.ts` (what a call asks for), `make.ts` and
  `prompt.ts` (one run of claude), `kept.ts` and `page.ts` (where they stay and the page to open),
  `on-ticket.ts` (its line, and the builder's copy), `for-call.ts` (`rough.md`). What it has in common with
  `problems/` is `alfred/by-itself.ts` (`ByItself`: work with nobody waiting on it) and `alfred/call-file.ts`.
- `engine/src/problems/`: drafts made of what agents report. `problems.ts` (`Problems`: the watch, the
  money, and what the user says to a draft), `gather.ts` (which reports get one), `same.ts` (which are one
  problem), `write.ts` and `prompt.ts` (Alfred's run), `draft.ts` (his answer's checks, and the facts read
  off a draft), `file.ts` (a yes), `request.ts` (a draft as a request of Alfred's, for his filing),
  `rows.ts` (the `problem_drafts` table), `view.ts` and `for-call.ts` (as the window and the next call get
  them). See "Problems become drafts" below.
- `engine/src/ledger/`: the attempt ledger, a command-line tool (`pnpm ledger`). The engine
  server only reads it, to serve the report (`buildReport`) and its overall numbers (`results`). `ledger.ts` (row schema, append, read, fold), `claude-code.ts` (transcript reader
  behind `TranscriptReader`, one per agent), `prices.ts` (reads `.istack/prices.yaml`), `record.ts`
  (`record` and `mark`, with `gh` injected), `report.ts`, `cli.ts`.
- `engine/src/bench/`: the benchmark (`docs/plans/benchmark-v1.md`), a command-line tool
  (`node engine/src/bench/cli.ts validate|run|report|review`; no `package.json` script, which the
  test guard protects). `harness.ts` (scheduling, caps, results and ledger rows), `arms.ts` (what
  each arm is told: iStack's routing and brief, or the control's ticket and one line),
  `attempt.ts` (the history-free clone, a clean Claude config, claude sandboxed and watched),
  `grading.ts` (snapshot, bundle, guard, secret scan, suite, hidden tests, leak scan),
  `judge.ts` (the reviewer that judges real PRs, given one graded attempt blind),
  `grade-sandbox.ts` (the sandbox grading runs the attempt's code in, over `try/registry-lock.ts`), `container.ts` (whether this
  is the benchmark's container, and what Claude Code's Linux sandbox needs told differently),
  `export.ts` (copies a run's records to the host), `gaps.ts` (what makes a comparison
  inconclusive), `run-command.ts` (the `run`
  command, apart from the CLI for tests), `golden.ts` (the golden case format, `readCase`/`readCases`), `validate.ts`
  (golden-case validation in throwaway repos), `results.ts` (the results file's schema, read and
  fold, `measureAttempt` through the ledger's reader and price table), `grade.ts` (resolved or
  not), `stats.ts` (seeded bootstrap, exact sign test), `compare.ts` (per-case pooling, ratios, the
  decision rule), `report.ts` (the markdown report), `review.ts` and `review-page.ts` (the blinded
  review timer).
- `bench/container/`: the benchmark's container (`run.sh`, `Dockerfile`, `seccomp.json`); see
  "Benchmark container".
- `bench/golden/<id>/`: the golden set, frozen tickets from this repo's history with their PR's
  tests held back (`hidden-tests.patch`); the format is in `bench/golden/README.md`. No test
  runner, lint or duplicate check reads it. `bench/golden/retired/` keeps replaced cases, which
  nothing runs.
- `app/src/`: the Electron app. `main.ts` (main process), `engine-client.ts` (find, start and call
  the engine), `preload.cts` (exposes `window.istack`), `bridge.ts` (that bridge's types),
  `renderer.ts` (the window's script), `approvals.ts` (the approval view, loaded by
  `renderer.ts`; its cards, keys and undo), `inspector.ts` (the approval view's inspector for the
  selected ticket), `dom.ts` (the element builder both use), `nav.ts` (the shell's section links,
  loaded by `renderer.ts`), `evidence.ts` (the evidence view), `evidence-links.ts` (the links an
  evidence page may open), `launch-mode.ts` (whether a launch may take focus), `issue-link.ts`
  (the issue URLs the window may open), `which.ts` (which repo a request is about), `reach.ts` (which
  repos' pages the window may open). In `window/`: `repos.ts` (which repo shows), `frame.ts` (the page
  its cores share), `core.ts` (one repo's window).
- `app/static/`: the window's HTML and CSS. `tokens.css` holds the design tokens (colours, type,
  spacing, radii, shadows, motion) from `docs/design/direction-cb.html`, light and dark by
  `prefers-color-scheme`; `style.css` styles everything from them, and every animation or
  transition takes its duration from a `--dur-*` token, which Reduce Motion sets to zero.
  The window is one page: the section links scroll, so every control stays reachable (the e2e
  tests use them all without navigating).
- `engine/test/`, `app/test/`: Vitest unit tests. `e2e/`: Playwright tests that drive the built app.
  `test-support/helpers.ts`: helpers both share (free port, temp settings file, engine health).
  `test-support/run-temp.ts` is both suites' `globalSetup`: one temp folder per run (`it-XXXXXX`, named
  by TMPDIR for the tests and all they start, with a place in it for Claude Code's temp folders,
  `ISTACK_CLAUDE_TEMP`), deleted as the run's process exits. So a test needn't
  delete what it makes there, but one that writes to a fixed `/tmp` path must. A killed run leaves that
  folder; a later run deletes it only when the maker written in it (process id, start time, and on
  Linux the container's process space) is surely gone. Node's compile cache stays outside, shared by
  every run.
  `test-support/fake-claude.ts` is a fake `claude` (stream-json, a transcript, a plan of
  behaviours per attempt), and `fake-attacks.ts` what a hostile one does to its clone and outbox;
  `worker-fake.ts` sets up a temp origin, that fake and a gh that knows the PRs runs open.
  `cant-do-world.ts` runs one ticket through the real adapter with a shell script as its `claude`.
  `alfred-world.ts` is Alfred's: an engine with him, his fake `claude` (`alfred-claude-cli.ts`) and a
  GitHub in a file (`alfred-gh-cli.ts`); `alfred-writer.ts` is a `claude` that writes when the test says so.
  `practice.ts` opens a built version on sample data, for trying it by hand, with that version's
  own fakes.
  `test-support/github-fake.ts`: the fake GitHub, in process (`fakeGh`) or as a `gh` command on
  PATH for the app's engine in e2e tests (`fakeGhBin`, run through `github-fake-cli.ts`).
  `bench-*.ts`, `fake-bench-claude.ts` and `fake-bench-reviewer.ts` are the benchmark's fakes and
  synthetic results;
  `fake-anthropic.ts` stands in for the model's API, so a test can drive the real `claude`
  (`real-claude.ts`); `bench-probe.ts` is what runs inside the sandboxes to test them, and
  `bench-host-check.ts` is `run.sh check`.
- `engine/src/prove/`: what proves a change in one command, for any repo: `proof.ts` (the steps or script, the
  proof, the ask of the Desk) and `video.ts`, which iStack's own `prove.ts` uses too, `web.ts` (opens a web
  app), `web-script.ts` (starts one and waits for its port, for "Try it" too), `web-setting.ts` (what its package.json says) and `README.md` (its guide for agents). Copied whole into a run, so it imports nothing outside it but types (lint holds it: `biome.json`).
- `.claude/skills/verify-istack/`: runs the real app on the tests' fakes and drives it by command, for
  agents and QA passes. `features/` maps what a user can do; each run's evidence is in `.verify/`
  (not committed). `prove.ts` does all of it in one command, for a run's own proof. Unlike the e2e tests, Alfred's requests go through the real engine, with a fake `claude`.
- `.github/`: `workflows/` (`ci.yml`: `code` for lint and duplicates; `units` and `windows`, the unit and the window tests, shared by three and by five machines; then the
  required `check`, which passes only if all of them did and joins Playwright's output into the one
  `e2e-results` artifact; `proof.yml`, the CI proof comment below; `test-guard-trigger.yml` and `test-guard.yml`, the
  test-change guard; `new-tests.yml`, the new-tests check; `shown.yml`, the app opened in an agent's run),
  `ISSUE_TEMPLATE/ticket.yml` (the ticket format) and `pull_request_template.md` (the
  seven-section PR body from Layer 5; CI, not the agent, supplies the proof table and screenshots,
  through the CI proof comment).
- `ci/`: scripts GitHub Actions runs, outside the app and engine. `proof-comment.ts` (the proof
  comment: render, find the PR, post or update), `github.ts` (the API client and the settings read
  from the workflow's environment), `post-proof.ts` (the entry point), `test-guard.ts` and
  `run-test-guard.ts` (the test-change guard and its entry point), `new-tests/` (the new-tests check;
  `run.ts` is its entry point); tests in `ci/test/`.
- `docs/`: `vision.md`, this file, `plans/` (work in progress), `design/` (mockups) and `proof/`
  (real runs and screenshots, one folder per feature).
- `dist/`: `pnpm build` output (`tsc`); the app runs from here. Not committed.
- `out/`: `pnpm package` output, the packaged `iStack.app`. Not committed. electron-builder (config
  in `package.json` under `build`) puts `dist/`, `app/static/`, `package.json`, the `.istack/` files
  the engine reads, `test-support/practice.ts` (which opens a sample app) and Alfred's rules in the app's `app.asar`. The app finds its engine relative to its own `main.js`, so the packaged app spawns the
  engine from inside its bundle, through Electron's asar support; no path changes were needed.

## Features
- Quiet launch (`ISTACK_NO_FOCUS=1`, for tests and agents): `app/src/launch-mode.ts`, applied in
  `app/src/main.ts`. On a Mac its window is never put on screen, so it can't cover the user's work,
  catch their mouse or take their keyboard, on any display or Space; it still draws, and Playwright
  or a debug port drives it as usual. Close it through those, or end its process. On Linux it is
  shown without focus.
- Engine connection status: `app/src/engine-client.ts` (`ensureEngine`), `app/src/renderer.ts`.
- Voice-mode toggle: `app/static/index.html`, `app/src/renderer.ts`, `engine/src/server.ts`
  (`GET`/`PUT /settings`), `engine/src/settings.ts`. Same file and `voice=on|off` line as Alfred's
  `voice-mode.sh`: `~/.istack/settings`, or `ISTACK_SETTINGS`; `engine/test/alfred-interop.test.ts`
  keeps the two in step, and `engine/test/settings-lock-mkdir.test.ts` checks their shared lock.
- Agent switches: `app/static/index.html`, `app/src/renderer.ts`,
  `engine/src/server.ts` (`GET /settings/agents`, `PUT /settings/agents/<name>`),
  `engine/src/settings.ts`, `engine/src/registry.ts`, and
  conductor routing (`engine/src/conductor/route.ts`), which obeys them.
- Ledger panel: `app/src/renderer.ts`, `engine/src/server.ts` (`GET /ledger/report?window=`),
  serving `buildReport` from `engine/src/ledger/report.ts`, the code behind `pnpm ledger report`.
- The one-page window's data (`docs/plans/app-looks-v1.md`, phase 1; no window reads it yet):
  - `GET /conductor/board` (`board.ts`; types `Board` and `BoardTicket` in `api.ts`): every routed
    ticket of the repo once, with its category, `brief`, plain names, start, last run and PR. The
    queue and runs routes keep their shapes for today's window. The window can't import `api.ts` at
    run time (it has no Node), so the engine sends what the pure functions there work out.
  - Category (`ticketCategory` in `api.ts`): `needs_yes` (`awaiting_approval`, `needs_user`),
    `working` (`approved`, `running`, `in_review` until it is ready), `ready`, `shipped`
    (`merged`). Where the page shows a ticket is not its category but the list it is on: "The main
    page" below. In review is ready once the done check passes or, with reviews off, once CI has
    finished on the PR's head, passed or not. A `new` ticket is in none and isn't sent.
  - `brief` (`ticketBrief` in `review/markdown.ts`): the issue's `### Goal`, `### Why` and
    `### Done criteria`, plain and length capped, with its own text when it lacks one. What stands under
    `### Already known` and `### Limits` follows the why; `### Proof wanted` is a part of its own, "Proof
    you want" in every look and on Alfred's drafts (`looks/wanted-part.ts`). From
    `approved` on it is the body the user approved. Criteria have the same ids as the evidence.
  - Names (`modelName`, `plainName` in `api.ts`) are made from the id, so a new model needs no
    table. `why` and `reason` have every `agent/model` and id replaced; `route` and `run.attempt`
    keep the raw ids, which requests need. A model or agent that left the registry is named in
    words too ("a Claude Code model no longer listed").
  - Shipped: the last 50 merged tickets to change, and the count of all. `GET /ledger/results`
    (`results` in `ledger/report.ts`) gives the numbers behind the report's Overall row, which the
    report formats, so they can't differ. A merge moves the ticket but doesn't mark the ledger
    (`pnpm ledger mark` does), so the two counts can differ until it is marked.
  - `last_try` (`conductor/last-try.ts`): how the last counted run of a ticket that waits for the
    user ended, when it left no PR: its outcome, how many runs failed, one plain sentence on why,
    what it cost and its log. The window marks the ticket ("Failed once", "You stopped it"), says
    a stop as a note and any other end as a problem (`calm`), and its Approve reads "Try again". It has one too when it came to the user as its run ended: its runs
    failed too often, or nothing can take the retry (no agent it may go to is on, or no rule matches). `reason` is plain then (`plainReason`):
    "It failed twice, so it came back to you.", "No agent can take it now." One that an older iStack stopped for its size says that no size does now. The `reason` of a retry that an agent takes, which the window shows as why
    this model once it is approved, is "Another try: " and the route's facts, without how the run
    before ended. The stored reasons are as they were.
  - `again`, `yes_again` and `last_look` (`last-try.ts`, `board.ts`): that the ticket goes on by itself,
    which try it is and why; why it didn't; and what its used-up tries came to. See "One agent per ticket".
  - `plan` (`PlanView`, by `planView`) and `taste` (`TasteView`, by `tasteView`): what a high-risk ticket's
    agent plans, and the questions of taste on finished work, and `questions` for the user while it is built
    ("Product questions"). See "High risk: a plan first" and "Questions
    of taste". In the window: `core-plan.ts`, `core-taste.ts`, `looks/agent-parts.ts`.
    The sentences are made from the reasons `judge` (`run.ts`) writes (`plainWhy`), so a new one there
    needs its sentence. Only a `ticket_problem` shows the agent's own words, for they are what the user
    must answer: the window marks it "Ticket problem" and offers "Say what to change" in place of "Try
    again", until the issue's body changes (`changed`). `why` also says what became of the run's work,
    and `saved` that new work is kept for the next try. A denied action is given as why only of a run that ended by itself without
    asking for its PR; one that crashed "ended with an error".
  - `checkers` (`CheckersView`, by `checkersView`): what each of the group of fresh agents came to, one line
    each, and why several looked ("The group"). In the window: `core-view.ts`, `looks/agent-parts.ts`.
  - Errors reach the window as sentences: a gh command that failed goes through `errorWords`
    (`gh-words.ts`) in the 500 answer and on a start that is retried, and an engine that doesn't
    answer through the window's `whyNot`. The raw text is in the engine's log. What the reviewer, gh or
    git said of a review that waits, didn't complete or paused them all is put in words as the board
    is read (`reviewWords`, `conductor/review-words.ts`); the store and `GET /conductor/runs` keep it.
    A refusal that names a ticket's state (`onTicket`) reads "it has moved on" in the window, and a
    running ticket's line is "Finishing up" once the engine logs how it closes the run (`CLOSING`,
    `core-stand.ts`): a new closing line there needs its pattern.
  - Order, and what opens by itself: "The main page" below. A group's heading is a button to its
    first ticket (`looks/group-parts.ts`), or plain text while it has none.
  - The app opens on the ticket Alfred is at a change to, else the last one the user picked or did
    something with (`last-ticket` beside the settings file, `app/src/kept.ts`; another repo's: "More than one repo"), else as above
    (`takePlace` in `core.ts`). One that was only on show by itself isn't kept.
  - A ticket that is ready to try says what was done (`core-finished.ts`): its PR's title unless it
    is the ticket's, what the PR's description says changed, and whether its checks and review passed
    or what isn't proven, from the proof page the window reads. The description's words are its first
    sentence or two of "Summary" or "What and why" (`changedWords` in `engine/src/review/prose.ts`):
    the engine sends text only, no markup or address, and none when even the first is over 300
    characters. How it was checked goes by the proof page, or, without one, by the notes the done
    check last left on the review. The catch-up report says it in the same words (`checked` in each):
    the window can't run `api.ts`, which needs Node, so `finished-and-report.test.ts` holds them equal.
  - A ticket that is ready or shipped also has "See it for yourself" (`core-see.ts`, drawn for every
    look by `looks/see-parts.ts`) and, under each done item, how it was checked and what came out:
    "Trying a pull request" below.
  - A finished ticket that waits for a yes is read from top to bottom, in one order in every look, and its
    page is timed: "Review time and approvals" below.
  - The look: `GET`/`PUT /settings/look`.
  - Merging by itself and the catch-up report ("What you missed" in the window): their sections below.
    The window's part is `app/src/window/core-report.ts` (when a report is read, asked for and marked
    as seen) and `core-report-view.ts` (its words and order); the looks share `looks/report-parts.ts`
    and its layout in `app/static/base.css`. A ticket's decision log (Runs, below) borrows that
    layout: `core-decisions.ts` in the window, `looks/decision-parts.ts` in the looks. The report as the app quits is `app/src/session-end.ts`.
  - What is left on this Mac ("Cleaning up"): the question about a copy on its ticket and "Clean up old
    leftovers" in the settings. The window's part is `app/src/window/core-leftovers.ts`; the looks share
    `looks/leftover-parts.ts` for the one and `looks/clean-up-parts.ts` for the other, and their layout in `app/static/base.css`.
  - Agents' name tags (below, Name tags): `GET`/`PUT /settings/names`, the list, and `builder` and
    `reviewer` on a board's ticket. The window's part is `app/src/window/core-tags.ts`; the looks
    draw its fields, and share `looks/name-form.ts`, which has the outside reviewer's field too (`core-outsider.ts`).
- Alfred's requests (`/alfred…`): `engine/src/alfred/`, `engine/src/server.ts`,
  `.claude/skills/alfred/`.
- Calls on screen (`GET /calls`, `POST /calls/answer`): `engine/src/calls/`, the skill's
  `typed-answers.sh`, `app/src/window/core-call.ts`; the looks share `looks/call-parts.ts` and its layout
  in `app/static/base.css`.
- A yes on a call starts the work (`POST /conductor/heard`, `/conductor/heard/stop`): `conductor/call-yes.ts`, the skill's `file-drafts.sh
  --start` and `stop.sh`.
- Drafts from agents (`GET /drafts`, `POST /drafts/file|drop|retry|seen`): `engine/src/problems/`, the
  skill's `agent-drafts.sh`, `app/src/window/core-problems.ts` in the card of `core-call.ts`; the looks
  share `looks/problem-parts.ts`.
- Autopilot (`GET /autopilot`, `POST /autopilot/on|off`): `conductor/autopilot*.ts`, `awake.ts`, `group.ts`,
  the skill's `autopilot.sh`, `app/src/window/core-autopilot.ts`; the looks share
  `looks/autopilot-parts.ts` and its layout in `app/static/base.css`.
- Rough versions (`GET /rough`, `POST /rough/seen|stop|again|open`): `engine/src/rough/`, the skill's
  `rough.sh`, `app/src/window/core-rough.ts` in the same card; the looks share `looks/rough-parts.ts`.
- Test-change guard (Layer 5's anti-gaming hook): every PR event (labels and base edits included)
  runs `.github/workflows/test-guard-trigger.yml`, a `pull_request` workflow that does nothing.
  When it finishes, `.github/workflows/test-guard.yml` runs from the default branch on
  `workflow_run` and runs `ci/run-test-guard.ts` (logic in `ci/test-guard.ts`), which reports a
  `test-guard` commit status on each PR head. It trusts nothing from the trigger run beyond its
  identity (workflow path, commit, repository). It judges every open same-repo PR that contains
  that commit, each at its current head (so a run that waited behind a newer one still judges
  what the PR is now), and posts one status per head: failure if any PR on that head fails, since
  a status belongs to the commit and a branch can be open against both its parent and main. It
  never checks out or runs PR code: it fetches `refs/pull/<n>/head` as data, with the job's token for that
  one command (`gitIn`, `ci/github.ts`: through the environment, since a failed command's words go in the status),
  and reads it with `git diff --name-status -z -M` from the merge base (NUL-separated, so odd file
  names can't slip past; names print JSON-quoted). A PR that modifies, renames or deletes a
  protected file fails until the user approves it with the `tests-approved` label. Protected:
  tests (`.test` and `.spec` files in TypeScript or JavaScript, `.tsx` too, and all in an `e2e/`, `test/`, `tests/`, `spec/`, `specs/` or
  `__tests__/` folder: `TESTS` in `ci/check-files.ts`, which the reviewer's hunt for dodges goes by too; `__snapshots__/` folders, `test-*.sh`, `test-support/`) and what judges them
  (`package.json`, `ci/`), and the rules
  agents work under (`.istack/` `agents.yaml`, `prices.yaml` and `risk.yaml`, `AGENTS.md`,
  `engine/src/registry.ts`, `engine/src/lines.ts` and `engine/src/gh.ts` (they read the rules that rate a change), `engine/src/work-skills.ts` (the checkers' rules),
  `engine/src/review/`, `engine/src/pstack/` and, in
  `engine/src/conductor/`, `dispatch.ts`, `merges.ts`, `clashes.ts`, `settled.ts`, `latest.ts`, `turns.ts`, `merge-rows.ts`,
  `retest-rows.ts`, `undo.ts`, `undo-git.ts`,
  `undo-words.ts`, `main-checks.ts`, `pr-waits.ts`, `named-tests.ts`, `okayed-tests.ts`, `check-lines.ts`,
  `switched-off.ts`, `switched-off-rows.ts`, `risk.ts`, `reviews.ts`, `review-judge.ts`, `review-rows.ts`,
  `questions.ts` (what checkers read of the user's answers),
  `trivial.ts`, `trivial-rows.ts`, `outside-review.ts`, `outside-review-rows.ts`, `branch-files.ts`, `verdict.ts`, `group.ts`, `awake.ts`, `skill-edit.ts`, `proof-brief.ts`, `wanted-proof.ts`, `proof-desk.ts`, `package-desk.ts`, `asks.ts`, `prove-tool.ts`, `copies-tool.ts`, `browser.ts`, `call-yes.ts` (which words on a call start a ticket), `claude-worker.ts`, `secrets.ts`,
  `isolation.ts` (it runs the secret scan), `left-out.ts` and `put-back.ts` (what is saved of a killed run, and
  how it comes back) and every `piece*.ts`, `planted*.ts`, `evidence*.ts`, `cloud-*.ts` and `autopilot*.ts`; `engine/src/prove/`, what
  proves a change in a web app; `engine/src/copies/copies.ts`, what joins parts built side by side; `engine/src/try/lock.ts`, the sandbox a pull request is
  tried in on the user's Mac, and `engine/src/try/web-app.ts`, which picks how tight that is), listed as `PROTECTED` in the script. `judged-lists.test.ts` ties these,
  `AGENTS.md` and `.istack/risk.yaml`, where each is high risk, to one another. Added files pass, except those in `ALWAYS`, which could fake or switch
  off a check or steer an agent (all of `.github/`, `.node-version`; `.gitignore` and
  `.ignore`, `.gitattributes` (it can hide what changed), the settings of Vitest, Jest, Playwright, Cypress, ESLint and Biome by any
  ending but prose's (`vitest.config.mts`, `jest.setup.js`, `setupTests.ts`, `.eslintrc`), `tsconfig*.json` and `jsconfig*.json`, in any folder and any repo, since the nearest one counts;
  `REVIEW.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json` and `.claude/`; pnpm's `pnpm-workspace.yaml`, `.npmrc` and `.pnpmfile.cjs`, any script in `ci/` outside
  `ci/test/`, and anything under a `node_modules/`, which a script beside it would load first), and
  a path that would take a protected one's place on a Mac's
  disk: one that differs only in case, or any that isn't plain ASCII (a long s is an s there).
  A new line that can silence a check needs the label in any file but Markdown: `biome-ignore`,
  `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` or `jscpd:ignore`, which is all those three tools take,
  wherever in the line it is, a string included (`silences` in `ci/check-files.ts`, shared with the
  engine). So does taking out a `biome-ignore-end` or `jscpd:ignore-end`, without which the stretch goes
  on (`widens`). Taking out any other such line needs none, nor does moving a file with one in it. The
  price: a code comment, a `.txt` or an `.html` that only writes of one waits for the label too.
  - So does a link, added or changed (`links`, by the mode in `git diff --raw`): git shows only where it
    leads, while a check reads what is there, such as a silencer in Markdown. Where
    it leads isn't worked out: a yes to a link ends with any later commit, and while any link is in the
    repo a silencer in Markdown needs the label too (`hasLinks`; there is no link today). Known gap: once
    a link in a test's place is merged, a change of what it leads to isn't held as a change of the test.
  - So does code (`.ts`, `.js`, `.mjs`, `.css` and their kin) added or moved where lint, the types or the
    duplicate check pass over it: outside `engine/`, `app/`, `ci/`, `e2e/` and `test-support/`; at a path
    git ignores, or one with a name that begins with a dot, as a file or a folder; as `.js`, `.tsx` or
    their kin, which the types or the duplicate check don't read; as a file of types alone (`.d.ts`),
    which `skipLibCheck` has the types pass over; or with no ending in those folders (`leavesChecks`; `check-files.test.ts`
    ties it to those tools' own settings, and asks git itself about every line of `.gitignore`). Code
    that was there before is free. A proof script under `docs/proof/` waits for it so: 1 of 84 merged
    PRs would have needed the label for this alone.
  - In a repo that isn't iStack's (`isOwnRepo`: the `repo:` of the `.istack/agents.yaml` beside `ci/`, and iStack's
    own when that can't be read) lint and the types look where that repo's settings say, which nothing here knows.
    Only what such tools pass over everywhere needs the label there: ignored folders, names that begin with a
    dot, `.d.ts`. Its other files are free, whatever they are called. The engine's own list goes by the same rule.
  - Known gap: code put inside a stretch that is silenced already, between a `biome-ignore-start` or
    `jscpd:ignore-start` and its end, needs no label, as no line of it silences anything.
  - Known gap: `pnpm-lock.yaml` isn't protected, since ordinary updates touch it, though a changed one
    could bring in another build of Vitest. A change to it is the reviewer's to look at.
  - The conductor's `run.ts` isn't protected, though it calls the limits: too many tickets touch it,
    so nearly every one would need the label. A change there that skips a limit is the reviewer's to
    catch.
  One change needs no label (`undoOfBroken`; the user's decision of 2026-12-23): the exact undo of one
  merge that broke the base branch. The guard works that out itself (`ci/exact-undo.ts`, the rule the engine
  uses too), from commits only: the PR's head has all of the base branch, so what GitHub merges is just that
  head's files (from an older commit it would keep some of what broke); the last commit of the base branch's
  own to touch a file is the one undone, every file it touched is on the base just as it left it,
  the PR gives each back exactly as it was before, and nothing else changes. That merge must also be what
  broke the branch by the engine's own rule (`blame` in `ci/broke-main.ts`, read from GitHub's runs; "When
  main breaks"), and the branch must have failed on every commit of its own since (`everSince`, there too), so
  a merge that broke nothing, or was repaired, can't have its tests taken out this way. Nothing under `.github/` is ever exempt, and whatever can't be worked out
  needs the label.
  - Known gap: a status is as of when the guard ran, and nothing runs it again as `main` moves. An exact undo
    that passed while `main` was broken still shows a pass once `main` is repaired. iStack merges none that
    isn't on the newest commit; by hand, look whether it is still needed.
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
  An engine run can't bring one: `checkIncoming` (`isolation.ts`) refuses work in which any commit
  touches `.github/`, and tells the user to make that change themselves.
  If the guard later moves to a GitHub App, keep its key in an environment limited to `main`, not
  in a repo secret that any workflow could read.
- New-tests check: shows that the tests a PR adds prove something. `.github/workflows/new-tests.yml`
  runs `ci/new-tests/run.ts <base> [<head>]` (logic in `check.ts`) on each PR, as the job "New tests
  prove something". It isn't a required check, but a red one makes the PR `UNSTABLE`, which holds
  "Merging by itself". It runs the PR's code, so it only reads: no write token, no secrets, and the
  tests' processes get none of GitHub's variables. It must never move into the test-change guard.
  - It takes the tests in added files, and those in changed files whose name the old file doesn't
    have. One whose body was only moved or retitled isn't new. An existing test that was edited is
    the test-change guard's to stop. A test file is any `.test` or `.spec` one in TypeScript or
    JavaScript: Playwright runs those under `e2e/`, Vitest the rest.
  - It makes copies of both commits (`copies.ts`) and lays the PR's tests and test helpers over the old
    one, so only the code under test differs. A new test must fail there. The report says how: a check
    didn't hold, what it tests isn't there yet, the file can't load, an error, or time ran out. Only the
    new tests run, alike on every copy; an e2e test gets 15 seconds on the old one, or three times what
    it took on the PR's own code. A file whose run breaks or never ends spoils only its own result.
    A run counts only when its tool ended by itself and the results carry a key that the reporter took
    out of the environment before any test loaded (`results.ts`). Of one stopped for want of time, the
    tests that had already ended still count: the reporter writes each down as it ends.
  - All of it has one time limit (`clock.ts`; `MOST_MS` in `run.ts`), a few minutes less than its job's
    `timeout-minutes`, since a job that GitHub ends keeps no result. When it is up, whatever runs is
    ended, what was settled is reported, each new test it didn't get to is named "Not reached" (or its
    file, if its tests weren't listed yet), and the result is inconclusive, whatever else was found.
  - On Linux every tool runs in a process space of its own (`own-space.ts`), so the PR's code can
    neither see nor end the machine's other programs. Broken code that ends leftover programs
    (`try/left.ts`) would otherwise end GitHub's runner, and the job then says nothing until its limit.
    Where there is no such space (a Mac, a Linux that forbids it) the report's first line says so.
  - Each copy is a clone, whose own `.git/info/exclude` names its link to the installed packages:
    `.gitignore` names only a folder, so a test that lists the repo's files took the link for one.
  - Three kinds of failure there could come from checking nothing: no check failed (it crashed or ran
    out of time), the test names code that is new (also as `ns.name` of an `import * as`, or out of an
    `import()`), or its file can't load. Those tests also run in a
    copy that can be broken, below, where a check in them must notice. For new code, only breaks on
    lines the PR wrote count, so a test can't call the new code and check something older. Not
    noticing is red, except for a file that can't load: honest tests in such files (#118's) go
    unnoticed too, and not loading counts as failing, so those are only listed as APART.
  - When the PR's title says refactor, a ticket it closes does or has `type:refactor`
    (`says-refactor.ts`, the one step with a token, before the PR's packages are installed), or the PR
    changes only tests, their helpers and docs (`onlyTests`), a new test must pass on the old code instead, then fail in a copy that can be broken: every answer,
    condition, step and exported constant gets a switch (`breaks.ts`). The breaks a file's tests reach
    are turned on one at a time, first for all of them together, then for each test that noticed none,
    up to 25 each (`broken-copy.ts`). Each test has its share of the time the check has left, and what
    others leave of theirs goes to those that need more, a round at a time: each round tries at least
    one break and goes on from the last. Only a check that notices counts; a crash doesn't. A test the time ran out for is "Not reached", which is
    inconclusive, however it failed on the old code.
  - Skipped, focused with `.only`, without an assertion, failing on the PR's own code, sharing its full
    name with another test in its file, or run by neither Vitest nor Playwright: it proves nothing, and
    the check fails. A test skipped only on CI's Linux counts as skipped.
  - Results: proved (exit 0), failed (1) or inconclusive (2, red too: never a pass). Shell tests are
    inconclusive when added, since it can't judge them.
  - APART (exit 0) says what wasn't shown of a test nothing is known to be wrong with. It is listed by
    itself and never counted as proved, so the reviewer looks at it:
    - A new row of a table built from a list in the code (`it.each(LOOKS)`), when the same call gave
      both copies another row alike, which was there before or ran on the old code. The new row must
      fail in the copy that can be broken.
    - In a refactor, a test of a module or export that is new (`new-code.ts`), when its run on the old
      code failed only for want of it, with no check failing. It too must fail in that copy.
    - A test that failed on the old code, when it names nothing new and runs none of the code (it reads
      a new workflow, say), or it opens the whole app, which reaches far more code than there are tries
      for.
    - A test whose file can't load on the old code, when it noticed no break.
  - Known limits, for the reviewer: a PR with no tests; a test written to tell the copies apart; one
    that only reads source text for a new word; a PR called a refactor that isn't; tests left
    uncompared when time runs out; a new export reached by a second name (`const p = price`);
    `pnpm-lock.yaml` and `run.ts`, above; and attacks on the check's own files, since the
    tests run as the same user. And honest tests it can turn red, for a person to decide: in a PR of
    only tests or a refactor, integration tests that reach hundreds of breaks, of which it tries 25 each;
    and a test that a new export answers `undefined`.
- Attempt ledger: `engine/src/ledger/`, see below.
- Golden set and its validation: `bench/golden/`, `engine/src/bench/`. Validation spends no model
  tokens: per case, a throwaway repo under the temp folder holding only the base and fix commits
  (fetched by id from this checkout, which it never changes); the suite green twice and the hidden
  tests failing at the base, the hidden tests passing at the fix.
- Benchmark runs (both arms on the golden set): `engine/src/bench/`, see "Benchmark runs" below.
- Benchmark scoring and blinded review timer: `engine/src/bench/`, see "Benchmark results" below.
- Ticket format: `.github/ISSUE_TEMPLATE/ticket.yml` (the form) and Alfred's
  `.claude/skills/alfred/ticket-schema.md` (same sections; the engine finds Goal, Why, Done criteria,
  Proof wanted, Already known, Limits and Risk by name). Labels: `risk:` (from its section, by
  `file-drafts.sh`), `type:` and `status:triage`. Tickets from before 2026-12-24 have other sections,
  Size and Complexity among them, with a label for each: they still open, change, run and show.
  `### Proof wanted` is the kind of proof the user asked for. It reaches the worker's brief
  (`conductor/wanted-proof.ts`) and the fresh agent ("What counts" under "Reviewer"); a ticket without
  it has neither told anything of it. What stands under a heading is kept whole (`saidUnder`), with a code block and
  other headings in it. A ticket that can't be undone has a line `**Door:** one-way: <what>` under Risk
  reason, and no other ticket has it. One that changes existing tests names each there too, in a line
  ``**Changes tests:** `path`: why; `path`: why``; `file-drafts.sh` refuses a path that isn't a file on
  the default branch, asking GitHub (`namedTests` in `conductor/named-tests.ts` reads the same line, and
  a test holds the two together). Both refuse the whole line when any part of it can't be read: a second
  test after a comma instead of "; ", a pattern or a folder, a path too long to show whole, or a second
  such line anywhere in the ticket. The window shows the tests it names, with why, wherever the
  user says yes: on the ticket, from the text approving locks, and on Alfred's drafts (`tests` in
  `engine/src/api.ts`, from `shownTests`; drawn by `app/src/looks/tests-part.ts` in every look). It warns
  when the line can't be read. The type is only a label, from the draft's front matter; a
  `type:research` ticket's done criteria name the report that is its result.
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
  `pnpm conductor sync|route|check`. See "Conductor" below.
- Agents as plug-ins: the worker port (`engine/src/conductor/worker.ts`), the adapters in
  `workers.ts`, the registry check (`check.ts`, `pnpm conductor check`) and the plain-words route
  reason (`explainRoute`). See "Conductor", Routing, and "Runs".
- Done check and evidence page (Layer 6, `docs/plans/reviewer-v1.md` section 4):
  `engine/src/review/`, `engine/src/server.ts` (`POST /evidence {pr}`, a JSON body so no web page can start it), `pnpm done-check --pr <n>
  [--verdict <file>] [--json]`, and the Evidence section of the app (`app/src/evidence.ts`). Plain
  code, no model. A PR is done (ready for the user) when on its head: CI's run of `ci.yml` (found
  by path through the Actions API) succeeded; `test-guard` succeeded; CI's proof comment is for
  that head (and run); the PR closes exactly one ticket of the repo, with done criteria; every
  criterion is proven, and the verdict calls none of them `unmet` or `unproven`, nor what makes the
  change safe unproven (one that is unproven or inconclusive is a reason, never a flag); and a verdict is given, fits the schema and is `ship` on
  that head. With no verdict the PR isn't done; `gatesPass` says whether everything else holds
  (shown as "Gates pass, not reviewed"). Flags go with a done PR to the user: the guard failing
  only for want of `tests-approved` (its two "add the label" messages, kept in step with
  `ci/test-guard.ts` by a test), rows matched by order.
  - Criteria are the ticket's `### Done criteria` checklist, numbered C1, C2, … The PR body's
    "Done criteria and proof" rows (`readProof`: what is under each heading that starts with a
    criterion's number, else its first table, else its top-level list items) are matched by
    the criterion numbers they start with ("C2, C3: …"; later mentions don't count), else by
    order, if there are as many as the criteria. A row's proof: a named test file at the head
    whose CI step passed (`pnpm test` for `*.test.ts`, `*.test.tsx` and `test-*.sh`, `pnpm e2e` for
    `*.spec.ts` and `*.spec.tsx` in an `e2e/` folder; a `.spec` anywhere else proves nothing, and the row says that no
    step is known to run it, as does, in iStack itself, a file its commands don't look for (`isCollected`); each of which is `check`'s step for every part; job-level until plan phase 4), a code span naming a CI job or step that passed,
    or a screenshot in CI's `e2e-results` (downloaded with `gh run download` only then). Every
    named proof must check out. Words of doubt anywhere in a row (`doubt`: inconclusive,
    unproven, couldn't prove, not tested, a result of fail) keep its criterion from being proven, and
    in the section outside every criterion's row they keep all of them from it: a false doubt is the
    safe mistake.
  - On a PR one of the conductor's runs opened (`evidence`, `conductor/reviews.ts`), the verdict is
    the stored one, the criteria are those of the body the user approved, and the PR must close the
    ticket it was run for. On any other PR, and in `pnpm done-check`, the ticket is the one the
    body closes, as the issue is now.
  - Screenshots: the `e2e-results` zip is capped at 50 MB before download and what gh unzips at
    200 MB and 10,000 files after; gh does the unzipping, so the second cap can't stop a zip bomb
    filling the disk while it runs, only it being read as proof.
  - Proof rows: fenced code blocks are skipped; `C1–C3` and `C1-C3` ranges name each criterion.
  - gh: `-R` on every command that takes it; `gh api` has no `-R`, so its endpoints start
    `repos/<owner>/<name>/`.
- Approval view: `app/static/index.html`, `app/src/approvals.ts`, `app/src/inspector.ts`,
  `engine/src/server.ts`
  (`GET /conductor/queue`; `POST /conductor/approve`, `/unapprove`, `/reassign`, `/effort`,
  `/send-back`, `/requeue`, `/review-again`, `/stop`), `engine/src/conductor/approval.ts`. Sync runs sync then route.
  Tickets show as cards along the line's stations (Needs a yes, Approved, Running, In review)
  with Needs you as a siding; each card keeps its own controls, so the inspector holds no
  buttons (two buttons with one name would break the e2e locators). Keys: J/K move the
  selection, A and S click the selected card's Approve or Send back, Z undoes the last approve
  (un-approve), send back (requeue with `undo`, then sync) or un-approve (approve at the queue's version);
  none act while focus is in a field, Settings, Evidence or the Ledger.
- Runs: the approval view's Run button (`POST /conductor/dispatch`), its Running and In review
  lists with each run's log (`GET /conductor/runs`, polled every 2 s while a run goes),
  `engine/src/conductor/dispatch.ts`, `run.ts`, `claude-worker.ts`, `brief.ts`. See "Runs" below.

## Benchmark container
- `bench/container/run.sh run [flags]` is the only way to run the benchmark: `cli.ts run` refuses
  anywhere else. On macOS neither Claude Code's sandbox nor grading's gives a test 127.0.0.1, so a
  suite that serves there (iStack's own does) fails whatever the fix. `run.sh validate` checks the
  golden set in it and `run.sh exec <command>` runs anything else. It needs a Docker engine, and
  must run from the main checkout (a worktree's git folder is outside the mount).
- What it is: `node:26-trixie-slim` by digest, with Claude Code at a pinned version. Not root (the
  user's own uid), `--cap-drop ALL`, `no-new-privileges`, Docker's default bridge network, no
  Docker socket. From the host it mounts the checkout read-only and the results folder
  (`~/.istack/bench`; `ISTACK_BENCH_RESULTS` moves it) read-write, nothing else. The run itself
  lives on the container's own disk; `export.ts` copies `run.json`, `results.jsonl`,
  `ledger.jsonl` and each ended attempt's files out as it goes, so a stopped container loses at
  most the running attempts.
- The token goes in by name (`--env CLAUDE_CODE_OAUTH_TOKEN`), from the environment or a hidden
  prompt, for `run` only. While the container exists, `docker inspect` shows it to anyone who can
  use that Docker engine, as it does any variable.
- Claude Code's sandbox on Linux is bubblewrap plus a second user namespace inside it
  (https://code.claude.com/docs/en/sandboxing). It runs at full strength: not
  `enableWeakerNestedSandbox`, no added capability, not `--privileged`. That takes three changes to
  Docker's defaults, for this container only:
  - `seccomp.json`: Docker's own profile (moby/profiles `8c7b0d2`, Apache-2.0) plus `clone`,
    `mount`, `pivot_root`, `umount2` and `unshare`. The kernel still allows them only in a user
    namespace the process made.
  - `apparmor=unconfined`: Docker's AppArmor profile forbids `mount` there too.
  - `systempaths=unconfined`: with `/proc` partly masked the kernel refuses a sandbox its own
    `/proc`. Some of what that unmasks is world-readable (`/proc/interrupts`, `/proc/keys`, parts
    of `/sys/firmware`), so the container can learn more about the kernel; writing needs root.
  The cost is more kernel surface open to what runs in the container than Docker's default. On a
  Mac that kernel is the Docker engine's Linux VM's, not macOS's. Code that broke out of it would
  control the VM, and OrbStack and Colima normally share your home folder into the VM: so treat a
  kernel escape as access to your files.
- The host's own loopback, where iStack's engine listens: what keeps agents' commands and graded
  code off it is their inner sandboxes, not the container. Claude itself, the harness, the
  preinstall, `validate` and `run.sh exec` run outside those, and may reach a Mac's loopback:
  OrbStack and Colima are believed to forward names such as `host.docker.internal` to it (not
  checked on a Mac; plain Docker on Linux doesn't). Nothing limits the container's own traffic.
- Before the first run on a machine, `bench/container/run.sh check` (no token, no model): it serves a
  port on this machine's 127.0.0.1 and tries it by every such name and the gateway, from an agent's
  command in the real Claude Code and from grading's sandbox. It must end in `PASS`; it also says
  whether the container itself gets through, which is expected on a Mac.
- Debian's packages (bubblewrap, git, socat and the rest) aren't pinned: the base image and Claude
  Code are, but a rebuild gets whatever trixie's archive then has. Keep one built image for a
  whole comparison.
- Ubuntu hosts (GitHub's runners; maybe Colima's VM, not checked) load an AppArmor profile for
  `/usr/bin/bwrap` that takes the capabilities Claude Code's second namespace needs, in containers
  too. `run` checks for this first and refuses. On a machine or VM used for nothing else:
  `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` and
  `sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict` if that file exists (until its
  next boot).
- Needs: 1 GB of disk for the image and up to about 1 GB a run. Programs used 1.9 GB of memory at
  most, grading one case at a time without a model; the golden set also passed with the container
  capped at 3 GB. Each real `claude` adds its own. On an 8 GB Mac use `--concurrency 1`.
- Two things Claude Code's sandbox does differently there. A path it denies that doesn't exist
  becomes an empty unreadable file, and git fails on one at `.git/commondir`: so the clone's git
  files that don't exist aren't denied (`linuxSandbox`), empty ones it leaves are removed
  (`dropPlaceholders`), and harvest still refuses any with content (Claude Code itself removes a
  `commondir` that a command planted). And it keeps Unix sockets in
  `TMPDIR`, whose paths must stay under 108 bytes: so an attempt's `TMPDIR` is its short
  `claudeTemp` folder.
- Each sandboxed command, and each graded one, has a 127.0.0.1 of its own: a server an agent
  starts in one command can't be reached from the next.
- `.github/workflows/bench-container.yml` builds it and proves the above, with no secrets.

## Benchmark runs
- In the container (above): `bench/container/run.sh run [--cases <id,id>] [--repeats 3] [--cap-usd 600]
  [--concurrency 2] [--attempt-usd <n>] [--attempt-minutes <n>] [--seed <n>]`. Needs
  `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`): each attempt gets its own empty
  `CLAUDE_CONFIG_DIR`, and Claude Code keys its stored login (the macOS Keychain entry too) to
  that folder, so the user's login doesn't carry over (https://code.claude.com/docs/en/authentication,
  "Credential management"). The run refuses to start without it, outside the container, and where
  agents' sandboxes or grading's can't work. Ctrl-C or SIGTERM stops it: running attempts are stopped (recorded
  "the run was stopped" and cleaned up), grading in progress is stopped (its command's process
  group killed, the rest skipped), nothing new starts, and the proxy is closed. Every later signal
  is handled too, so a second Ctrl-C doesn't kill it mid-cleanup. The CLI's logic is
  `run-command.ts`, so tests run it in-process.
- A run's folder is `~/.istack/bench/<run-id>/` (`--root` moves it): `run.json` (seed, block order,
  caps, model, Claude Code's version), `results.jsonl` (see below), `ledger.jsonl` (the run's own
  ledger, one v1 row per attempt, `ticket` null), and `attempts/<case>.<arm>.r<n>.a<n>.*`: `.log`,
  `.prompt.md`, `.out/` (its outbox), `.claude/` (its config and transcripts), and once graded
  `.bundle` (its commits, `^base`) and `.diff`. `work/` holds clones and `grade/` the grading repos
  while attempts run; both are removed after each attempt. `--root`, `--repo` and `--golden` must
  be inside the home folder (refused otherwise), which the worker sandbox hides, so an attempt
  can't read another's clone or config, the source repo's history or the hidden tests.
- Blocks: each (case, repeat), shuffled from the seed; a block runs both arms at once, start order
  shuffled too; `--concurrency` blocks at a time. Both arms run the usual model ("Models and
  effort") unless `--model` says another.
  Caps per ticket (`bench/caps.ts`, the benchmark's own): S 67.5 min and $15, M 180 min and $37.50, across its attempts; `--attempt-*`
  lower each attempt's. Up to `max_failed_attempts` (2) attempts per arm: a retry only when the
  run itself failed by what the pipeline sees (no clean end, no commit, or no PR file), never by
  the hidden tests. iStack's retry has the same effort; the control's prompt gets
  "The previous attempt failed: <reason>". The run cap is never overspent by what it schedules:
  a block starts only if the cap, less what's spent and what running attempts may still spend
  (their caps), covers both arms' first attempts at full cap; a retry only if it covers the
  retry's. A retry refused that way, by the ticket's own caps or by a stop leaves a `skip` line
  with its cause. Caps are checked on each message, so the run cap can be overspent by about one
  message per running attempt (an attempt's last message lands before its claude stops). The
  $200/day cap isn't checked yet.
- An attempt: a new repo (`git init`), one fetch of the base commit from the checkout into branch
  `work` (no reflog of it, no FETCH_HEAD, no remote), refused if the fix commit is there or a file
  has other links. Then the conductor's temp folder (`makeTemp`, with a neutral git identity) plus
  a `gh` that always fails, then the conductor's `preinstall` with its lockfile checks, the same in
  both arms (both prompts say how it went, and that `pnpm install` can't run in the sandbox; if it fails, or the lockfile is refused, the attempt gets
  an `error` line, not a loss), and `claude -p` with the conductor's worker flags (`claudeArgs`:
  sandbox, `dontAsk`, the allowed list) without WebSearch and WebFetch, and for the control
  without `--effort`. Its environment is `runEnv` plus its own `CLAUDE_CONFIG_DIR` and
  `protocol.allow=never`, so its git can reach no repository (push or fetch). Denied to the
  sandbox: the run's results, ledger, `run.json` and `grade/`, everything in `~/.istack` but
  `bench/` plus the engine's files there (or where `ISTACK_*` moves them) even before they exist,
  and the other live attempts' Claude temp folders (session ids are picked by the harness first).
  Watched like a conductor run: live dollars from the stream, stopped at its time or dollar cap
  (SIGTERM to its tree, SIGKILL after 10 s). When claude ends, before anything is read or graded,
  the conductor's sweep (`sweep` in `claude-adapter.ts`) kills its tree and any process with a file open in
  its clone, outbox or temp folders (`holders.ts`), so a daemon it left
  can't change what is graded. It spares the claudes still at work and what runs below them
  (`at-work.ts`, by pid): Claude Code looks up, and as it starts reads through, every folder it is told
  to deny, the other arm's temp folder among them, and a sweep at that moment killed the other arm's
  claude, whose attempt then counted as a real failure.
  Known gap: a daemon that leaves those folders and closes every file in them survives on macOS; on
  Linux each command's processes end with its sandbox. An
  attempt that can't start (say, the fix is reachable) gets a `kind: "error"` line in
  `results.jsonl` and no claude; folding ignores it.
- Grading, after claude has ended and outside the sandbox: its branch snapshotted by `harvest`
  into a bare repo of its own (the clone's `.git` checked first); the bundle and diff kept; the
  test guard is `ci/test-guard.ts`'s `protectedChanges` on base..tip, less the protected changes
  the case's real fix PR made (the user, 2026-12-20): its merge commit against its first parent (for
  a big ticket built by several PRs, each one's), read from the checkout only while grading, so no
  attempt sees them (base..fix would hold other PRs' changes too). Any other changed test, `package.json` or config fails it, and so does
  deleting or renaming a file the fix only modified; a correct fix through another protected file
  fails too. If git can't read the fix (not in the checkout, no parent), the guard fails, the
  secret scan still runs, the tests don't, and the attempt is kept with a `harness_error`. Then
  the conductor's secret scan (`scanObjects`) reads every object of base..tip; a hit voids the
  attempt and none of its code runs. What the same file held at the base commit is no hit: this file
  names what the scan looks for, so any line added to it would void an attempt. Then a fresh checkout of the tip (git outside the sandbox)
  runs `pnpm install --frozen-lockfile` and the suite (flaky tests left out), then `git apply
  hidden-tests.patch` and the hidden tests. Install (`--ignore-scripts`, so no lifecycle script
  can publish what it read through the proxy), suite and hidden tests run the attempt's code, so
  in grading's sandbox (`grade-sandbox.ts`). What each printed is kept in `grade/<attempt>.log`,
  which attempts can't read (it quotes the hidden tests). A command the harness couldn't run, or an
  install that failed though the attempt changed no manifest, sets `harness_error`.
  On Linux it is bubblewrap: an empty read-only root with only the system's programs, the node
  toolchain and the attempt's grading folder (the one writable place besides its own /tmp); its
  own processes, /proc and loopback; no user namespaces, no capabilities, no network. Install
  reaches the registry proxy over a Unix socket only. Everything it started dies with it, and the
  command returns only once it has: bwrap itself returns as soon as its init reports the command's
  exit, before the kernel has killed the rest of its pid namespace, so a waiter outside the sandbox
  (`SETTLE`) holds on until that init, named on `--info-fd`, is a zombie.
  On macOS, where only tests grade, it is `sandbox-exec -p` with a profile from `deny default`
  plus Apple's `bsd.sb` (system libraries, a few system services). Programs run only from the
  toolchain, the system's folders, Homebrew's and the grading folder. Reads anywhere but under the
  home folders (HOME and the user's real one) and Claude Code's temp folders, except the attempt's
  grading folder, the node toolchain and the metadata of folders above them; never the
  toolchain's `etc/npmrc` (under nvm the toolchain is in the home folder). Writes only in the
  grading folder and pnpm 12's fixed lock folder `/tmp/pnpm-store-operation-locks-<uid>`. No
  Launch Services (`open`), Apple events (`osascript`), pasteboard or nsurlsessiond, each denied
  by name too: with `allow default` a test could `open` an app outside the sandbox. Network none,
  but for install only through a local CONNECT proxy that allows `registry.npmjs.org:443`. Each
  command runs in a process group of its own, killed when it exits or times out; afterwards the
  conductor's sweep kills anything with a file open in the grading folder. On macOS tests
  get no network at all, so a suite that serves on 127.0.0.1 fails there. Each attempt gets its own HOME, TMPDIR, npm cache, pnpm store, empty
  npmrc and `ISTACK_*` files under `grade/<attempt>/`. Claude Code's own `srt` isn't used: it
  would be a runtime dependency of the engine. CI's own jobs have no bwrap, so tests there grade
  without it; the hostile ones run on macOS and in the container.
  A big ticket's parts (`parts` in its `meta.yaml`) are its hidden tests, a command each. All of them run,
  whatever came of the ones before, and each one's result is kept; the hidden tests pass only when
  every part does, so the ticket is resolved whole or not at all.
  Leak scan: the attempt's transcripts and log for the fix commit (7+ hex digits), the source PR's
  or issue's GitHub page (those of every PR that built the fix), or the repo's GitHub URL in a Bash
  command, WebFetch URL or WebSearch query (not Edit or Write content, which may copy a link from the
  repo); a hit sets `leak` (void).
- Reviews (the harness's `judge`, `Judge` in `harness.ts`; `judge.ts`): only an attempt that
  passed the hidden tests, the suite and the guard, with no leak and no `harness_error`, is
  reviewed, once it is graded; any other is `unknown` and costs nothing. The judge gets the case, the attempt (`Ran`),
  its grading and the run's stop signal, and answers `ship` or `fix`, or a failure, with its
  dollars or `unknown`; its time limit is its own. A failure, a throw, an unusable answer or a
  review not started because the run was stopped is `unknown` with `review: <why>` as the
  `harness_error`. Its maximum per case (`maxUsd`) is asked before the run starts: each block and
  retry reserves a review per attempt at it, beside the attempts' caps, so a block starts only if
  the cap covers its attempts and their reviews. Review dollars are spent from the run's cap,
  never an arm's `usd` (ticket caps included); a review of unknown cost counts as its maximum. A
  stop aborts the signal a running review was given, waits for it, and starts no new one. A
  review runs inside its attempt: its attempt's cap stays reserved and its session stays live
  (other attempts' sandboxes deny its temp folder) until the review ends; one that spends more
  than its maximum is spent as it is, and the run's output says so.
  - The reviewer: the reader (`claude.ts`), which judged real PRs too until the fresh agent took
    over: an attempt has no version to run beside it here. Whatever `review.enabled` says. Its maximum
    and `--max-budget-usd`: the lower of its case's size's (S 20 min and $5, M 40 min and $10, in `bench/caps.ts`) and
    `--attempt-usd`; its minutes are that size's. `ship` resolves the attempt; `block` is recorded
    as `fix`; an `error` is the harness's failure, with what it cost (unknown when killed). The
    run's stop or the review's minutes kill its process group and close its output pipes, so one
    whose output something it started holds open still ends (`stopped`, at its maximum), and
    `bench/cli.ts run` still exits.
  - What it is given (the user, 2026-12-20: the ticket, the diff and the code), the same for both
    arms: the case's whole `ticket.md` (Interfaces included, which the hidden tests rely on), its
    done criteria numbered `C1`... in the brief, the diff base..tip, a copy of the code at the
    attempt's final commit (no git folder, symlinks as plain files), `AGENTS.md` and `REVIEW.md`
    from the base commit in its system prompt (no case has a `REVIEW.md`, so `(none)`), and
    `checks.json`: the suite and the test guard passed. The brief says there is no PR, CI or
    transcript because of the benchmark, so their absence doesn't count against it, and that a
    protected change the guard allowed needs no approval. Never: the arm (paths, branch, author),
    PR text, transcript, hidden tests or their result, the fix commit, the source PR or issue, or
    the attempt's commit id. The code and diff come from a fresh repo: the base from the checkout,
    the attempt's commits from its bundle, kept before any of its code ran (graded code may have
    changed grading's checkout and bare repo). An attempt may commit its own paths (a test log of
    its clone's folder, `<case>.<arm>.r<n>.a<n>`): in the copy's text files and file names and in
    the diff, its run folder's path becomes `<run>` and its name `<attempt>` (binary files are left
    as they are, and the diff loses its `index` lines, whose blob ids are of the text before). Only
    the reviewer's copy changes: the attempt's bundle and kept diff, and grading, don't.
  - Where: a folder of the run's own in the system's temp folder (its real path: macOS's
    `/var/folders` is `/private/var/folders`, and a sandbox denies by real path), made before any attempt starts
    and removed when the run ends (`Judge.places`): every attempt's sandbox denies it, so no
    attempt reads another's review. Not the run's folder: the reviewer is denied `~/.istack`. Each
    review has its own folder in it, with the copy, the review folder (`tempDir`, `folder` in
    `ClaudeOptions`) and an empty `CLAUDE_CONFIG_DIR` (as each attempt's), removed after it. The
    reviewer is also denied Read of the run's folder, the golden set and the checkout.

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
    null), `review_minutes` and `user_verdict` (null as written). Optional, so older files still
    read: `grading` (the grading log's path), `harness_error` (why its failure isn't the arm's),
    and `review_usd` (what its review cost the run, in none of the arm's dollars; set only when it
    was reviewed) with `review_usd_unknown: true` when that is the judge's maximum, its cost
    unknown. The report gives reviews a line of their own under the cost totals. A big ticket's line
    has `parts` too: `pass` or `fail` by the part's name. Reading refuses one whose `hidden_tests` disagrees.
  - `error`: an attempt that never started, and why. `skip`: a retry that wasn't started, with its
    `cause` (`run-cap`, `ticket-caps` or `stopped`) and `reason`. Both have `big: true` for a big ticket.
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
- `harness_error` is also set when the API cut claude off (`apiFailure`, `attempt.ts`): a usage
  limit, a refused login, or an outage, only as the stream's `result` event says it
  (`terminal_reason` `api_error` with its `api_error_status`). A request the API called invalid
  stays the arm's failure, and so does an install that failed after the attempt changed a manifest,
  unless npm's registry didn't answer or answered 5xx.
- Inconclusive instead of a decision (`gaps.ts`) when the harness failed an attempt in either arm,
  or the run's cap refused a retry to one arm only. A ticket's own caps are the same for both arms,
  so a retry they refuse counts against the arm that spent them.
- Big tickets are apart: their cost and time don't compare with a small one's, so the decision, the
  comparison and every table before "Big tickets" leave them out, gaps included, and that section has
  its own of each, with the parts each arm got right (each repeat's best try). Only the cost totals and
  the reviewer's agreement cover both. A results file without one reports as it did before there were any.
- Review page: `node engine/src/bench/cli.ts review --results <file> --golden <dir>` serves
  127.0.0.1 only (Host checked, JSON-only writes, CSP, text inserted as text). It shows 6 cases × 2
  arms, one resolved attempt each, shuffled from a seed (default: from the run ids, so a restart
  shows the same sample and skips what's reviewed). The page gets only a position, the ticket and
  the diff, never the arm. The timer runs server-side from the latest open of a review to its
  verdict, so a reload restarts it.

## Models and effort
Every role of iStack's runs on one model and effort, the usual: `claude-code`'s `models.default` and
`effort` in `.istack/agents.yaml`, Opus 5.6 at medium (the user, 2026-12-24). No code names a model.
- **The roles** (`ROLES` in `api.ts`): `builder` (a ticket's tries, fixes and last look), `checker` (whoever
  does the final check, and so also the planted changes that test it: a checker that ran on something else
  for those could tell them apart), `alfred`, `drafts` and `rough`.
- **Changed in settings**, one role at a time (`GET`/`PUT /settings/roles`): only a Claude model with a price
  in `.istack/prices.yaml`. `roleTerms` (`roles.ts`) is asked as each run starts, so a change holds from
  the next run and a restart loses nothing.
- **Said when it isn't the usual**: beside the role in settings, and for the builder on the ticket
  (`not_usual`).
- **Helpers** a builder starts run on its model and effort too (pstack, under "Runs").
- **`hard_design`** in the registry stays as a model the user can give one ticket. No rule picks it.
- Opus 5.6 needs Claude Code 2.1.354 or later: an older one asks for it with 32,000 output tokens, not
  128,000. The cloud job, the benchmark's container and the Mac proof pin 2.1.354. It also refuses a forced
  tool and thinking turned off; iStack asks for neither (`--json-schema` doesn't force one).

## Settings file
`~/.istack/settings`, or `ISTACK_SETTINGS`: one `key=value` per line, shared with Alfred's
`voice-mode.sh`. Every writer replaces only its own key's line and keeps the rest,
even a line nothing reads now, like the `effort=` an older version saved.
- `voice=on|off`: Alfred's voice mode. Missing or other values read as unset.
- `look=arcade|kitchen|midnight`: how the one-page window looks. Missing or other values read as
  midnight; the engine refuses to write anything else (400).
- `auto_merge=on|off`: whether the engine merges by itself. Only a valid `on` turns it on; the
  engine refuses to write anything else (400).
- `role.<role>.model=<id>` and `role.<role>.effort=low|medium|high`: what one of Claude's roles runs on
  instead of the usual ("Models and effort"). Missing means the usual, and so does a model with no
  price or any other effort. The engine refuses to write those (400).
- `outside_reviewer=<login>`: whose review on GitHub a PR also waits for ("An outside reviewer"). Missing or empty
  means nobody. A hand-edited line that is no login lets nothing merge past it.
- `cloud=on|off`: whether tickets run on GitHub's machines ("Runs in the cloud"). Only a valid `on` turns
  it on.
  `cloud_key`: the public half of the job's key, written by `pnpm cloud-key`.
- `daily_limit=on|off`: whether the daily money limit pauses work and holds up new work ("The daily money limit"
  under Conductor). Only a valid `off` lifts it: missing, other values and a file that can't be read
  mean on. The engine refuses to write anything else (400).
- `limit_today=<date> <dollars>`: the daily limit the user gave that day alone, a whole number from 0 to 1000 (the
  engine refuses anything else, 400). The date (`dateOf`) is that of the day the limit itself goes by (`dayStart`), so it
  holds through a change of time zone. Where that takes the clock back to the day before, a lower limit holds on and a higher
  one waits for its date. From the end of that date on the line says nothing. Missing, empty, an earlier date's or no such number means the usual limit.
- `names=Bob,Ricky,…`: the names agents are given (Name tags), parted by commas. Missing or empty
  reads as the starting names. A hand-edited line is read leniently: what isn't a name is dropped.
- `agent.<name>=on|off`: the user's switch for a registry agent (`<name>` is its key in
  `.istack/agents.yaml`, e.g. `agent.codex=off`). Missing means the registry's `enabled`. The app
  never writes the registry: it is the project's shared default.
- `repo.<owner>/<name>=on|off`: another repo iStack works on, by hand only ("More than one repo"). A line that
  begins with `repo` and is anything else is refused, never skipped.

## More than one repo
iStack's own repo is the `repo:` line of `.istack/agents.yaml`. Any other is a line of the settings, which stay
on this Mac: this repo is public, so no other repo's name is ever written in it. `readRepos`
(`engine/src/repos.ts`) is the one place that reads them.
- **One engine works on them all.** It has one store, one Runner, and so one daily limit and one limit on reviews
  at once. All else there is one of per repo, in a set (`RepoWork`, `repo-work.ts`): Alfred, his drafts and rough
  versions, starts, reviews, planted checks, merges, undos, autopilot's watch, the user's minutes and "Try it".
  A new watch that acts on a repo goes in there. iStack's own set is made as the engine starts; `OtherRepos`
  (`other-repos.ts`) reads the settings every two seconds and makes one for each repo they turn on. The window
  has GitHub asked about iStack's own and the repo it shows, so `OtherRepos` keeps the others' tickets up to date,
  every two minutes.
- **Turned off** (`off`), a repo keeps its set. What runs there goes on to its end: runs, reviews, planted checks,
  what is being filed, a merge GitHub was already asked for, and an undo. Nothing new starts, what was approved
  waits, autopilot there is over, and an app open to be tried is closed. A line in the settings that can't be read
  counts as off. Each part asks for itself, just before it starts something (`holds`); iStack's own has nothing to ask.
- **Keep the line, and write `=off`.** A repo whose line is deleted is as off only until the engine starts again. From
  then on it has no set: nothing settles a merge or an undo that was under way there, and the last guard, which goes by
  the settings, no longer looks for its name in what goes to another repo.
- **A repo iStack can't work on** (`wrongWith`): one GitHub refuses to this Mac's login or lets it only read, one
  with no commit, or one with no `pnpm-lock.yaml` at its top. Its runs wait with that sentence and lose no try, and
  it is looked at again every 30 seconds. A step that fails there asks the same first (`isOutsideOn`, `wrong-with.ts`), and
  counts as stopped from outside, so a run or a small pull request that is under way loses none either. GitHub's limit
  on asking says nothing of the repo. It holds up nothing in another repo but planted checks, while a change of its waits for a check.
- **Its name is GitHub's, letter for letter.** GitHub answers to another case, and to the name from before a repo was
  renamed, but writes its own name in its runs and links. So every look compares that (`full_name`) with the line in the settings, and until the
  user corrects the line its runs wait with "GitHub calls it octo/second: write it so in the settings file". No restart is
  needed after that. What was under way goes on to its end meanwhile: the done check goes by the name in the PR's own link.
- **After a repo is renamed on GitHub,** let what is in review or running there end, then write the new name in the
  settings in place of the old. Its open tickets come in anew under it, to be said yes to again; what iStack kept of
  the old name's tickets stays with that name, on this Mac only.
- **Which repo a request is about** (`which-repo.ts`): a read says `?repo=`, a write `repo` in its body, and with
  neither it is iStack's own. One that isn't on is refused, whatever the route. The daily limit, the names, the
  roles and the other settings are for all repos at once. `GET /repos` lists the repos, with what waits for the
  user and what runs in each, and what is wrong with it.
- **Small pull requests** ("Small pull requests") have a watch per repo, and the most that may be open at once is
  counted per repo, so that those of one that is off, or that GitHub refuses, take no place of another's. Their checks
  share the one slot of all reviews. While a repo is off, a check that runs there ends, and nothing is opened or lands.
- **The clean-up** ("Cleaning up") is one for all repos, as the folders are one: a copy, a log or a branch says which
  repo's run it is of, and only that repo's ticket decides on it. It goes on for a repo that is off. The user is
  asked on that repo's board; the list of old leftovers is of all repos, and says whose a copy is when it isn't iStack's own.
- **On the command line,** `--repo <owner>/<name>` names a repo that is on: `pnpm conductor sync|route`, `pnpm review`,
  the done check (`done-cli.ts`) and "Try it" (`try/cli.ts`). The ledger's rows say it by themselves.
- **No cloud there yet:** the cloud key, workflow and machine are iStack's own, so another repo's runs are always on
  this Mac, and its cloud setting says so (`NO_CLOUD`, `server.ts`).

In the window (`app/src/window/repos.ts`), with one repo the page is as it was: its name is a button that opens
GitHub. Behind it the window asks every 15 seconds whether there is another one, and every 2 once there is.
With another one on:
- **The name opens a list** (`repo-name.ts`, words in `core-repos.ts`): each repo that is on, what waits there, how many
  agents work there, what Alfred is at and what is wrong. Beside the name it says, in words, what waits elsewhere.
- **Each repo has a core of its own** (`core.ts`), with its own board, bar, chat, open panel and place, and the page
  is made anew at a switch. So a button only ever knows the repo it was drawn for, and an answer that comes late
  lands in its own core, which draws nothing while another shows. A core out of sight takes no keys, moves no focus
  and reads no board. What is the user's own (`Shared` in `core-state.ts`: look, voice, names, roles) is one for all.
- **A request can't leave out its repo.** The window asks through a bridge made for one repo (`bridgeOf`, `preload.cts`),
  which sends it with every request; the main process takes a request about a repo only through `about`, which gives its
  handler an address for that repo and nothing else (`which.ts`), and every address the engine is called at is made in
  one place (`addressOf`, `engine-client.ts`). A new channel is a `RepoChannel`, unless it is about no repo at all.
- **For a second after a switch** A, S, a yes and "File it" do nothing: nobody has read that ticket yet.
- **A repo that goes off while it is on show** (or settings that can't be read any more) makes way for iStack's own,
  with the reason (`fallBack`). The user didn't ask for that, so what they were typing or pressing ends there: the
  keyboard is on nothing, no letter is a shortcut until they have paused, and for a second a click counts
  only on the repo's name and its list (`holdClicks`). What they typed is there again once the repo is back on.
- **The pick is kept** (`calls/shown.repo`, a name no GitHub owner can have), as is what isn't sent and the last
  ticket of each repo but iStack's own (`calls/<owner>/<name>/`, `kept.ts`): in `calls/`, since they name a repo and no agent may read there. If
  the engine doesn't take that repo when the app opens, iStack's own shows with the reason; the pick stays.
- **What may open** in the browser goes by the boards and reports of the repos (`reach.ts`), each link by its own repo's.
- Autopilot that is on in a repo out of sight isn't said in the header; its settings and pill are in its own window.

What keeps them apart:
- **An odd line** (`repo.` with no repo's name, or neither on nor off) may be a private repo's. So until it is
  put right no run starts, no call's script prints anything of a ticket or draft and nothing is written to GitHub, an
  undo's branch neither, each saying which line it is. So it is for a file that can't be read at all. The engine says
  it as it starts too, or how many other repos it knows. A run that is at work as a
  line breaks counts as stopped from outside, not as a failed try.
- **At once.** Each repo has watches of its own on the one store. A review or a planted check is ended only by
  its own repo's; the limit on reviews at once counts all repos' (`isTaken`, `conductor/verdict.ts`), and one
  planted check runs at a time over all of them. It gives way to a change that waits for its check in any repo that is
  on, as both install packages on the one Mac.
- **Money.** There is one daily limit for all repos: `spentSince` (`conductor/day-spend.ts`) counts the runs, checks,
  planted checks and Alfred's answers of each, and at the limit what is going in any of them is paused. Only the
  ledger keeps their numbers apart.
- **Folders** (`kept-places.ts`). Alfred, his drafts and rough versions and every checking agent are denied all
  the engine keeps (`everyPlace`): each works on a copy elsewhere. A run is denied `work/`, `runs/`, all there is
  for calls and every temp folder whole (`othersPlaces`), as copies of code are in temp folders too, and its own
  clone, outbox, playbooks and temp folders are let back in (`letIn`): for reading, unlike for writing, the
  sandbox puts what is allowed over the folder it is in. No list names another repo, since Claude Code tells the
  agent what it may not read. The shell of a check, `pnpm review`'s too, and of a rough version is denied the temp folders the same way
  (`othersTemps`). The temp folders are shut as what they really are: a Mac's `/tmp` is a link, and through a
  link that is shut an agent can't reach its own folder either. A Mac's `git` may still read where its tools are
  (`toolPaths`), or each call takes over a second. This is on top of the rule that hides the whole home folder, and only while there is
  another repo: a run that began before one was turned on has that rule alone.
- **For calls.** `agent-drafts.md` and `rough.md` are one set per repo (`callFile`, `alfred/call-file.ts`):
  iStack's own beside the settings, any other's in `calls/<owner>/<name>/`. The scripts pick by the remotes of
  the folder the call is in (the skill's `whose.sh`), and say nothing in a copy of two of the repos. What a call
  about another repo asked for stays, and iStack's own file says only that something does. Autopilot covers
  iStack's own tickets, so such a call can turn it off and no more; agents' questions are read out, and answered, only on a
  call about their own repo. What those scripts ask of iStack names the repo of the call (`about`, the skill's `engine.sh`).
- **The last guard** (`private-names.ts`), beside the secret scan. A push (its files, their names, its
  messages), a pull request, an issue, a comment or a label to one repo that names another in the settings, on
  or off, is refused with the reason, unless GitHub says that anyone can read that one; when GitHub can't be
  asked, it counts as private. Pushes are looked over in `checkIncoming`, so that what is saved of a run leaves
  such files and commits out as it does a secret, also when a pause, a later look or another engine saves it
  (`namesFor`), and once more in `pushIncoming`; every `gh` call that writes in
  `guarded`; and drafts filed on a call in `whose.sh`. The reason never says the name, for a run's next agent
  is told it. A check's or a dispute's comment that is refused goes up without its words (`orShort`).
- **Small pull requests** keep to it too: their words and commits as a run hands them in (`checkPieces`), and their commits once
  more just before each push (`refuseNamed`), as they may wait for hours. The slot for checks and the two in CI are shared by all repos.
- **What the guard doesn't do:** it catches the name, `owner/name` in any case and as addresses, JSON, Markdown
  and HTML write it. It doesn't look over an undo's push, whose code is on that repo already, nor what a cloud run
  is sent, which is encrypted. It doesn't catch the name without its owner, over two lines, or inside a compressed
  file or picture, nor code or words copied without it: what keeps those apart is that no agent on one repo can read another's.

## Name tags
- Each coding run and each AI review is given a name from the user's list as it starts, in the
  transaction that claims it: a random one no agent working now has and, while there is one, that no
  earlier agent on the ticket had. A run that goes on by itself is the same agent, so it keeps its name
  while nobody else at work has it. With all in use, the lowest number is
  added ("Bob 2").
- Names live in their own table (`conductor/name-rows.ts`), made when missing, not by a numbered
  migration. They are kept off the attempt and review rows on purpose: those feed the ledger, the
  worker's brief, branches and PR comments, where a name must never show. Only `board.ts` reads
  them.
- The board says who builds or built it (the open run, else the last that opened a PR) and who
  reviews or reviewed it (the open review, else the latest that finished on the PR's present code).
  Work from before names has none, and neither has a check that ran no agent (a red CI).
- The engine cleans the list (`cleanNames`): trimmed, invisible characters, blanks and repeats
  (whatever their case) dropped; over 20 characters or 50 names is refused, saying why. An empty
  list puts the starting names (`STARTING_NAMES` in `api.ts`) back.
- The list is the last thing in every look's settings, since it grows; what couldn't be saved is
  scrolled into view, focus staying where it is.

## Attempt ledger
- A JSON Lines file on the user's machine: `~/.istack/ledger.jsonl`, or `ISTACK_LEDGER`. Never in
  the repo. Written by `pnpm ledger` and by the conductor when a run ends, never by an agent.
- Append-only. Each line has `v` (schema version, now 1) and `kind`:
  - `attempt`: `recorded_at`, `ticket` (the issue the PR closes, or null), `pr` (null for a
    conductor run that opened none), `type`, `risk` and
    `size` (the ticket's labels, or null), `agent`, `models`, `effort`, `tokens` (`input`,
    `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`), `usd`, `started_at`, `ended_at`,
    `wall_clock_s`, `outcome` (`merged`, `closed`, `open`, `reverted`, or `failed` for a run
    with no PR), `review_minutes` (or
    null; "Review time and approvals" below), `sessions` (transcript session ids).
  - `outcome`: `recorded_at`, `pr`, `outcome`. A later fact, such as a revert.
  - Either has `repo` when it is of another repo than iStack's own, in lower case. None means iStack's own, as
    in every line from before there was another. `pnpm ledger record` and `mark` take `--repo <owner>/<name>`.
    With another repo in the settings, `record` wants `--transcript` for a run's branch: those are named alike in
    every repo.
- Folding: the latest attempt line per repo and PR, with its outcome set by the latest line about that PR.
  Rows with no PR are never merged: each is its own attempt.
- Numbers, labels and ids only, never transcript text. A malformed line or an unknown schema
  version makes reading fail, naming the line; nothing skips or rewrites lines.
- Dollars come from `.istack/prices.yaml` (USD per million tokens by model id, with source URL and
  date checked). A model missing from it makes `record` fail.
- A streamed message appears on several transcript lines with the same `message.id`; it is
  counted once.
- Gotcha: Claude Code takes `gitBranch` from the folder a session was launched in, so a session
  launched outside its worktree shows `HEAD` on every line, even after it `cd`s in. For those,
  `pnpm ledger record` takes `--transcript` and a time window (`--from`/`--to`). Conductor runs
  start claude in their clone and write their own row from the session's transcript (see "Runs",
  End). When the branch search finds nothing, `record` fails and says so; it never writes a
  zero-token row.
- Not counted yet: side calls Claude Code logs outside the session's `.jsonl` files (for example
  compaction, in `subagents/model-calls/*.jsonl.record`).

## Conductor
- Ticket store: SQLite through Node's built-in `node:sqlite`, at `~/.istack/conductor.db`, or
  `ISTACK_DB`. Never in the repo. Created 0600 (SQLite gives its `-wal` and `-shm` files the same
  mode). WAL mode, so the engine and `pnpm conductor` can both open it; each opens it per use.
  An engine does that many times a second, so SQLite reads a statement when it is first used
  (`lazy-statements.ts`): reading all 300 at each opening took about three quarters of the time of
  a test with two repos. Only a process's first opening of a file reads them all, so that one the
  tables don't fit fails there.
  The engine's one read at startup (runs left open, see "Runs") logs a failure and starts
  anyway.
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
  `effort`, `minutes` and `usd` (null: a ticket has no limit of its own; older rows hold the budget they had), `reason`, `routed_at`. An `awaiting_approval`
  ticket has one with an agent; a `needs_user` one has only the reason; `new` has none.
  `labels` (migration 4, never in the API) holds the ticket's type, risk, size and complexity as
  they were when the route was decided (`json_object`), so a route pass can tell they changed.
- `sent_back` (made when missing, like `agent_names`): the route, labels included, a ticket had when the
  user last sent it back, for undoing that.
- `attempts` (migration 5), one per run, keyed by `(repo, number, attempt)`: agent, model,
  effort, `minutes` and `usd_budget` (0; a cloud run's one limit), branch, worktree, log, session (Claude
  Code's session id), pid, `owner_pid` and `owner_started` (the engine that started it),
  `started_at`, `ended_at`, `outcome` (`running`, `pr`, `failed`, `killed`, `orphaned`,
  `unstarted`, `stopped`, `superseded`, `ticket_problem`, `outside`, `paused`, `quiet` or `waiting`: "Small pull requests"), `fix_pr` (migration 6: the PR a fix run continues), `reason`, `pr`, `usd` (live while it runs, then final), and `counted` (0 once the
  ticket is requeued, so its failures start again from zero).
- `saved_work` and `spotted` (`kept-rows.ts`, made when missing), keyed by the attempt: whether the
  work of a run that handed in no PR is saved, why some of it isn't, and whether it is `further` than what the run started from; and the other problems a run
  listed (`title`, `body`), for draft tickets.
- `save_points` (`kept-rows.ts`, made when missing), one per row of `saved_work`: the commits the next run goes on from
  (`point`; null when it only gets them as a tag), what was left out and why (`left_out`), and whether the run
  itself went on from such work (`went_on`).
- `rough_work` (`rough/rows.ts`, made when missing), one per rough version or measurement, for good.
- `problem_drafts` (`problems/rows.ts`, made when missing), one per problem a run reported, keyed by the
  attempt and `n`, its place on the run's list (0: what is wrong with the ticket itself): the agent's
  words, Alfred's draft, its `state`, whether the user has seen that a ticket covers it, how often iStack
  closed while he wrote it, and the engine that is at it.
- `bodies` (migration 5), one per ticket: its issue body's sha256 `hash` and `excerpt` as last
  synced, and the hash the user `approved`. Migration 6 adds `text` and `approved_text`, the bodies
  themselves, so a review judges by what was approved; a ticket approved before it has no text, and
  its issue is used only if it still has the approved hash.
- `reviews` (migration 6), one per ticket and PR head, keyed by `(repo, number, head)`: the attempt,
  `pr`, `adapter`, the owner engine, `verdict` and `result` (the `ReviewResult`; null while it
  runs), `usd`, the part of it that is a `charge` for a review still open, `failures` (paid runs
  that came to nothing), `stops` (runs cut short by their engine quitting), the reviewer's `pid` and `pid_started`, the rendered `comment` and its
  `comment_id` (null until posted), `stale` (2 until its comment says so too), `counted` (0 once requeued or sent back for another
  review), and the done check after `ship` (`done`, `notes`, `checked_at`).
- `earlier_rounds` (made when missing), one per commit and run whose `fix` asked for nothing but proof, once that
  proof was handed in with no new commit: that verdict, while the commit's own row holds the review made since.
- `last_failures` (made when missing), one per ticket: the last `fix` its fresh agents gave the whole pull request,
  for whoever checks it next. A pass drops it. CI's failures and clashes aren't kept.
- `review_pauses` (migration 6), one per repo while its automatic reviews are paused: why and when.
  `review_waits` (migration 6), one per ticket in review: why its review hasn't started.
- `starts` (migration 7), one per approval that starts the work, until its run is claimed: a random
  `id`, `due_at` (when its undo time ends), and what it waits for (`wait`, `why`). `setState` drops
  it on every move, so no start outlives its approval.
- `awaited` (made when missing, like `agent_names`): what GitHub last said (`open`, `merged`,
  `closed` or `gone`) of each issue a ticket waits for that the conductor's tickets can't answer,
  and when it was asked. It needn't be a ticket.
- `ci_results` (migration 7), at most one per ticket in review: CI's finished result on its PR's
  `head`, noted while automatic reviews are off. `setState` drops it on every move too, so a new
  run's PR never shows an old PR's CI.
- `merges`, `moves` and `catch_ups` (migration 8): "Merging by itself" and "Catch-up report" below.
- `main_watches` (made when missing), one per merge the engine made: "When main breaks" below.
- GitHub: the conductor works on the `repo: owner/name` in `.istack/agents.yaml` (read by the
  engine at start and by `pnpm conductor` and `pnpm ledger record` per run), and every gh call,
  the ledger's included, names it with `-R`, so the folder gh runs in never matters. gh is
  looked up on PATH with `/opt/homebrew/bin` and `/usr/local/bin` added (`ghPath` in `gh.ts`),
  since an app launched from Finder gets only the system PATH.
- Sync (`syncTickets`) lists the repo's open issues
  labelled `status:triage` through `gh issue list`, then `gh issue view`s each of its tickets the
  store still has as `open` that the list left out, six at a time, and sets its `github` to `closed`,
  `unlabelled`, or `gone` when gh can't resolve the issue (deleted), keeping the last facts. It
  writes only GitHub facts (never `state`), all in one transaction after every gh call succeeded,
  and moves `updated_at` only on a real change, so a second sync changes nothing. A list of 1000
  (gh's limit as called) makes it fail rather than miss issues. Each gh call times out after 60 s.
- Routing (`routeTickets`, `decideRoute` in `route.ts`) takes the repo's `new` tickets whose
  `github` is `open`, in one transaction; routing again changes nothing.
  - An older ticket's `size:` label stops nothing, whatever it says. The first rule under `routing:` whose `match` fits (each named label equals one of its
    values; `{}` fits any ticket) gives agent and model. An agent that can't take work sends the
    ticket to the rule's fallback: switched off in settings (`agent.<name>=off`), off in the
    registry with no setting, or with no adapter (`ADAPTERS` in `workers.ts`, or the runner's
    `adapters`; only `claude-code` today). If the fallback can't either, the ticket goes to
    `needs_user`. Rules match on type, risk, size and complexity; for a rule, a missing or unknown
    complexity is medium, and a rule naming any other than low, medium or high is refused.
  - Claude does every ticket for now (the user, 2026-12-23): the repo's one rule sends any ticket
    to `claude-code`. Codex and Devin stay registered but off, and get no work.
  - Model and effort: what the builder runs on ("Models and effort"), whatever the ticket's labels and its
    earlier tries. `complexity:` is still read, and changes neither. What the user picks for one ticket at
    approval holds for all its tries (`pickedFor` reads it back from the route's reason, only after the
    route's own words, since what comes before may quote a run). A ticket that waits follows a changed
    setting at once (`refreshTerms`), and again as its run is claimed.
  - Needing the Mac (`macNeed`): whether the ticket's body, as last synced, says "needs the Mac", with
    what for ("needs the Mac: Xcode"), under `### Waits for` (or `### Depends on`, as today's form
    has it). "No longer needs the Mac" and "needs the Mac: none" are a no. It chooses between the cloud and the Mac
    ("Runs in the cloud").
  - The reason says it all in one line: the labels the rule matched, the rule and its pick, why
    an agent was passed over, and the fallback if it can take work.
    E.g. "any ticket → claude-code/default (rule default)".
  - The approval queue adds `why` to each waiting ticket (`explainRoute`): in plain words, what
    the rule matched the ticket as, the pick and the rule, the agent's strength (its
    `strengths:`), the fallback if it can take work, and why each other agent got nothing. E.g. "A
    docs ticket → claude-code/default (claude-opus-5-6), by rule default; docs is one of
    claude-code's strengths. Not codex: codex is off in the registry. Not devin: devin is off in
    the registry." Worked out when the queue is read, never
    stored; a reassigned ticket says "You picked …". The app shows it above the reason.
  - The registry check (`pnpm conductor check`, `checkRegistry` in `check.ts`; a test runs it
    on the repo's registry): every agent lists `strengths:`; every enabled agent has a rule that
    sends it work, or says `fallback_only: true` and a rule falls back to it; every rule names
    known agents and models (the loader's own check). An enabled agent with no adapter is a
    warning (its tickets fall back), and a failure when one of its rules falls
    back to an agent that can't run either.
  - Stale routes: in the same pass, an `awaiting_approval` ticket whose type, risk, size or
    complexity differs from its route's `labels` (or whose route has none, from before migration
    4) is routed again, which drops the user's reassignment or effort change; it is counted in
    `routed` or `needs_user`. A title change keeps the route. An `approved` ticket whose labels
    changed goes back to `awaiting_approval` first (`unapproveChanged`), then is routed again the
    same way: an approval holds for the route the user saw.
  - Withdrawal: in the same pass, an `awaiting_approval` ticket whose `github` is no longer
    `open` (closed, unlabelled or gone) goes back to `new` and loses its route, leaving the
    approval queue; relabelled, it is routed again. An `approved` ticket whose issue closed is
    withdrawn the same way, and a `needs_user` one, whose failures no longer count (below, `github`). `running` and `in_review` tickets keep their state.
  - Requeue (`requeue`, `POST /conductor/requeue`): the user's way from `needs_user` back to `new`,
    dropping the route and setting the ticket's attempts uncounted. The app's Requeue button calls it, then syncs and routes. Sync never
    changes `state`, so relabelling alone doesn't requeue. With `undo: true` it undoes a Send back
    instead (`undoSendBack`): straight back to `awaiting_approval` with the route kept in `sent_back`,
    its effort and its counted attempts as they were. The window does that for every ticket the board
    marks `sent_back`, so one that failed before still says so.
- Approval (`approval.ts`): `GET /conductor/queue` lists the repo's `awaiting_approval`,
  `approved` and `needs_user` tickets with their routes, and the `choices` a ticket may be
  reassigned to: each model of each agent that can take work (on, with an adapter). Each waiting
  ticket carries a `version` (`routeVersion`: a hash of its route's agent, model and effort).
  - Each decision (approve, un-approve, reassign, effort, send back, and requeue) runs in
    `onTicket` (`store.ts`): one `BEGIN IMMEDIATE` transaction that reads the ticket, refuses
    (`Refusal`, mapped to its HTTP status) unless it is still in the expected state, and only
    then writes. So a ticket that moved since the user saw it answers 409 and is never
    overwritten, even by another process. Decisions name a ticket of the engine's repo only (400
    otherwise).
  - Approve sends the `version` the user saw, and refuses (409) when the route changed since,
    when its agent can no longer take work (switched off, or no adapter), or when its `github`
    isn't `open`, so a stale queue can't approve something other than what was shown. Un-approve
    moves an `approved` ticket back to `awaiting_approval`, route unchanged, any start of it cancelled, and what was approved with
    it as it was before ("One agent per ticket"). Reassign takes an agent and a model key, refused (400) unless it is
    one of the choices; effort is low, medium or high only. Both keep the state and append to the
    reason ("reassigned by the user to claude-code/hard_design", "effort high, set by the user"), as a yes on a
    call does until it is taken back ("approved by the user on a call: “yes”").
    Send back moves to `needs_user` with the reason "sent back by the user; it was: …". The report
    lists such a ticket under what waits, never under "Stopped or failed".
  - An approved ticket waits in `approved` until the user presses Run, unless its approval asked to
    start the work (`start: true`; see "Runs", Starts).
- States (`TICKET_STATES` in `api.ts`, moves in `TRANSITIONS`; phase 1 only creates `new`):

  | From | To | When (phase) |
  |---|---|---|
  | `new` | `awaiting_approval` | routed (2) |
  | `new` | `needs_user` | no agent available (2) |
  | `awaiting_approval` | `approved` | the user approves; reassigning agent or effort keeps the state (3) |
  | `awaiting_approval` | `needs_user` | the user sends it back, or a route pass after its labels changed finds it with no agent (3) |
  | `awaiting_approval` | `new` | withdrawn: its issue closed, lost its label or is gone (2) |
  | `approved` | `running` | a run starts, once every ticket it waits for has merged, within concurrency and the daily money limit (4) |
  | `approved` | `awaiting_approval` | the user un-approves it (3), or rerouted before it starts, e.g. its agent was switched off (4) |
  | `running` | `in_review` | the run's branch has a PR, however it ended (4) |
  | `running`, `in_review` | `approved` | a run that ended without a PR, or a `fix` verdict: the next try, or the last look, by itself ("One agent per ticket") |
  | `running` | `awaiting_approval` | a high-risk ticket's run handed in a plan, or none: it waits for the user ("High risk: a plan first") |
  | `awaiting_approval` | `approved` | the user says what to change in its plan: the same agent plans again |
  | `in_review` | `approved` | the user picks another answer to a question of taste; undone, back to `in_review` ("Questions of taste") |
  | `running`, `approved` | `in_review` | the change to that answer is made, or can't be: the PR is as it was |
  | `in_review` | `awaiting_approval` | a `fix` verdict whose next try needs a new yes |
  | `in_review` | `needs_user` | a passed review whose done check finds something unproven; the `fix` past `max_review_rounds`, `block` or `error`; its PR was closed unmerged, or holds a secret |
  | `awaiting_approval` | `in_review` | the PR it would fix merged or got commits its review never saw, or CI, whose failure asked for the fix, now passes |
  | `needs_user` | `in_review` | the user's Review again, while its PR is open; or its PR merged (then `merged`, in one transaction) |
  | `running` | `awaiting_approval` | a run that ended without a PR, whose next try needs a new yes (4) |
  | `running` | `awaiting_approval` | the user's Stop (4) |
  | `running` | `needs_user` | the user's Stop as the run handed in its PR, which stays open |
  | `running` | `needs_user` | its agent says the ticket is wrong, unclear or impossible, on the first run too |
  | `running`, `in_review` | `needs_user` | its last look is over, or the failure that reaches `max_failed_attempts` (2 in `agents.yaml`) when it can have none (4) |
  | `running` | `needs_user` | a run that ended without a PR, the user's Stop included, when no agent can take the retry (4) |
  | `in_review` | `merged` | the review watch saw its PR merged, or the engine merged it itself |
  | `merged` | `approved` | its merge broke the default branch and was undone: the next try, or the last look, by itself |
  | `merged` | `awaiting_approval` | the same, when its next try needs a new yes |
  | `merged` | `needs_user` | the same, the second time, or when its issue is gone or it can have no last look |
  | `needs_user` | `awaiting_approval` | the user's Send back is undone, its route as it was |
  | `needs_user` | `new` | requeued through `POST /conductor/requeue` once the user fixed the ticket (route in 2, called by the app in 3) |
  | `needs_user` | `new` | put away with no failures counted: its issue isn't open work any more, and no PR of it merged |

  - `merged` is final but for a merge the engine undoes ("When main breaks"). On engine restart, an orphaned `running` ticket goes on by itself; only a failed try counts toward `max_failed_attempts` ("End", in Runs).
  - `approved` → `needs_user` (through `awaiting_approval`, in one transaction): Run on an issue
    filed by someone other than the repo's owner or gh's login (4), and a start of a ticket that waits
    for others and never could start (see "Runs", Waiting for other tickets).
  - `github` is separate from `state`, and sync never changes `state`. Routing acts on it: a `new`
    ticket that isn't `open` is not routed, and an `awaiting_approval`, `approved` or `needs_user` one is
    withdrawn to `new` (`withdraw`). A `needs_user` one with a PR is left to the review watch
    (`#putAway`), which first sees whether that PR merged and so closed the issue. A run checks it again
    as it starts. `running` and `in_review` ignore it.

## Runs
- The worker port (`worker.ts`): every agent runs through a `WorkerAdapter`, whose `run` gives a
  `WorkerRun`: `start` (its isolation and the agent; resolves once running, with a promise for
  its end), `stop`, `kill`, `recover` (a run a gone engine left), `settle` (stop what it left
  before anything is read), `outcome` (its failure and denied actions), `pr`, `discard` and
  `usage` (for the ledger row). The Runner (`run.ts`) owns the pause, the log, recording and the
  ticket's next state; the adapter owns everything about its agent, isolation included. Claude
  Code's (`claude-adapter.ts`) makes the private clone below; an agent with its own VM makes
  none. The Runner takes its adapters from `RunnerDeps.adapters` (default `WORKERS`), and routing
  counts an agent with none as unable to take work. `engine/test/conductor-worker-port.test.ts`
  plugs in a fake second agent this way.
- Start (`launch.ts`): from the Run button (`POST /conductor/dispatch`) or an approval that asked
  for it (Starts, below), never from a plain approve. The engine
  `gh issue view`s the issue (facts, body, author), upserts its facts and body, then `claimRun`
  (`dispatch.ts`) in one `onTicket` transaction (`BEGIN IMMEDIATE`, so of several dispatchers
  only one starts it): the ticket must be `approved`. An issue whose author is neither the
  repo's owner nor gh's own login (`gh api user`) goes to `needs_user` with no agent and the
  reason (409): the repo is public, and an issue's body is the worker's instructions. If its
  body changed since approval (`bodies.approved` ≠ the hash of the body just fetched, the one
  the worker gets, compared inside the transaction), its issue isn't open, its
  route has no agent, the agent can't take work, or its labels changed since routing,
  it goes back to `awaiting_approval` with "not started: <why>" on its reason
  (409). One that waits for other tickets is held or goes to the user (below). Concurrency (`concurrency` per agent in `agents.yaml`, counting `running` attempts) and the
  daily money limit (below) answer 409 and leave it `approved`. Otherwise it writes the attempt, owned by this engine (its pid
  and `ps -o lstart` start time, in UTC), and moves the ticket to `running`. 503 when the engine
  runs no workers (an engine started without them, as some tests do), or runs with the sandbox
  off (`ISTACK_WORKER_SANDBOX=0`): workers run only in it.
- The daily money limit: `daily_cap_usd` in `agents.yaml`, or what the user made it for today alone (`limit_today` in
  the settings file), on unless the user switched it off (`daily_limit` there). `todaysLimit` (`dispatch.ts`) is the
  one place that says which: all that starts goes by it through `startLimits`, all that is going through `goingLimit`,
  and the window through `dailyLimitSetting`. So another amount counts at their next look, and what waited or was paused
  goes on by itself. It is the only limit there is: no ticket, plan or check has a time or money limit
  of its own. `moneyLimit` (`dispatch.ts`) decides for runs, reviews and Alfred: once today has spent it, nothing
  new starts, by the rule read inside the transaction that claims each, and what is going on this Mac stops as below.
  At 0 nothing may run. What a wait says of tomorrow goes by the usual limit, which counts again then (`moneyWords`).
  - While it can't be told, it counts as reached: with no price table that can be read (`keptPrices` keeps one that was
    read, never a failure, so the next look tries again) nothing new starts and what is going is paused. With an
    `agents.yaml` that can't be read, or a limit in it that isn't a number, nothing new starts either, and what is going goes by the last
    limit that could be read (`goingLimit`), or is paused when there is none. The ticket, the run's log and a line on
    every page (`limits_wrong` on the board) say what is wrong. Switched off, only the wrong registry holds up work.
  - What is going is stopped only when two looks in a row say so: the limit is read before the day's cost, and may be
    switched off in between.
  - Spent (`day-spend.ts`): the dollars of all that costs money, each in its own row, as they grow. They count on
    the day they were spent: `day_starts` keeps what each row had cost as a midnight found it at work, so the new day
    counts only the rest. A day begins at the first new dollars after midnight (`beginDay`), whoever writes them, so
    a restart loses nothing of it.
  - What a run has spent is read every second from the transcripts Claude Code writes, its own and each
    helper's (`live-spend.ts`); a review's, an answer's and any other single question's, from the stream claude
    answers in (`review/meter.ts`). A model with no price counts as the dearest in `prices.yaml` while it goes
    (`costSoFar`), and so does usage in fast mode or in the US alone, which the table has no price for; the ledger never
    guesses. A line of a transcript over 16 MB is passed over. The message being written isn't in the transcripts yet, so the limit can be passed by
    about one message for each agent at work.
  - A run is paused (`pause.ts`, `Runner.#halt`): its work is saved (`saveNow`), its agent is stopped, and it ends as
    `paused`. That is no try. One that has ended by itself meanwhile hands in its work instead. Its next run is queued at once and goes before all that hasn't begun, however long
    that has waited, the one that began first in front (`dueStarts`), within its repo. It starts by itself when there is room: after midnight, or with today's
    limit raised or the limit switched off. It gets the work back as it was (`putBack`), half-written files of a
    helper's too, and goes on in the same conversation. The row in `starts` is all that says so, so a restart keeps it. The ticket
    says what is paused, what is kept of its work and when it goes on: "nothing is lost" only when nothing was left out
    of the save, else which files and why (`pausedWait`). What it left on this Mac stays ("Cleaning up").
  - A run that is still being set up (its clone, its packages) costs nothing and isn't stopped: it is paused as its
    agent starts.
  - A check can't be paused halfway (`untilLimit`, `check-limit.ts`): a review, a planted check or the check of a small pull request is stopped, what it
    cost counts, and it is done again from its start when there is room. That is no failure, no stop and no round of
    fixes. CI red is still sent back for a fix, as that asks no one. A review of the same commit that was stopped two days in
    a row (`limited_reviews`) doesn't fit in a day: it goes to the user, who may raise today's limit or switch it off, and ask for it again. A stop
    at a limit the user lowered for that day doesn't count as one of the two (`noDayFor`).
  - "Small pull requests" go on at the limit but for their checks: one is opened, and one that passed lands, as that costs
    nothing. One whose check was stopped is as it was before: no try of it is used, and it isn't a no. It goes to the user by the
    same rule of two days in a row.
  - "Product questions" wait beside it. A paused run keeps its questions open, and its next run is told every answer that
    came meanwhile; it goes on without one too, as it was cut short. An answer starts nothing over the limit: the start then
    waits for room. Of a ticket that waits for both, the start says the answer, which the user can give; one that is
    paused says so, with the question beside it.
  - The outside reviewer ("An outside reviewer") costs nothing. A pull request goes on waiting for it while the limit is
    reached: iStack still asks for its review and gives up after the same 2 hours. What it asks to change, and a check
    after it, wait for room like any other work.
  - Alfred's answer, a draft, a rough version and the check of a new pstack finish what they are at, as each has a
    time limit of minutes. No new one starts.
  - This Mac can't pause a run in the cloud, and only its own agent says what it used, so it has one limit, whatever
    its ticket (`cloud-limits.ts`): 180 min and $37.50, a plan or a last look too. It starts only if all of those
    dollars fit in the day, counts at all of them from its start, and at the
    daily limit goes on to its own end. While they are more than a whole day's limit it waits until today's is raised or the limit is off, and says so.
  - A cost that can't be learned counts at what was last seen of it: a run with no transcript or with a model
    `prices.yaml` leaves out at what its agent reports, else at what was counted as it went; so does an answer or a check that
    was killed.
  - Switched off, nothing waits for it and nothing is paused. The switch is read last before a claim, so switching it on
    also holds a run that is about to start, and pauses those at work.
  - `GET`/`PUT /settings/daily-limit` (`DailyLimitSetting` in `api.ts`) and the board's `daily_limit`
    give the switch, the amount today goes by (`limit_usd`), the usual one while that is another (`usual_usd`), today's
    spend, and what those dollars are: `cost`,
    from `cost_kind` of the agents that have an adapter. `plan_share` is usage of the user's Claude
    plan at API prices, `charge` a real charge; anything else is told as unknown. The window's switch
    is "Daily money limit", among `settings.toggles` (id `daily_limit`), so every look draws it.
    - Under it is the box for today's own limit (`core-limit.ts`, drawn by `looks/name-form.ts`): a `PUT` with `{today}`,
      as the user typed it, or null for the usual one again. It says what today's is, what it goes back to and why one was
      refused. Only that route writes it, and no agent's run can reach the port or the settings file.
- Starts (`starts.ts`): `POST /conductor/approve` with `start: true` approves and, in the same
  transaction, queues a row in `starts` due `UNDO_MS` (6 s) later; its answer has that `start`, so
  the window can time the undo by its `at`. 503, approving nothing, when the
  engine can't run workers. The window sends it with each yes. The user's yes on a call queues its start the same way
  (Calls, "A yes starts the work").
  - The engine looks every second for due rows, paused work first, then first come first, and launches each as Run does, so
    an edited or closed issue goes back before any limit is checked. One at a limit is noted (`slot`,
    `daily_limit`, whose `why` says in plain words what is spent and when there will
    be room; `paused` for a run that goes on) and from then on asks GitHub nothing until the limit lifts or the store shows,
    after a sync, that it no longer fits; an edit no sync has seen shows when it starts. After a
    failure, such as gh being offline, it tries again 30 s later (`retrying`). A ticket that no
    longer fits goes back or to the user, as with Run, and its row goes with it.
  - One approval never starts two runs: the claim re-reads the row inside its transaction and
    refuses unless it has the `id` it was made for, so a Run, an un-approve, a second approval or
    another engine that got there first wins. A next try queues a row of its own.
  - The rows are the only memory, so a restarted engine carries on. A stopping engine claims
    nothing more (`main.ts` stops the watch before the runs), and a run claimed but still without
    its worker never gets one: `Runner.shutdown` waits until it is recorded as `orphaned`.
- Waiting for other tickets (`waits.ts`): a ticket starts only once every ticket its issue names under
  "Depends on" (older tickets) or "Waits for" has merged. Everything else runs beside it.
  - Read (`ticketsNamed`) from the body the user approved: `#12`, `owner/repo#12` and issue or pull
    links of this repo, with any words around them. "none", "nothing", an empty section and "needs
    the Mac" name no ticket. Text that names something else (a draft's `#T02` or `T02`, a bare `12`,
    "issue 12", a range, another repo) goes to the user rather than being guessed at. So does a "none"
    that names a ticket ("none until #12 merges"), unless only in a remark in brackets, as in "None
    (its wiring waits for #39)".
  - Judged (`judgeWaits`) from the store alone, inside `claimRun`'s transaction, after the checks that
    send a ticket back and before the limits, so Run and an approval's start are held alike. A held
    ticket stays `approved` with a start whose `wait` is `ticket` and whose `why` names what is left
    ("waiting for #12; it starts by itself once that has merged"). Run queues that start when there was
    none and answers 409, so a held ticket always starts by itself.
  - Merged means the ticket's state is `merged`, or a merged PR closed its issue. A run or a PR under
    way (`running`, `in_review`) is waited for as it is, since what comes of it moves the ticket.
    About any other, `launch` asks GitHub before the claim (`askAwaited`, `fetchAwaited` in `sync.ts`)
    and keeps the answer in `awaited`: that is how work done by hand, or an issue that is no
    ticket, is known. Only the ticket's own `merged` counts for as long as it stands: a merge can be reverted, so what
    GitHub said, "merged" included, is asked again before each claim, and doesn't count once a sync has
    changed the ticket waited for. The watch asks again every 5 minutes, and at once after such a sync.
  - Never startable, so to `needs_user` with the reason: a circle (named in full, by the approved
    text of approved tickets and the synced text of the rest), itself, an issue closed with no merged
    PR, one that doesn't exist, or text that can't be read. The user corrects the issue and tries
    again. A ticket that waits for one that is stuck, however far down, goes on waiting and says which.
  - The watch tries a start that waits for others aside, one try at a time each and
    `MOST_ASIDE` (4) in all, so a slow GitHub never holds up the next start and many waiting tickets
    never start many `gh`s at once. Those that wait for the same issue share one answer per look. A
    waiting start takes no slot.
- Approval and the body: sync stores each listed issue's body as a hash and a 280-character
  excerpt (`bodies`, migration 5). The queue shows the excerpt, and its `version` is 8 hex of
  the route's version then 8 of the body's hash, so approving after either changed is refused,
  naming which; approving records the body hash approved.
- Pre-install (`preinstall.ts`): after the clone and before claude starts,
  the engine runs `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile` in the
  clone, on the base tree, outside Claude's sandbox (pnpm's file locks are denied inside it), and on
  a Mac behind the lock of a tried pull request (`try/lock.ts`), with the clone and the run's temp
  folder as its own. npm runs in an empty folder of the engine's, not in the clone, so no `.npmrc` or
  `node_modules/.bin` there chooses what runs. Electron's own download follows, where it is used (`getElectron`); pnpm stays the version the engine named, whatever the
  clone's `packageManager` says. `conductor-preinstall.test.ts` tries each.
  - Of the branch's own files alone: a killed run's work that the run goes on from is put back only after (Saved
    work), so nothing an agent wrote there is read or run outside the sandbox. When that work changes a file pnpm
    reads, the packages are those the branch began with, and the brief says so.
  - Only a lockfile whose every `resolution:` is pnpm's one-line integrity-pinned form from the
    npm registry (`lockfileRefusal`): a tarball from another host, a git repo, a local folder or
    an unreadable form is refused, logged, and nothing is installed. No lockfile, no install.
  - Its own environment (`preinstallEnv`): the worker's (`runEnv`: allowlisted variables, the
    empty npmrc, the repo's pinned pnpm, caches and the store in the run's temp folder) minus
    every `CLAUDE_*` variable, with HOME the run's temp folder (no `~/.ssh`, `~/.npmrc`),
    `GIT_ALLOW_PROTOCOL=https`, `GIT_SSH_COMMAND=false`, `GIT_TERMINAL_PROMPT=0`, and
    `pnpm_config_package_import_method=copy` (no file is a hardlink into any store).
  - Owned: it runs in its own process group, killed at 10 minutes, or by `stop()` (a pause,
    a Stop or the engine shutting down); after a stop claude never starts (the Runner now stops a
    run that is still starting, recorded `unstarted`).
  - A failed install is logged and the run goes on; the brief's "Packages:" line says what
    happened. Proof: `docs/proof/worker-preinstall/` and `conductor-preinstall.test.ts`.
- Isolation (`isolation.ts`, the Claude Code adapter's; `isolatedClone` is the one call, so an
  agent that brings its own machine can skip it). The engine never touches the user's checkout
  and needs none, so the packaged app runs workers too. Beside the ticket store (`~/.istack`):
  - `mirrors/<owner>/<name>.git`: the engine's bare mirror of the repo, cloned once from
    `https://github.com/<repo>.git` (gh's login as the credential helper; `ISTACK_REMOTE_URL`
    overrides the URL for tests) with `gc.auto=0`, `core.hooksPath=/dev/null` and
    `transfer.fsckObjects=true`, then `fetch --prune` before each run, which also sets its HEAD
    to GitHub's default branch. One run at a time per mirror (`serial`).
  - `work/<owner>/<name>/issue-<n>-<attempt>`: the run's private clone (the attempt's
    `worktree` column, named before clones), `git clone --no-local --single-branch` of the
    default branch from the mirror (never a local clone, which hardlinks objects; a clone with
    any file of more than one link is refused), then a new branch
    `istack/<n>/<agent>/<attempt>` and no remote. Whatever an earlier engine left at that path
    is removed first. Every git command the engine runs has no global or system config
    (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM`), no replace objects, no lazy fetch,
    no hooks, fsmonitor or background maintenance (`NO_MAINTENANCE`: it outlives the command, and
    a `.git` deleted while it writes fails with ENOTEMPTY), only `file` and `https` transports, and
    is killed with its process group past a timeout.
  - The run's temp folder beside its log (`.tmp/`, 0700): its TMPDIR, XDG folders, npm cache,
    pnpm store, an empty npm user config, a git config with only the user's name and email
    (`GIT_CONFIG_GLOBAL`), and `bin/pnpm`, which runs the repo's pinned pnpm (the worker's PATH has no
    pnpm of the user's): the one the pre-install left in `npm/`, else through `npm exec`. What the run
    is given there to run on, nothing in its sandbox may write (`RUN_TEMP_DENIED`): `bin/`, `npm/`, both
    configs and pnpm's settings folder. PATH has only whole paths, so none means the clone.
  - Claude Code's own temp folder for the run, `/tmp/ist-<session prefix>` (`claudeTemp`, 0700,
    refused if it exists), as `CLAUDE_CODE_TMPDIR`: its sandboxed commands' TMPDIR lands there,
    not in the shared `/tmp/claude-<uid>`. It must be short: with a long one Claude Code falls
    back to the shared folder (probe 10).
  After every run (and for each run a restarted engine takes over) the engine deletes the
  incoming ref, both temp folders and, unless it holds something that is nowhere else, the clone.
  What stays, and when the rest goes, is in "Cleaning up".
- Saved work (`saveWork`, `isolation.ts`): the work of a run that handed in no PR is kept in the mirror as
  `refs/istack/saved/<n>-<attempt>`, and the ticket's next run goes on from it. No matter what died, the agent, the
  engine or the machine: an engine that takes a run over saves it from its clone as the first would have. The clone as it
  was made is noted beside the log as claude starts, so that engine too can tell when its git folder isn't the
  same any more (`checkCloneGit`).
  - What: its commits, by the same `harvest` as a push, and on top one commit of its uncommitted files, byte for
    byte, whatever `.gitattributes` says (`commitRest`). Its point (`SavePoint`) says which is which and where the run
    began. All of it is read and checked in a throwaway repo inside the mirror (`quarantine`), which reads
    the mirror's objects and writes only its own, and is deleted after. So the mirror never holds what is
    refused, and no config, hook or filter of the clone runs. Nothing of it leaves this machine.
  - When: once the run has stopped and before its clone goes; and its new commits every 5 minutes while it works
    (`saveCommits`), as far as they pass. Uncommitted files stay on the disk until it has stopped: the agent may be
    writing them. `Runner.saveNow` saves the commits at once, and answers when they are on the disk and noted.
  - In this order: the ref, written through to the disk (`core.fsync`), then its row, then the clone goes. So an
    engine killed anywhere between leaves either the clone, saved again by the next one, or a row whose ref is there.
  - When a save fails: what is refused is given up, as no second look would change it (`Refused`). Anything else, a
    full disk or a git that was cut off, never costs the work: the clone stays (`Saved.kept`), its commits are saved
    if they can be, and the ticket and the log say so and where it is. It is tried again at the engine's next look
    (`#saveKept`), then after a wait that doubles up to an hour, and at once as the ticket's next run starts; by any
    engine, when the one that kept it is gone. Until then the clean-up leaves it alone, whatever became of its
    ticket ("Cleaning up"). A lock that
    a power loss left on the save's own ref is cleared first. Commits that git's own check refuses are refused
    whole, as for a push.
  - Two engines: one claims a run it takes over (`takeOver`), or a kept clone (`takeKept`), before it touches
    anything of it, so neither deletes what the other is saving.
  - What isn't saved (`left-out.ts`): a file with what looks like a secret or that is named as one (`.npmrc`), one
    in `.github/`, a link, a file that is also another file (it could be one the worker may not read), a pipe or
    device, one whose name git's own folder could have on some disk, and the biggest when all of it is over 20 MB.
    Each is named with why, never with what it holds, on the ticket, in the log and to the next run; the rest is saved.
    A run's last commits that a push would be refused for are kept as uncommitted changes, without what is
    refused of them. Ignored files, each `node_modules` that the branch has no file in (`packages.ts`; a test's
    fixture has some, and what is new there is work) and repositories inside the clone aren't saved either, nor
    any file mode but whether it can be run, nor what was staged. With a submodule in the branch the commits alone are. A name that looks like a secret is
    never written down either, a folder's included. An uncommitted `.gitattributes` or `.gitmodules` that git's own
    check refuses is left out by itself. A file or folder renamed in upper and lower case alone is saved under its
    new name, though git sees no change on a Mac's disk (`onlyCase`).
  - It is `further` when its files are neither those the run started from nor those any run of the ticket
    saved before. Only then does it keep a run from being a failed try, so one that stands still counts.
  - Back (`put-back.ts`): the work the next run goes on from is the last since the ticket's last PR
    (`goesOnFrom`). Its clone starts at the commit that work began from, not at the newest of the default
    branch, has its commits as commits and the rest uncommitted, and nothing staged. The brief says so, that the
    ticket's text has changed since the work began if it has (a hash of it goes along with the save, from run to run), and that iStack brings the default branch in, as with any PR that is
    behind. Refused (`cantGoOn`): a ref that isn't that run's or doesn't hold what the row says, and work that adds
    a link or a submodule. A PR's branch must still be where that run found it or pushed it. Git writes the
    files, from its objects alone: it goes through no link and never into `.git`, and runs no filter.
  - When it can't be put back, the next run starts at its branch as it is and gets the work as the tag `saved-work` alone
    (`bringSaved`), with how to look at it; when that branch has moved on since, the brief says to make only the changes
    `git diff HEAD...saved-work` shows, for the tag's whole files would undo what was merged. So does one in the cloud, always. The
    user can fetch the ref too: the run's log has the command. It goes on with the ticket's conversation all the same: its
    brief says that the clone it remembers is gone, with all it didn't hand in, and where that work is.
  - Known gaps. A run that goes on from uncommitted files, commits something new and then loses its whole clone
    leaves its commits alone: those files stay in the save of the run before, by its ref, but aren't put back.
  - It goes once its run hands in a PR after all, and by the clean-up once its ticket is over ("Cleaning up").
- pstack (`playbooks.ts`): each run gets its own copy of `vendor/pstack/` in `.playbooks/` beside its
  log (files 0400), as in the packaged app the original is inside `app.asar`, where Claude Code can't
  read; it is deleted with the clone. Claude Code loads the copy as a plugin (`--plugin-dir`, which
  `--restricted` allows), so pstack's two agents are there to start as helpers. A brief that starts a
  conversation, one that plans or takes a last look included, begins with pstack's router (`potetoMode`: the
  `poteto-mode` skill, whole), which picks the playbook. It is not started by its slash command, for which Claude Code
  sends the brief twice. The other skills are read as files, since the `Skill` tool refuses nearly all of
  them and a worker doesn't have it. The whole brief wins over pstack: `BUILDER_RULES` and
  `pstackSection` (`pstackReading` for a run that changes nothing) say where they clash.
  - Helpers write code: one at a time in the run's clone, or side by side in copies of their own ("Helpers side by
    side"). They never commit. They run on the run's
    own model and effort, by three variables in `workerSettings`, over what the lead asks for and what
    `poteto-agent.md` names, a model only Cursor has.
  - No hook runs (`disableAllHooks`): one in a plugin would run outside the sandbox. pstack has none, which
    `playbooks.test.ts` checks.
  - `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` (`runEnv`): by default Claude Code stops helpers 10 minutes
    after the lead goes quiet, and pstack's lead waits while they work. One that hangs beside a quiet lead is noticed as the run gone quiet is.
  - A change the agent finds trivial skips pstack, if iStack agrees ("A trivial change").
  - Read-only: `--add-dir` opens the folder to Claude Code's file tools, and to its shell for writing
    too, whatever the files' modes. So the folder is in the sandbox's `denyWrite` (without it a
    script run with `node` rewrote the copy, on Linux and on a Mac; an `Edit` denial alone doesn't
    stop that), and `Edit` and `Write` rules deny it to the file tools.
- Comment step: the brief (`pstack-steps.ts`) has the worker follow pstack's `no-comments`, unedited, from
  its copy, before it hands in, with Comment Sicko as a subagent. That spawn is required, whatever the
  ticket's size, unless the change is trivial ("A trivial change"). The scope is the run's
  diff (`git diff <the commit it started from>`), and pstack's rules alone say what stays in it, by the
  user's choice (`docs/plans/istack-plus-pstack.md`): what an outside system forces, a public API's docs,
  licences, lint notes and links to an issue. A comment on a surprise in our own code goes, even one on a lock or a race, unless it is one
  of those. Nobody is there to approve, so it takes the skill's unattended way, and the PR lists what it
  may not delete and what it left open. Only the brief asks for all this; the engine can't check it.
- Decision log: the brief has the worker follow pstack's `show-me-your-work`, unedited, with its TSV at
  `decisions.tsv` in the outbox (`log.sh` can't run there, so it writes the rows with its file tools).
  - `Runner` takes it (`takeDecisions`) once the run is settled, however it ended, and keeps it with the
    attempt in `decision_logs`, a table made when missing. Read as untrusted (`readOutboxFile`), at most
    128 KB; one that holds a secret is dropped whole; paths in the clone are given as in the repo and
    others of this Mac are taken out; lines that aren't pstack's six columns are left out and counted.
  - It never fails a run: with none that can be kept, the note says why, and the ticket shows it.
  - `decisions` on a board's ticket says whether there is any; `GET /conductor/decisions?number=` has
    every run's, the last one's first.
- PR bodies: the brief (`BUILDER_RULES`) asks for the template's sections plus `## Evidence`, a before
  and after. It has its own heading so the output it quotes never lands in the proof rows the done
  check reads.
- Fix runs: a ticket whose last review asked for fixes is approved and run like any other, but
  continues its PR. The attempt keeps the PR's branch and has `fix_pr`; the claim needs GitHub to
  show the PR open at the commit reviewed. `isolatedClone` clones that branch from the mirror, and
  the base is the commit reviewed. The brief adds the findings and the PR's body, both quoted as
  data. The push is a fast-forward with `--force-with-lease` on the reviewed commit, so it neither
  overwrites a push made meanwhile nor recreates a branch deleted by a merge; then
  `gh pr edit --body-file` updates the body. If the PR merged, closed or moved, nothing is pushed,
  the outcome is `superseded` (not a failure) and the ticket goes back to review. A fix that CI
  asked for isn't started once CI passes on that commit: the ticket goes back to review. A fix may hand in
  a dispute (`disputed.md`), with a commit or without ("The group").
  - The PR's tree was written by an earlier worker, so what the engine does outside the sandbox
    can't trust it: when the PR changes a file pnpm reads, adds a link or holds a
    `node_modules` (`unsafeToInstall`), its packages come from "New packages" or not at all, and `AGENTS.md` comes from the default branch.
- Logs: `<runs>/<owner>/<name>/issue-<n>-<attempt>.log`, where `<runs>` is `runs/` beside the
  ticket store (`~/.istack/runs`); the brief sits beside it as `.brief.md`, and `.out/` (`.out.taken/` once it ended) beside
  it is the run's outbox, the one folder outside the clone its file tools may write to
  (`--add-dir`).
  Logs and briefs are 0600, the folders 0700. A plain text tail of the stream: tool calls, text,
  `DENIED:` lines (each denied action, named from the result's `permission_denials`), stderr,
  and an `ended:` line.
- The worker (`claude-worker.ts`): `claude -p` in the clone with the brief on stdin and these
  flags, in order: `--output-format stream-json --verbose --restricted --tools
  Read,Edit,Write,Glob,Grep,Bash,WebSearch,WebFetch,Agent --permission-mode dontAsk
  --permission-prompts none --strict-mcp-config --settings <workerSettings> --add-dir <outbox> <playbooks>
  --plugin-dir <playbooks> --model --effort --session-id --allowedTools …
  --disallowedTools …`. `dontAsk` denies anything not on the allowed list: edits inside the
  clone and outbox, web search and fetch, and the clone's `package.json`
  scripts except the ones that start or package the app (`start`, `engine`, `ledger`,
  `conductor`, `package`, `e2e`, `e2e:mac`; e2e on worker code runs only in CI), `node`, a fixed set of git commands that never leave the
  machine. File edits name their folders (`Edit(/**)` and `Write(/**)` for the clone, and
  `//<outbox>/**`; a run that only plans or looks has both for the outbox alone, as Claude Code 2.1.347 refuses
  its Write tool without the `Edit` rule: `node test-support/shown/look-proof.ts`), never `Edit(*)`: Claude Code adds `Edit` allow rules to the sandbox's
  writable paths. No gh at all: the brief carries the issue. Denied outright: curl, wget,
  `git push`, `git … --output`, `gh *`, `node -e|-p`, `pnpm exec|dlx|publish`, and edits under
  `.claude/`, `.git` and the run's `.playbooks/`. Never
  a skip-permissions or bypass flag; `--settings` also disables bypass and auto mode and sets
  empty commit and PR attribution. Its environment is an allowlist (`workerEnv`):
  `WORKER_VARIABLES` (PATH, HOME, USER, LOGNAME, SHELL, LANG, TERM, `CLAUDE_CONFIG_DIR`,
  `CLAUDE_CODE_OAUTH_TOKEN`) and `LC_*`, nothing else of the engine's (no `GH_TOKEN`, `AWS_*` or
  `ANTHROPIC_*`: runs bill the plan, never the API). Claude Code never passes
  `CLAUDE_CODE_OAUTH_TOKEN` to Bash, and the settings deny it to sandboxed commands too
  (`sandbox.credentials.envVars`). `runEnv` adds the temp folders' paths and git config, by
  environment (`GIT_CONFIG_COUNT`), turning off hooks and fsmonitor whatever the clone's config
  says. The engine's own git and gh get the engine's environment (`toolEnv`).
- Sandbox (always; `ISTACK_WORKER_SANDBOX=0` turns dispatch off): `--settings` turns on Claude
  Code's Bash sandbox for every command, none excluded (`sandboxFor`). Bash and what it starts
  may write in the clone, the outbox and the temp folder, but never the clone's `.git/config`,
  `commondir`, `config.worktree`, `hooks`, `info`, `shallow` or `objects/info/{,http-}alternates`
  (`denyWrite`, which wins over any allowance). Reads: `blockReadsOutsideWorkingDirectories`
  hides the home folder and other users' folders except the working folders Claude Code opens
  (the clone, the outbox, its session temp, parts of `~/.claude`). `denyRead` and `denyWrite` also
  name the engine's mirrors, ticket store (with its `-wal` and `-shm`), ledger and settings, the folders
  other repos' work is in ("More than one repo"), and
  Claude Code's shared temp folder (`/tmp/claude-<uid>`, `/private/tmp/claude-<uid>`:
  `SHARED_TEMP`, the user's own sessions' files), and `denyRead` the usual credential files
  (`~/.gitconfig`, `~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.config/gh`, `~/.git-credentials`,
  keychains, shell history and more: `HOME_SECRETS`). Network only to `registry.npmjs.org`. No unsandboxed retry
  (`allowUnsandboxedCommands: false`), and a run that can't get the sandbox is refused
  (`failIfUnavailable`). Proof: `docs/proof/conductor-dispatch/sandbox/` (probes 9 and 10 for
  these rules).
- The PR: the worker commits on its branch and writes the PR's title and body to its outbox
  (`pr-title.txt`, `pr-body.md`). When the run ends the engine first kills what it left: the
  recorded process tree, then any process with a file open under the clone or temp folders
  (`holders.ts`; best effort), each passed only if it is still a real folder at its path (not a
  link, which could name `/`); if one stops being real during the look, the answer is dropped. On Linux it reads the
  links and maps in `/proc` itself and never starts lsof: lsof reads `/proc/<pid>/fdinfo` of every
  process of the user, which can abort any running Node program (libuv 1.52, in Node 26; the head of
  `holders.ts` says how), as it did test workers in CI. On macOS it asks lsof (`+D`), and acts only on its own answer (exit 0
  or 1, never a timeout's partial output). `+D` matches by device and inode, so it can list a
  process with nothing there: only one that lsof, asked again by pid, names a path under a folder
  for is killed. After a clean exit (code 0, no error result, not stopped), in this
  order, one run per mirror at a time:
  1. Snapshot (`harvest`): the clone's `.git` must still be the folder the engine made (same
     device and inode; a gitfile or another folder fails), its config byte-identical, none
     of `commondir`, `config.worktree`, `objects/info/{,http-}alternates`, `info/grafts` or
     `shallow` there, and nothing in it but folders and regular files (no link, FIFO or device). Then one fetch into the mirror, run from the mirror with no global or
     system config, `transfer.fsckObjects`, no tags, submodules, FETCH_HEAD or maintenance, git's
     own `git-upload-pack --strict --timeout=60` by full path, and a process timeout (2 min):
     only `refs/heads/<branch>` crosses, to `refs/istack/incoming/<n>-<attempt>`. Everything
     after reads the mirror, so nothing the worker changes later counts; the log records the
     snapshot's commit.
  2. The outbox, read as untrusted (`readOutboxFile`: `O_NOFOLLOW`, regular files with one
     link only, the title at most 1 KB and the body 64 KB, else the run fails with the reason).
  3. Checks: the title and body hold no secret (`findSecret`), and are made public (`publicText`: files
     of the clone as in the repo and `~` for the home folder, also percent-encoded or escaped for a
     shell; the words alone of an inline markdown link to a file on this machine or a local server,
     outside code, which is quoted as it is: fences, code spans, and lines set off by a blank line and
     indentation, but not those in a list). It leaves other paths, like `/private/tmp`, a bare local
     address, reference links and HTML; then `checkIncoming`: at least
     one commit past the base, the tip descending from it, no merge (a second parent could bring
     a whole other history), at most 100 commits and 20 MB of new objects (`rev-list
     --disk-usage`), and no secret in anything pushed: every object the range adds, read whole
     through `cat-file --batch` (so a token added and removed again, in a binary, or in a commit
     message counts), and every path its commits touch (`log -z --name-only`) checked for a
     token and against credential file names (`secrets.ts`: GitHub, GitLab, npm, AWS, Slack, Stripe, Hugging
     Face, Anthropic, OpenAI and Google key shapes, private-key headers, `_authToken=`,
     passwords in URLs; `.env*` but examples, SSH keys, `*.pem`/`*.p12`/`*.key`, `.npmrc`,
     `credentials.json`; every pattern is bounded, so the scan stays linear on hostile input).
     A match fails the run before anything leaves, but for what the same file (or its old name, if it moved)
     held word for word at the commit the run started from, or in the newest base that it merges in: both are
     GitHub's, never saved work, whose commits are the run's and read whole again. So a run may add a line to a
     file that already holds such text, but not a second one, nor copy it to another file (a whole file copied as it
     is adds no object, so nothing of it is read). An npm auth token's value is compared to the end of its line, and of
     those its code goes on in, as the pattern sees only its first character. A secret with no known shape isn't found in
     such a file, as in any other. Names and messages are compared with nothing. A save (`left-out.ts`), an undo (with the default branch's newest commit) and
     the check for other repos' names go by the same rule.
  4. Push from the mirror: the checked commit by its id, to `refs/heads/<branch>`, never
     forced (a branch that moved on GitHub is refused), `--no-verify`.
  5. The body, with closing keywords for any other issue dropped (the reference stays) and
     "Closes #N" added if it lacks it, is written beside the log (`.pr-body.md`, 0600), then
     `gh pr create -R <repo> --head <branch> --title … --body-file …`. No labels.
- The skill that proves a change (`skill-edit.ts`; build plan 6.7): `.claude/skills/verify-istack` names buttons and
  words, so a change to a screen can break a step, and a worker can't edit `.claude/`. In a repo that has
  it, the brief says to leave the edit in the outbox as `skill-edit.json`, a list of `{file, old, new}`.
  - `withSkillEdit` runs after step 3 and puts it in the same pull request, as a commit of its own made in the
    mirror. A commit of a worker's is never changed for it. A fix run may hand in nothing but the edit;
    that commit is by iStack.
  - Untrusted: it changes only words of `.md` pages the skill has in that commit, as plain files, each `old`
    found exactly once; all of it goes in or none. No new page, script or other path, and no secret in the
    draft or in a page it changes. One that can't be put in doesn't cost the run its pull request, whose description
    then says why.
  - Nothing that does something by itself (`noOrders`, on the whole page before and after): a draft is refused
    when a page's header (frontmatter, which can allow tools and hook commands to them) isn't byte for byte
    what it was, when the page has a !`command` or a ```! block it didn't have, and when it has characters
    nobody can see. The pull request shows the change itself, in a code block, so the user reads it before the
    label; one GitHub would find too long is left to the commit, and the text says so.
  - The guard holds any change under `.claude/`, so the pull request waits for the user's `tests-approved` label
    with the change in it. The fresh agent is given both versions with their pages, and told that a step the
    change breaks, edited or not, is part of what it checks (`check-words.ts`).
  - Known gaps: whether an agent notices that it broke a step is up to it and to the fresh agent, as nothing
    runs the steps by itself. A new page for a new feature still goes in `drafts.md`.
- What else a run may hand in there, as files the brief names (`saidFiles`), read like the PR's when it
  ends, however it ended: `plan.md` and `taste.json` ("High risk: a plan first", "Questions of taste"), `ticket-problem.md`, why the ticket is wrong, unclear or impossible, `disputed.md` ("The group"), `trivial.md` ("A trivial change"), and
  `drafts.md`, other problems it spotted, one per `## ` heading (at most 50 are kept). Both are untrusted text:
  made plain, with no path of this Mac, and left out whole if they hold what looks like a secret
  (`handedText`). A run with a ticket problem opens no PR, even if it asked for one; its work is saved.
  A done criterion it couldn't prove needs no file: it marks the row inconclusive in the PR body, with
  the reason, which the window shows ("Not proven. Its agent says: …"), and the run ends as any with a PR.
- Supervision (`run.ts`, with the adapter reporting dollars): every second the Runner looks at each run on this
  Mac (`#look`): what it and its helpers have spent, whether the daily limit is reached, and how long nothing has been
  heard of it. It stops a run to go on later (above and next), never for its own time or dollars. A stop finds
  claude's whole process tree by parent pid first (Claude Code starts each Bash command in a
  process group of its own, so the group alone misses them), sends each process and group
  SIGTERM, then SIGKILL after 10 s.
- A quiet run: a word is a line of what claude prints, or any line in the transcripts of the run or a helper; the board
  gives the last one's time (`last_word`, the log's own). After 20 minutes without one the window says so in place of the
  latest line ("No word from it for 22 minutes"). After 40 (`QUIET_STOP`) its work is saved, it is stopped, ends as
  `quiet`, and goes on from there by itself, which is no failed try. Quiet twice in a row is one, unless a commit
  or a saved file came between, or the second handed in a part. The brief tells the agent so. A single question to claude
  (a check, Alfred) is stopped after 20 minutes without a word (`runGroup`). The time this Mac slept counts for neither
  (`Hearing`, `engine/src/hearing.ts`). One helper that hangs beside others that work
  isn't noticed by itself.
- The user's Stop (`POST /conductor/stop`, `RunConductor.stopRun`) ends a run the same way, and
  answers once its end is recorded: outcome `stopped`, which isn't a failure, with what it cost.
  Nothing is pushed and the ticket waits for a yes again, or goes to `needs_user` when no agent can
  take it. A run already handing in its PR is let
  finish, and a second Stop waits for the same end. Its yes is gone, so nothing checks or merges that PR
  (`stoppedLate`, `run.ts`): it stays open and its ticket goes to `needs_user`, where Review again is the way on. 409 when nothing runs, or another engine's does.
- End: the engine works out what the run cost (`#cost`), claims the attempt's end in the store with
  it (so only one engine writes its ledger row), then the ledger row, then moves the ticket only if it is still `running` (the
  user may have moved it). It asks `gh pr list --head <branch> --state all` and takes only a PR
  from this repo (not a fork's) opened by gh's own login, then opens the PR the run asked for,
  as above. Any run with a PR (even a killed one) moves to `in_review`;
  `pr` is its outcome after a clean exit. Otherwise the outcome is, the first that fits: `stopped` by
  the user; `unstarted` (it couldn't start: GitHub unreachable, no `claude`); `ticket_problem` (its
  agent says the ticket can't be done, its reason the agent's words), which sends the ticket
  straight to `needs_user` with the label below; `killed` (a cloud run past its limit, or its `claude` died of a signal the engine didn't send, with no result) or `orphaned`; `outside` (Claude's API cut it short, by its result event; or the network or
  GitHub failed a call of the engine's own, `isOutside`, never by what a worker wrote); `failed` (non-zero exit,
  an error result, no PR asked for, or GitHub refused the PR), its reason naming any denied action.
  A failed run is a `failed` one, or a `killed` one with no new work saved, unless Claude Code crashed
  (`CRASHED`), which never counts (`FAILED` in `store.ts`).
  The ticket then goes on ("One agent per ticket"), at the same effort. When it
  ends with the user, it has no agent and the engine labels the issue `status:needs-user` (`gh issue
  edit --add-label`; a failure there is logged, not fatal). The ledger row comes from the session's transcript
  (`findTranscript` under `CLAUDE_CONFIG_DIR`/`~/.claude` `projects/`), through the same reader
  as `pnpm ledger record`; no transcript, no usage or a model with no price, no row.
- Engine stop and restart: on SIGINT or SIGTERM the engine stops its runs and waits (up to
  20 s, past the 10 s SIGKILL) until each is recorded `orphaned` ("the engine stopped") and its
  ticket moved on, SIGKILLs every tree it stopped (a worker that ignores SIGTERM never ends on
  its own), then exits; so an engine that replaces it finds nothing `running`. At start, after it
  listens (so an engine that loses the port touches nothing), it looks at the attempts still
  open: one whose owner engine still runs (same pid and start time; any start time if it was
  never known) is left alone, so a second
  engine on the same store (another port, a test) never touches a live engine's runs. Each of
  the rest is taken over: its worker, if its command line still carries the attempt's session
  id (so a reused pid is never killed), is stopped with its tree, and the attempt is settled as
  `orphaned`, which doesn't count as a failure. So no worker outlives its engine for long and no
  ticket stays `running`. `pnpm start` or a rebuild that replaces the engine mid-run stops
  every run.
- Gotchas from the real runs (`docs/proof/conductor-dispatch/`): Bash rules treat newlines and
  `&&`, `;`, pipes as command separators, and `cd`, `ls`, `cat` aren't allowed, so the brief asks
  for one command per call and the PR body goes in a file. In `dontAsk` mode a denial's message
  doesn't name the command, so the attempt's reason takes it from the result's
  `permission_denials`. `--restricted` ignores the user's settings, so Claude Code's default
  Co-Authored-By trailer comes back unless `--settings` sets `attribution` to empty strings. In
  Claude Code 2.1.347, `Edit` rules alone left Write denied, so both are allowed. gh fails TLS
  inside the sandbox on macOS, one more reason the worker has no gh.
- What is protected: the user's checkout is never read or written by a run, and nothing a run
  does reaches it or `main` on GitHub except one branch, pushed by the engine. The clone shares
  no file with the mirror, so forging or unpacking objects there changes only the clone; only the
  run's branch crosses, as objects git checks; nothing in the clone's config, hooks or git folder
  runs in the engine or points its git elsewhere. The engine reads the outbox without following
  links, reading devices or FIFOs, or reading hardlinked files, and writes nothing there.
  Sandboxed commands can't write the clone's git config, hooks or pointers, or anything outside
  the clone, outbox and temp; can't read the mirrors, the engine's state or the usual credential
  files; and reach only npm. Proof: `engine/test/conductor-dispatch.test.ts` ("what the engine
  trusts") and `conductor-isolation.test.ts`, with a hostile fake worker and real git.
- Known gap: Bash rules match command text, not what a script does; the sandbox is what limits
  `pnpm` scripts and `node`. What remains: WebFetch and WebSearch run outside the sandbox and can
  put data in a URL (and the brief's issue text could ask for that), or have a site act by reading an
  address of it: only the known ones that deploy or message are denied (`GET_HOOKS`); a sandboxed command can
  publish through the npm registry if it finds a token; a process that detaches, holds no file in the clone or temp
  folder and drops its environment outlives the run (probe 9: a detached `sleep` did; `sweep` now finds one
  by the `CLAUDE_CODE_TMPDIR` it inherits, though macOS doesn't show that of Apple's own programs); and `pnpm install` fails inside the
  sandbox (pnpm can't take its file locks there), so the engine installs the packages before the
  worker starts (Start, the pre-install) and a worker asks it for more ("New packages") (in the real run on #59,
  before the pre-install, `pnpm lint` found no `biome`). The secret scan catches mistakes and the obvious, not a determined worker.
  The sandbox limits a hostile worker but isn't a boundary (Claude Code's docs say so). A
  container would be.

## Runs in the cloud
Off unless the settings say `cloud=on`. The engine asks for no run until the rest is there too, and says
once on the ticket why it runs on the Mac: the job's key in the settings (below), and the job
`agent-on-main` in `.github/workflows/cloud-run.yml` on the default branch, which `hasRealJob` reads there. It is
still commented out. No other job in that file takes a dispatch, so none hands a pretend agent's work back.
- Which runs (`inCloud`, `dispatch.ts`): with it on, every run whose agent's adapter has a `cloud` side, but
  those whose ticket needs the Mac (`macNeed`) and those GitHub refused before. iStack sets no
  number for how many go at once, as GitHub has those over its own wait for a machine; they take none of the Mac's slots.
  The switch's own words say, on or off, where such a run ends and that it works by the pstack iStack ships.
- The same path (`CloudRun` extends the Mac's `ClaudeRun`): the same brief, playbooks, scripts, limits, saved
  work and conversation go out, and what comes back is put where a run on the Mac leaves it. So the outbox, `checkIncoming`, the
  secret scan, the push and the PR with the engine's own login are the Mac's own code. A run that only plans
  goes there as a last look does (`look`, nothing may be changed), and its plan comes back in the outbox, as questions of taste do. Work the agent didn't
  commit comes back as a commit too (`rest`): the engine never checks out a tree from the cloud.
- What GitHub gets: a dispatch with four inputs, which are ids and keys (`CloudInputs`), and one git blob,
  the parcel, encrypted, with all there is to read: the brief, model, limits, conversation and saved work.
  Inputs are taken to be public: with debug logging on, GitHub's runner writes them whole into a log that
  anyone signed in can download. So the parcel's key is among them only sealed to the job's own public key. The run's
  log and title say nothing of the ticket, and its result is sealed to a key pair made for that run.
- The job's key: `pnpm cloud-key`, which the user runs once, makes the pair. The private half goes on gh's
  input to the secret `CLOUD_JOB_KEY` of the environment `istack-agents`, and is never printed or kept; the
  public half is `cloud_key` in the settings. It changes nothing unless only `main` may use that environment.
- The job gives the agent its own user, no login to GitHub, and Claude through a proxy that holds the login.
  The job itself ends the agent at its time limit, so a Mac asleep changes nothing.
- Sent on the way (`cloud-send.ts`, `.github/actions/send-saves`): the job seals its file again every few seconds, and a
  step that runs beside the agent's uploads it, every 4 minutes when anything is new and 30 s after a small pull request
  is in it. It has two names in turn (`savedName`), since an upload takes the old file of its name away first: one is
  always whole. An upload may take 45 s. One that failed is made again 15 s later, or a minute after another that failed, as
  a job may make 500 at most, and by a name never used before: GitHub can keep the old one for a half-made file it doesn't list,
  and refuse every later one of it (409; actions/upload-artifact, issue 839). With one failure 6 minutes at most are lost, with two in a row 8.
  Those numbers are `SEND_SECONDS`, and a test holds them to this. A `cancel` step ends it, which GitHub runs however the agent's step ended but for a cancel
  by force; the job's last upload follows, within a minute of the agent. Nothing but an `uses:` step gets the token to
  upload with, so it is an action, in a process the agent's user can't read or signal, and what it sends is in the
  folder that user can't open. The `sends-saves` job proves both on GitHub's machine for a pull request that changes any of it.
- Taken on the way (`cloud-saves.ts`): the engine looks every 45 s while the run works. Each upload is read once, by the
  checks of a finished run's file (its size, the seal with run, attempt and request, `readResult`), and the newest is
  told by the job's own number inside the seal, never by name or time. One that is half there, old, another's or without a
  number is passed over, with a line in the run's log; when a newer one replaces it as it is read, the list is read again.
  One that GitHub can't hand over hides none of the others. Which was made last goes by its time there, as a later one may have a lower id.
  Its small pull requests land as on the Mac ("While the run works"), and its work, with what wasn't committed, is saved every
  5 minutes. Its commits go into the quarantine alone, never into the run's clone, so an engine that takes over
  finds nothing half done there; `sent` in the run's file on disk says which was saved last.
- At its end the last file counts. When there is none, or it is older than what was taken in (`fetchResult`), the
  newest one sent stands in for it, as an unfinished run's. A file GitHub has but can't hand over is asked
  for four times first, so a short trouble of GitHub's costs no work. One that is there but can't be used is refused, as ever. Of a run
  whose end never comes, what was saved on the way stands. A job from before this sends nothing, and ends as it did.
- What it can't do: say anything to a job that works. A no, an answer to a question and a pause at the daily
  limit reach its next run. GitHub may take long to say that a machine is lost (one it had lost was `in_progress` for 24 more
  minutes, past its job's own limit), and the next run starts only then; small pull requests land meanwhile.
- On disk (`cloud-kept.ts`): `cloud/<owner>/<name>/<ticket>-<attempt>.json` beside the store holds the request
  and its private key, 0600 in folders of 0700. It is written before GitHub is asked, and deleted once the run's end
  is recorded. It is in `engineFiles`, so no worker reads it.
- One agent per request: the request's random id is the run's title. Before each dispatch, GitHub is asked for
  a run of that title, and `asked` (when, how often) is saved just before it. GitHub can take an ask and lose
  the answer, or list the run late, so an empty list proves nothing then: the same request is asked for again
  only once GitHub has listed none for `AGAIN_MS` (10 minutes) since. Its no to that later ask isn't one to
  the first, so the ticket goes to the Mac only a day later (`LATE_MS`), when GitHub starts none any more. A twin does
  no harm: the workflow's concurrency group is the request's id, and a job ends at once when an older run has
  its title. The engine follows the oldest, and stops and counts each other (`#onlyOldest`).
- An engine that shuts down leaves its cloud runs going (`leave`). The next one takes each over in one
  compare-and-set (`takeOver`) and goes on from the file (`pickUp`).
- Stop: `stopping` is kept in the store at the press, which is then answered, and in the run's file; then the run
  is cancelled. The window says that it is asked for until GitHub has ended the run. An engine killed
  meanwhile leaves a stop the next one carries out.
- A run GitHub named and then doesn't show (a 404, an answer that can't be read) isn't taken to be over: it is
  looked for until it would have ended by itself (`GONE_MS`, 4 hours; the job may take 3.5), and a stop is sent
  whatever the look says. Given up on, or once stopped for as long as an unlisted one, it is left as a stray.
- A stray (`cloud-strays.ts`): a run that ends while GitHub was asked for more runs than it had listed, or while
  one it named may still work (`loose`), leaves
  its file, without the key. Every tidying (`recover`) looks for those runs, and stops and counts what turns up,
  until as many are found as were asked for, or a day has passed. When the user stopped the ticket's own run so, or the run was given up on, its state is `unlisted`, and the
  ticket says that GitHub may still be running it, with a button to the repo's Actions page.
- Work the engine refuses (`WorkRefused`, `takeIn`): a pack that isn't one, commits that fail the checks, or a
  result that can't be opened is the run's own failure, so it uses up a try as on the Mac; what the
  agent said is kept, its commits aren't. So is anything that goes wrong once the result is here: it is never
  fetched, or done, again. A line of its output that isn't as Claude Code writes them is passed over. GitHub not handing the result over is `outside`, no failed try.
  A login refused on GitHub's machine stops the ticket at once: the user renews it there.
- What it says it used is untrusted: tokens count only as whole numbers from 0, for 20 models at most, are
  priced once, and a ledger row is checked before it is appended (`appendRow`).
- Money: a cloud run counts at the most it may cost (`cloud-limits.ts`) from its claim on, ended or not, once
  for each run GitHub started for it: none comes back as the run ends. Only
  one GitHub was never asked for, or whose job couldn't open what it was sent, counts nothing. A stray found after its ticket's run ended is added to that run in the
  store, so to the day's money, but not to its ledger row. What its transcript comes to is an estimate, shown as one
  (`about_usd`): the agent could have written that file.
- Falling back: what isn't ready (above), a parcel too big, or a clear refusal of the parcel or the first ask (no
  such workflow, no login, inputs it won't take) undoes the claim, so no
  try is used up, and the ticket starts on the Mac. What the claim was for goes with it (`dropRun`: its rows in
  `plans` and `taste_runs`), as the next claim has its number. `cloud_refusals` keeps it there, and says why on the
  ticket (`not_cloud`), until the user's next yes, a pick of another answer included. So does a job that can't open its parcel, since `CLOUD_JOB_KEY`
  isn't the other half of `cloud_key` or the two are of different versions, and one whose Claude login
  (`CLAUDE_CODE_OAUTH_TOKEN` in `istack-agents`) is missing or isn't one line: it starts no agent, and hands back which
  of the three it was (`unopened`), sealed as a result is.
- Trust: a conversation that comes back is the agent's to write, and a later run on the Mac may go on with it.
  Only what was said comes back (`onlyWords`): `user`, `assistant` and `system` entries, linked past the ones left
  out and without a permission mode; one with a line that isn't JSON, but for a last one cut off, isn't kept. That run has the Mac's own sandbox and allowed list, as any run has with text it reads.

## One agent per ticket
- The user's one yes covers a ticket until it merges or comes back to them: after a try that came to
  nothing, the same agent goes on by itself with its memory. `nextTry` (`again.ts`) decides, inside the
  transaction that moves the ticket: it keeps the last run's agent and model, moves the ticket to
  `approved` and queues a row in `starts`. So a next try is an ordinary start: every limit, slot, wait for
  another ticket and restart rule holds for it, and a claim happens once.
- The yes (`yeses`): kept as the user approves, with the ticket's title and labels then and its last run.
  Gone once they undo it or press Stop (at the press), and whenever the ticket goes to `needs_user`, `new`
  or `merged`; after a merge the engine made it stays until the default branch's checks passed on that
  merge, since it may come back ("When main breaks"). A pick of another answer is a yes to that alone.
- The words the user agreed to, the ticket's title and text together, outlive the yes. An approval sets them (`keepYes`: `agreed`, and
  the approved text in `bodies`); a pick doesn't. Their word that sends a ticket of theirs back to review sets what it goes on by
  (`agreed`) and leaves what they approved. A check is paid for by either title and either text (`checkWaits`). A merge goes by either title,
  but by the approved text alone (`wordsChanged`). So its approved words put back always count.
- Taking a yes back takes its words back too (`undoYes`): before an approval or a pick, the yes and the words there were are kept aside
  (`yeses_before_picks`, `agreed_before`), and stand again once it is undone before its run, or the pick is undone or let go; so does what
  `yes_again` said. An approval that a waiting pick needed goes with that pick for as long as the pick waits. Once its run has begun the
  words approved stay, whether that run makes the pick, can't, or is stopped.
- A next try needs a new yes, which `yes_again` explains, when:
  - the ticket's title, text or labels changed since, its issue isn't open for work, or its agent or
    model is no longer there. Looked at as it is queued and again, on GitHub's newest facts, at the claim;
  - its PR waits for the user (`prWaits`, by merging by itself's own rules: their label, high or unknown
    risk, or what can't be undone). Looked at with the verdict, so the window says it at once, and again
    by `launch` before the claim, which never goes on without GitHub's answer. A PR that changes only
    existing tests its ticket names, and adds nothing that can silence a check, doesn't wait for the label
    here: that yes was given, and only the merge needs it;
  - the fix would go on top of commits iStack didn't put on the PR (`onOthers`, below);
  - the PR holds what looks like a secret: at once, and with no last look, for someone must replace it.
    However the run ended: the finding comes first in the reason its end is kept with (`withSecret`), so a
    quit in the middle of the scan, or an engine that takes the run over, doesn't lose it;
  - it was cut short more than `MOST_CUT_SHORT` (3) times since that yes.
- High risk and what can't be undone, with no PR yet: the one yes covers the next try too. It was given
  knowing the risk, and nothing leaves the clone without a PR. Once there is one, they wait as above.
- Whose commits (`own_commits`): the adapter says a commit is the run's as it pushes it (`pushing`), or the
  Runner reads the PR's head for an adapter that doesn't. When iStack has GitHub bring the branch up to
  date, the head it was asked at is noted, and the merge of two parents made on top of it is the run's too
  (`noteUpdate`). Any other head is someone else's: a `fix` there is no failed try and no clash, and waits.
- Stop (`stopTicket`) looks at the ticket and takes back its yes in one transaction, queued next try
  included, so another engine that ends the run in between leaves nothing queued.
- Tries: a failed try is a failed run, or a run whose own commits CI or its review sent back, once a run
  at most, or whose merge broke the default branch (`failedTries`). They and the rounds of fixes count from the
  newest run that changed the PR to an answer the user picked, if any (`SINCE_PICK`), as the work had passed
  before it. What is no failed try goes on too, up to that cap: `orphaned`, `unstarted`, `outside`,
  `superseded`, `quiet` (but twice in a row with nothing new), a crash, `killed` with new work saved, and a clash (`clashes`: a `fix` because the PR clashes
  with what merged since, or on a PR whose same run had a
  `ship` before, so what came into its branch since broke it). After `unstarted` or `outside` the next
  start waits 10 minutes, then 1 hour, then 5. `paused` counts for nothing, not for that cap either.
- Last look: at `max_failed_attempts` one more run (`last_looks`) is asked
  what the tries took for granted and to test it once. It has no `Edit`, no writing git, a `Write` only for
  its outbox and a clone its shell can't write to; neither its adapter nor the Runner takes a PR from it.
  Its outcome is `looked`, its answer (`last-look.md`) the attempt's `reason`, and the ticket goes to the
  user whatever it says. One that was cut short is done again, within the cap. There is none without a
  standing yes.
- The conversation (`conversations.ts`): as a run ends, however it ends, a copy of its transcript goes to
  `conversations/<owner>/<name>/<ticket>/<attempt>.jsonl` beside the store (folders 0700, files 0600, over
  32 MB not kept), in place of the one before. It holds the account's email and this Mac's paths: the
  folder is in `engineFiles`, so no worker's tool or shell reads or writes it, and nothing thrown or logged
  about it quotes it. `Starts` deletes it within 30 s once the ticket merged for good, or was closed, unlabelled or
  deleted with nothing going on. One it can't delete doesn't keep the others: it is noted
  (`left_conversations`), never gone on with, tried again each time, and the board names its ticket
  (`Board.left_conversations`), which every look shows until it is gone. A last look's is never kept, for it
  was told to change nothing: the next run goes on with the one before it, and is told what it found. The
  benchmark's attempts are denied the folder too (`liveFiles`). A runner elsewhere implements the same `Conversations` interface
  (`RunnerDeps.conversations`). Claude Code's own copy under `~/.claude/projects` stays, as for any session.
- Going on with it: `claude --resume <file> --fork-session --session-id <the attempt's>`, so the kept copy
  isn't changed and the run's transcript is its own. All other flags are given again: Claude Code keeps
  only the system prompt, so the resumed brief says that the clone and paths have changed. It tells what is
  new: where its new decision log is, how the runs since ended, the review or CI's error, what came into the default branch since that run
  started, and what others put on the PR's branch since it pushed (`<log>.start.json` beside each log keeps
  the commits, a hash of the ticket and the ids of the messages it went on from).
- The window is told whether a run remembers (`AgainView.same`) only once that is known: null in set-up.
- Starting over, with the whole brief and a log line that says why: no kept conversation, another agent's,
  one too long or that can't be read, or one Claude Code refused. A refusal is an error before any message
  of the run's own that isn't the API's doing (`apiFailure`); then claude starts again in the same attempt.
  What claude printed up to its first own message stays out of the log until then, for a refusal may quote.
- What it costs: a resumed session's transcript and its `total_cost_usd` hold the whole conversation, so
  the reader leaves out the messages the kept copy has (`Totals`, `messageIds`): in the live figure, the
  ledger row and so the day's total, also when another engine ends the run after a crash (the ids in
  `<log>.start.json`). With no transcript, its cost is what it was seen to spend itself, $0 when it said
  nothing, never `total_cost_usd`.
- Engines: any engine still running takes over what one that is gone left (`Runner.recover`, every 30 s from
  `Starts`): an open run, and a run whose end was recorded but whose ticket hadn't moved.

## Small pull requests
A ticket's work may reach GitHub in parts: a run hands in small pull requests, the engine lands each in the
ticket's own branch once CI and a fresh agent passed it, and then opens the one big pull request they add up to.
Design: `docs/plans/istack-plus-pstack-big-pr.md`; this is its steps 3 and 4: they land while the run works on, on the
Mac and in the cloud.
- **Handed in.** For each part the worker writes `<outbox>/pieces/<n>.json` (`commit`, `title`, `body`, 1 to 20
  `checks`), and never pushes, opens, stacks or lands anything itself (`piece-brief.ts`). A run may hand in 20. In the
  cloud they come in the sealed file (`pieces`), also while it works: one is taken once the job read it the same at two
  saves running (`steady`), and none after a no, which that run can't be told of. A trivial change, or one part, hands in none, and
  then all is as in "Runs".
- **Taken** (`piece-take.ts`), as the run ends or while it works: each commit is on the run's branch and after the one below it, all it brings
  is checked as every push is (`checkIncoming`: secrets, `.github/`), and so are its words, which can open no HTML comment (`noComment`), as that would hide the ticket from who checks the piece. Mentions
  come out of the commit messages from where the run began, so each piece still descends from the one that landed. The first
  that fails is a no, and those above it aren't looked at. What passed stands on
  `refs/istack/pieces/<n>-<attempt>` in the mirror until the ticket is over ("Cleaning up"). When only the whole on top of them is refused,
  they go in all the same, and the user and the next run are told why (`problem`), also when they went in earlier, while the run worked. The whole must
  hold the newest taken part as well (`holdsTaken`). Only what is `Refused` is a no: when the
  look itself fails, as on a full disk, the run ends `outside`, no failed try, and the ticket goes on from what is saved of it.
- **While the run works** (`piece-going.ts`; `#goingParts` in `run.ts`), the engine looks at that folder every 5 seconds. A file counts
  once two looks read it the same. The run's commits go into a quarantine first, as a save's do ("Runs"), are checked there as
  above, and only the newest part's, with what is below it, go on into the mirror: the engine never runs git in the clone. What can't be taken (half
  written, on another line, a secret, or `.github/`) isn't a no yet: the run is told, and may write the file again. A taken file stands
  whatever becomes of it (`piece_files` has its hash, and the commit as the agent made it, which the next must come after). Nothing is taken while the run says that its change
  is trivial or its ticket has a problem, once it is being stopped, or while it hands in. What is left is taken as it ends.
- **The run hears of it in `news.md`** (`piece-news.ts`), beside `answers.md` in its playbooks folder, which it can only read: what became
  of each part, with a no's reason as a quote until what puts it right is in, and what to do about a file that wasn't taken. It reads
  that before each part, and again right before it writes a part's file, the big pull request's text, or ends, and never waits for it.
- **A no while it works** is put right in the same run, by what says so: a part names the noes it puts right (`"rights": [1]` in its
  file), the big pull request in `pr-rights.json`. That is only the sign that the agent had heard of it before it handed in (`piece_files.named_by`,
  `isOpenNo`): until then a part that doesn't name it is `stopped`, which is no failed try, and a whole that doesn't isn't taken. When the part that named it
  gets a no too, both have to be named again; when nobody could answer that part, the whole needn't. A number that names no such part of this run is passed over. Each no is a failed try, as if it had ended the run, so
  at the most of them (`max_failed_attempts`, read only once there is a no) nothing more of the run counts (`shutFor`); one that then fails another way too is one more. Someone else's hand, or a secret on GitHub, does the same,
  and gives the user the ticket once the run has ended.
- **Whoever checks what comes next is asked about every no still open** on the ticket's own branch, from any run (`openNoes`), a part's check
  and the big pull request's: each gets the reason as a quote, and a done criterion of iStack's own to answer (`Criterion.own`), that it is put
  right or isn't in this work. One left unanswered never ships. What a part's check is told is noted once it says yes (`piece_told`), and its landing puts
  those right for the parts and runs after it: nothing goes by the clock, or by what the agent says. The big pull request's check is asked about every no
  there was on the branch all the same: such a yes may only have said that the work isn't in that part, and a later one can bring it back. Until then the reason stays, in the brief of each next run too, which
  puts it right first and names nothing, as its numbers start again at 1. A no to a file that couldn't be taken is only told: no check found that.
- **The big pull request's check is told what its last failed check found**, too, in the same way (`foundLast`, `piece-check.ts`), with
  one line to answer for all of it, until one passes. Not what the builder disputes, or what the one that looks again after a
  small fix hears already: the group gets those with both sides ("A dispute").
- **Kept** in four tables (`piece-rows.ts`, made when missing): `piece_files` and `piece_told` (above); `pieces`, one per piece, with its state, its PR, why it got a no,
  its check's owner, and that check's cost, which counts on the days it was spent ("The daily money limit"; `earlier_piece_checks` keeps those of the checks before it); and `ticket_branches`: the ticket's branch, its
  `landed` commit, whether it is `on_github`, and the title, text and commit of the whole once a run asked for the big PR. `attempts.pr` holds only that one,
  so nothing else in iStack sees a small one.
- **The outcome of a run that ends before they are all answered is `waiting`.** Its ticket is `approved` with the next start held as `piece`: nothing runs, and the ticket
  says which part it waits for. An undone yes, a Stop, or a ticket that changed since its yes lands nothing: that is asked
  again right before each push and each pull request (`GithubDeps.still`), as a check is claimed, and right before its agent starts; only one GitHub has been sent already goes through.
  A new yes goes on where it was. One that is held takes none of the two places in CI.
- **A run stopped to go on later** (`paused` at the daily limit, or `quiet`; `pause.ts`) keeps that outcome, and the parts it had handed in are
  seen to like any other's (`handedParts`): its next run waits for them, then goes on in the same conversation from what
  landed, before all that hasn't begun if it was paused. It never asks for the big PR, so that is its next run's to do.
- **Sent back and on again, or its issue closed**, it waits for nothing more (`dropWaiting`): what wasn't answered is closed.
  Its next run takes the ticket's branch as GitHub has it then (`retake`), so also with what the user merged into it, squashed or
  not, or took out (`has_work`, for the brief), and a big pull request that is no longer open isn't the ticket's any more (`closed`).
  A part that got a no stays one, though its commit may be in that branch below later work, unless the user merged its pull request themselves (`merged`).
  One that was opened but the ticket never went on with (`opened`) is closed with its issue.
- **`Pieces`** (`pieces.ts`), the watch, takes one step of a ticket at each look, in the order below. It
  notes each step before it asks GitHub, and looks for what is there first (`piece-github.ts`), so an engine that goes on
  after a dead one opens nothing twice.
  1. Open the lowest piece, from `istack/<ticket>/piece/<run>-<n>` into the ticket's branch: one a ticket, two in all. Its text says
     "Part of #n", and closing words are taken out of its title, text and checks, so it closes nothing. While reviews are off or paused none is opened: all goes into the big one.
  2. Once CI is green, one fresh agent checks it (`piece-check.ts`), in the reviews' own slot, once
     the day has room ("The daily money limit"), told of the mistakes found before as any check is, by the piece's checks and two of the engine's: it does what its title says, and nothing that worked stopped. It has the whole
     ticket beside it, and isn't given the worker's transcript.
  3. A yes moves the ticket's branch to that very commit, with a lease on where iStack left it, if the PR still has that head and base
     and the ticket still waits. GitHub then shows it as merged; one it doesn't is closed after 2 minutes.
- **A no** (the agent's `fix`, or red CI) stops it and those above it, whose PRs are closed. The same agent goes on from
  what landed, with the reason quoted in its brief (`piecesNews`), as is any other still open from its earlier runs. It counts as a failed try, but the count starts again
  once something landed. After 10 runs of one yes that handed in parts, however they ended but for a pause, the user is asked again; one that only asked them something isn't counted.
- **No answer** (no CI after 20 minutes, CI cancelled or without an end after 90, the agent couldn't tell twice, with a check whose engine died as one such time, or a step failed twice for a reason other than GitHub or the network being away) is no no:
  that piece and those above go into the big one, whose checks are harder. So it is when GitHub didn't start its CI ("When checks never come"); where no big one
  is to come, also at the end of a run that was still at work then, the ticket is the user's (`unstartedWords`), to try
  again: its small pull request is closed, so there is nothing to review again.
- **Someone else's hand in it** (a push to a small PR, closing it, another base, or a push to the ticket's branch) gives the ticket to the user,
  and nothing of theirs is overwritten. What they pushed to a small one isn't in the big one unless they merge it into the ticket's branch:
  the ticket says so, and so does the next run's brief (`added`). That one stays open until the ticket is over. A run doesn't start on a ticket's branch someone moved; sent back
  and on again, it goes on from there. A cloud run that ended while no engine ran is taken in from where it began, wherever that branch is by now.
- **The big one** opens once every piece is answered with no no, and its run asked for it: the
  ticket's branch moves on to the whole, and the ticket goes to review as any other. No commit heads both it and a small one, as CI's
  results and `main`'s required checks go by commit: without more work after the last piece, the engine adds an empty commit. With no whole
  asked for, the same agent goes on with the rest. One that can't be opened, twice, makes that run a failed try, whose reason
  the next one is told; its branch, and its pull request while that is open, are gone on with. One someone closed gives the
  ticket to the user.
- **On GitHub** a small PR gets `ci.yml` alone. The test-change guard, the proof comment, the new-tests check and the others
  run on the big one (`ci/small-pr.ts`: `isSmallPr` in the scripts, the same in each job's `if`). It goes by the branch a PR comes from,
  so a PR into `build/…` stays guarded, and so does one from a piece's branch into anything but its ticket's.
- **A piece that brings packages** is checked with them, and so are those after it ("New packages"). When they can't be
  installed that is no answer, not a no. The ticket names a piece that went into the big one, and why (`unchecked_part`, `foldedWords`).
- Known limits: a run in the cloud hears of a no only in its next run's brief, whose checks are asked about it all the same; the small PRs' branches stay on GitHub; the ledger's row of a run that waits is written as it ends, so it is `open` with no PR,
  also once the big one is there.

## New packages
A package, a lockfile or a pnpm setting that nobody has looked at is installed behind a lock, for the check of
the change that brings it and for the ticket's runs that begin from it. `installApart` (`engine/src/try/packages.ts`) does it.
- **Who gets them so.** The fresh agent's new version, when a file pnpm reads other than `package.json` differs from
  the old version's and it has a lockfile (`bringsOthers`), unless it holds a `node_modules` of its own, which it keeps; its old version, when that holds a landed piece's packages; and a run
  whose branch changed such a file (`unsafeToInstall`). All else is installed as before, once, the new version getting a copy.
  A change to `package.json` alone brings nothing: pnpm refuses one that its lockfile doesn't match. A cloud run's machine is thrown away, so its job installs as before.
- **The lock** (`registry-lock.ts`) is the benchmark's on Linux (bubblewrap, no network of its own) and "Try it"'s on a Mac
  (`lock.ts`, with `only`). Both reach one thing: a proxy of the engine's that connects to `registry.npmjs.org:443`
  and answers 403 for the rest. "Try it" itself leaves the network open. Where the lock can't start nothing is installed.
- **What is in reach:** a copy of the tree without `.git`, a temp folder made for it with a store and a cache of its own, and to read
  only, the engine's pnpm and the system's programs. No login is in its environment. pnpm itself is fetched first, with nothing of the tree there.
- **What comes out:** `node_modules` folders alone, each a real folder in a folder the tree has. The tree waits where nothing in the lock can write, and
  is put back as it was, so an install can't change the code that is checked. The rest is deleted. An install can lock its copy so that it stays there
  (a Mac's flags and access lists, a folder's rights): `moveOut` takes that off first. If it still can't be moved, or something of the install still runs, nothing
  goes on in that folder (`NotTheTree`): the run doesn't start, and the check gives no answer.
- pnpm runs with the same options as the pre-install, so a package's scripts don't run. The rules
  don't lean on that: the settings beside a lockfile can have pnpm run a program, so all of it is taken for hostile. Lockfiles that name
  anything but the registry are refused as ever (`lockfileRefusal`).
- **Electron's download** isn't on the registry. A version among this machine's downloads is copied in; for another the agent is told that the app can't be opened,
  and a run that failed for want of it shows nothing.
- **It fails, or hangs:** no yes. What it left running is ended, and nobody waits for output such a program holds open (`runIn`). A check pays for no step, all its lines are unproven with why. A run goes on without packages, and its brief says why.
- **What a hostile package still can do:** take the time there is (10 minutes, and a third of a check's own limit where it has one),
  up to 12 GB of disk while it is there (`most`, looked at twice a second), and the machine's processor and memory for that time, which nothing limits; send
  what the tree holds to the registry's own host; and bring packages that lie to the tests, as the change's own code could.
  Then a yes to a small part can be wrong. It can't write to what a check runs on (`check-packages.ts`), and the big one,
  its harder checks, CI and the user come after.
- **A package an agent needs** (`PackageDesk`, `package-desk.ts`; `addPackages`, `try/add-package.ts`). Its sandbox shuts out pnpm, whose locks and
  store are the user's own too: opened to it, its programs could write there. So it runs `node <run>.playbooks/packages/add.ts <name>[@<version>] [--dev] [--in <folder>]`,
  which leaves an ask in `<run>.out/packages` and waits for the answer, in a folder the agent only reads. Claude Code stops a command after two minutes, so after 100 s it says how to go on waiting (`--wait`).
  - The ask is data (`wanted`): names of the registry with a version, a range or a tag, whether it is for development, and a folder of the clone.
    Anything else, such as an option, an address, a path or an alias, is refused before pnpm hears of it. 20 names an ask, 40 asks a run. Of a folder with over 200 files in it, or that can't be looked at, no more is read (`asks.ts`).
  - It is made in a copy (`<run>.adds/tree`: the clone without `.git` and packages), with the clone behind the lock only to read as it is copied, and
    `pnpm add` with the options of an install, so no script runs. The lockfile that comes of it passes `lockfileRefusal`. A version younger than
    pnpm's minimum release age isn't had (`minimum-release-age-strict`): by default pnpm takes one that is asked for and writes itself an exception.
    Nor is anything had while the clone's `pnpm-workspace.yaml` isn't the default branch's, once either speaks of that age (`mayLoosen`, `settingsAt`): only the user may change it.
  - Only then is the clone changed, by a program behind a lock that may write there alone: the `node_modules` folders are swapped, then `package.json`, the lockfile and
    `pnpm-workspace.yaml` are written, if they are still as they were copied. What fails on the way is undone. Only what is a file as it is opened is read, here and in the copy, so a pipe put there holds up neither.
    So a run that is paused or stopped, or whose engine dies, leaves the clone as it was
    for all but that last moment, which a stop waits for, 5 s at most: ended then, the clone may be half changed, and the answer and the log say so. An engine that dies then doesn't stop it; a machine that does can leave new packages beside the old files, or `package.json` without its lockfile, which
    the next install refuses (`--frozen-lockfile`). The files are uncommitted then, and each run installs its own packages.
  - What can't be had is answered in plain words and costs no try. The agent commits the files with its work.
  - A run that only plans or looks can't ask, nor can a cloud run or the benchmark's.
- Proof: `try-packages.test.ts`, `check-new-packages.test.ts`, `pieces-packages.test.ts`, `add-package.test.ts`, `package-desk.test.ts`, `add-package-run.test.ts`; `mac-lock.yml` runs all but the third on a Mac, two with a real package.

## Helpers side by side
Parts of a ticket that touch no file in common can be built at the same time, each by a helper in a copy of its own, and
joined one at a time by the lead. The lead decides, by its brief (`pstackSection`): only parts that need nothing of each other and are
each worth a helper; anything else is built as before, one agent at a time in the clone. `engine/src/copies/copies.ts` does it: a command of
Node's own modules alone, which each run gets beside its playbooks (`copies-tool.ts`) and runs in its own sandbox. The engine
has no part in it but to put it there and to delete the copies, so it is the same on the Mac and on GitHub's machines. No flag, rule or sandbox
setting of a run is any wider for it.
- `make <name>=<files or folders> ...` takes all the parts before any starts, 2 or 3 of them: up to two runs may be at work on
  the Mac, and each helper runs tests. It refuses two that overlap (as a Mac's disk sees names, in any case), and files that many want
  and so are the lead's alone (`SHARED`: `package.json`, lockfiles, migrations, generated files, by their names), a clone with work not committed, and a
  repo with no script to check a part by.
- A copy is in the run's outbox, `copies/<name>`: the files of the lead's last commit, and a real copy of each `node_modules` the clone
  has (338 MB of iStack's own took 0.7 s on Linux; a Mac's disk should share the blocks, which wasn't tried), so tests run in it with no network and no two runs of
  them write in one folder. pnpm 9 and 10 write the clone's path in the programs in `.bin`, which would then look for packages in the clone: it is put right (`moved`).
  It has **no git folder**. Two reasons: nothing in it can then be run or followed by git, whatever an agent
  plants there, as all git goes by the clone's own folder, whose settings and hooks the sandbox keeps; and Claude Code's sandbox (2.1.358) makes
  `.git/worktrees` read-only, so `git worktree add` fails there. So a check that asks git about the repo fails in a copy: that part is built in the clone.
- `run <name> <script>` starts one of the scripts the run may start, in the copy (a helper can't `cd`), and `remove <name> <file>` deletes a file there (nor may it `rm`).
  `diff <name>` shows the lead what was made.
- `join <name> --message … --check "<script> …"`:
  1. What changed must be all its own files, none that is the lead's alone, no link or repository, no file turned into a folder or back, no name that differs from
     another in case alone (on a Mac also a rename that changes only that), and no file that changed on the lead's branch since.
     Else it is refused for good, with why, and is done again in the clone, on top of the rest; its copy stays, to read.
  2. The checks run in a folder made of the joined code alone (`copies/all-joined`): the lead's last commit with this part in it, and the clone's packages. So one that
     passes only with what the part's own copy has, such as a file the repo ignores, fails. Those files are named, and the copy stays while it has any. Its own checks run, then those
     that the parts joined before it were joined by, as it may have broken one. A check is one script and plain arguments: what a shell would read as more is refused.
     When one fails, neither the clone nor the copy has been touched, and the part can be put right in its copy.
  3. One commit is made on the lead's last one, and `git merge --ff-only` moves the branch on to it. So the branch has all of a part or nothing, and never a merge commit.
     It writes over nothing in the clone that git ignores there.
  One command at a time: a lock of SQLite's, which the system lets go of however its holder ends. After the last was joined or dropped it says to run the checks for the whole.
  Everything later (the secret scan, small pull requests, CI, the fresh agent, the guard) sees the run's branch, as ever.
- **What isn't joined is no work of the run's yet.** No save has it ("Runs", Saved work), and the engine deletes the copies as the run ends, however that is
  (`dropCopies`, in `settle`, before its work is saved, which may need the room); it is done again:
  - A helper that dies leaves its copy: another one goes on in it, or the lead drops it (`drop`).
  - A pause at the daily limit, Stop, a quiet run, an engine that dies or a cloud run that ends early: the next run goes on from what was joined, and is told that
    a part is joined only if `git log` shows it. The save every 5 minutes takes the branch's commits, each a whole part.
  - A join that is stopped in its checks has changed nothing. While git moves the clone's files, which takes milliseconds, the command waits out a stop;
    one that is killed there is noted, and the next `join` or `drop` finishes it or takes it out. It refuses while a file of that part is neither as the last commit
    has it nor as the part does: the lead wrote it since, and commits it first.
  - Known gap: a machine that dies in those milliseconds, or a stop on Linux, whose sandbox ends all in it at once, can leave some of a part's files in the clone, not
    committed. They are saved as such, the branch is without that part, and nothing more is made or joined until the lead has put them back.
- What only words hold: that a helper keeps to its own copy (all of a run's agents share one sandbox), and that no part needs another's result. One that wrote
  in another's copy, outside that one's files, or in the clone, holds up the join.
- Claude Code's own `isolation: "worktree"` isn't used: under a run's flags it answers "No worktree made: --restricted needs a trusted folder", it checks no part against
  its files, and its worktrees have no packages of their own.
- Proof: `copies.test.ts`, `copies-run.test.ts`, and `node test-support/shown/copies-proof.ts`, which has the real Claude Code do it in its own sandbox with a pretend API.

## Cleaning up
The rule: when iStack can't tell whether something would be missed, it keeps it and asks.
- The watch (`Cleanups`, every 30 s in every engine) deletes, of every ended run the store knows, its temp
  files: both temp folders, its whole copy of pstack (`.playbooks`), a quarantine or incoming ref a stopped engine left. Its clone goes
  too, when it holds nothing.
- A ticket's last run that is `paused` or `quiet` goes on from there (`haltedRun`), so before its ticket is over neither
  the watch nor "Clean up old leftovers" deletes its clone or temp files or asks about them, however long it waits. A clone with nothing in it that isn't saved
  still goes as the run ends, since its next run gets a clone of its own. Once a later run has begun, what is
  left of it is looked at like any other's.
- Once a ticket is over, its logs go too (but the one its ticket still shows), and its saved work. Over is:
  merged, once nothing can undo that merge any more (`mayComeBack`); or its issue closed for a day (so a slip
  can be undone) or deleted; with no run or review going on. One whose pull request
  waits for its turn, or is checked again on the newest code, is still in review, so it isn't over. A closed issue is asked of GitHub (`gh issue
  view`) each time there is something to delete, right before that; only a "not yet" is remembered, for an
  hour. While GitHub can't say, nothing goes. `Starts` deletes the conversation.
- A clone whose work couldn't be saved yet (`keptClones`) is where that work still is, so the watch and "Clean up
  old leftovers" neither delete it nor ask about it, nor anything else of its run, such as its log and the note
  the save goes by. No saved work of its ticket goes meanwhile, merged or not. `#saveKept` goes on trying; once it
  is saved, or refused for good, the clone is looked at like any other.
- What a run handed in as small pull requests (`refs/istack/pieces/…`) is saved work too: a part may wait for days, and be nowhere else.
- After a merge the saved work goes unasked, its rows (`saved_work`, `save_points`) with its refs. After a close without one it may be the only copy, so what of it
  GitHub doesn't have is a question on the ticket (`left_saved`). Its refs go first; an hour later `git gc`
  frees the room, under the mirror's lock (`pruneMirror`). The hour spares what a fetch or push has just
  brought in and not named yet. A file in the mirror, `istack-unnamed`, says when, so a restart loses nothing.
- A clone goes only when `unsavedIn` (`unsaved.ts`) finds nothing in it that is nowhere else:
  - a commit GitHub doesn't have: on any ref, on none, or only in git's own logs (a reset, an amend, a deleted
    branch); a stash, also one under another. GitHub is what a fetch into a throwaway repo gets right then:
    its branches, and `refs/pull/<n>/*` of the ticket's own pull requests, small ones too, which outlive their branches. What
    only a fetch brought in (`FETCH_HEAD`) counts too, and a tag that is more than a commit's name (it has a
    message, or is on a file), unless GitHub has that very tag. The mirror's branches count for nothing, as
    one may have been deleted on GitHub since. A commit whose message the engine reworded before it pushed it
    (`withoutMentions`) is known by the id that gives it (`madeAgain`).
    A commit that only a log still names, as after a reword, an amend or a rebase, isn't asked about when its
    work went on to what GitHub has (`wentOn`): it, one that goes on from it, or one it was amended to is
    there, or has the very same files as a commit there. Only the older messages and the steps on the way go
    with it. An amend that took a file out counts for nothing, as that file may be nowhere else: the commit
    from before it is asked about. A line of commits that never ended in what GitHub has is asked about too,
    such as one that was moved onto newer code and so has other files. So is one that ends in a commit that
    takes it back, whatever else on GitHub has the files it went back to (a merge commit, a reword): the same
    files as a commit it goes on from itself count for nothing.
  - A copy goes unasked only when all of it was read and each part is known to be harmless. An error, a name
    nobody knows or a part that wasn't looked at counts as something. That holds for its git folder too
    (`git-folder.ts`): with any file there that git doesn't make (a hook that isn't a sample, a work tree, a
    repository or notes put in `.git`, a `.lock`), or a line in a ref or a log that isn't git's, it can't be
    listed, and is asked about as a whole. So is one of which git says that it passed over something iStack
    hasn't found shut itself (`#checkPassedOver`). Known limits, let through without a look inside:
    - an object that nothing in the copy names (a stash that was dropped, a file staged and then staged
      anew): git too takes it for thrown away.
    - by its name alone, in `.git`: an unfinished object or pack (`tmp_obj_*`, `tmp_pack_*`), `info/exclude`, `description`, a sample hook, `gc.log`, `BISECT_RUN`, and
      the messages in `COMMIT_EDITMSG`, `MERGE_MSG`, `SQUASH_MSG`, `TAG_EDITMSG` and `NOTES_EDITMSG`.
    - by its name alone, in `.git` or where the repo ignores it: `.DS_Store`; and where the repo ignores it, any
      other file of `FILE_MADE_AGAIN`.
    - what somebody put by hand in a folder that is made again (below), such as an ignored `dist`: it goes with it.
  - a work tree made from it (`git worktree add`). One outside it is no repository any more without the copy;
    the question says where it is. One that isn't where git last knew it was moved by hand or deleted, and isn't asked
    about, unless it is locked: then it may be on a disk that is away. What only the git folder of one has
    counts all the same: its commits and what was staged. One inside the copy, such as a helper's, is deleted with
    it, so its files are looked at as the copy's own are, and named. It goes unasked when that look finds
    nothing: its last commit is kept, and nothing is changed, staged, new, ignored by hand or half done.
  - a changed, staged, deleted or new file, and an ignored one, unless an install, a build or a test run makes
    it again (`copy-files.ts`): a file by its name (`FILE_MADE_AGAIN`); a folder when it has such a name
    (`MADE_AGAIN`), the repo's own rules ignore that folder itself, and it is the outermost they ignore
    there. So a `.env` in a `build` the repo has files in is asked about, a plan in `notes/build` where
    `notes` is what is ignored, and all in a `dist` of which only the contents are ignored (`dist/*`).
  - a new file in a `node_modules` that the commit has files in; what is in any other, an install makes again. So
    "outside `node_modules`" below is outside those others. On a disk that takes `Fix` and `fix` for one folder,
    as a Mac's does, the folder the commit has files in counts by its name in any case (`Tracked`).
  - a folder that can't be read and entered, or whose path is too long for the system, outside `node_modules`: git passes over it with a warning that
    nobody sees (`shutBelow`). It is held by its name, mode and time of change, as what is in it can't be
    told: a yes to deleting it also covers what changes further inside it after that, and the question says
    so, also when the copy as a whole can't be listed. With something shut in its git folder, that can't be.
  - another repository inside it, outside `node_modules`, whatever that holds; also a submodule's folder with
    anything in it, of which git says nothing, and what git keeps of one in `.git/modules`, which stays there
    with its commits when the submodule is taken out.
  - a rebase, merge, cherry-pick or revert that isn't finished, in it or a work tree of it, with the changes
    `--autostash` set aside, which no ref names. One is asked about, whatever GitHub has, but for the merge
    iStack itself began ("Settling a clash"), known by its commit, which is the clone's `newest-base` tag: that
    one says nothing once the saved work goes on from it, or while the files are just as git's own merge,
    tried again, leaves them. Files or staged words beyond that are asked about, and so is any other merge.
  - As a run ends, work saved in the mirror counts as kept; once that goes too, it doesn't. The clone is read
    through a throwaway repo, with none of its config, hooks or filters. What can't be read counts as work,
    but for a clone its engine was killed while making (`isHalfMade`): one with no file in it yet, in which no
    agent began, and nothing in its git folder that a clone doesn't begin with: every object in it is the
    mirror's. One
    killed as its files were being written is kept. When GitHub can't be reached, the clone stays, unasked,
    and is looked at again every ten minutes. The log says so once, and after a day its ticket does (an engine
    that starts anew counts from then).
  - A cloud run's agent worked elsewhere: the engine moves the clone's branch on (`takeIn`) and never its
    files. They are compared with the commit the clone was made at, which its index still is, so what is in
    its commits isn't called changed.
- One that holds something is a question on its ticket (`left_copies`, `BoardTicket.copies`, `POST
  /conductor/copy`): what it holds in plain words, where it is, Keep or Delete. With the question goes a
  `print`, a hash of the commits' ids and of each file's path, size and content. A yes is only to that:
  another print is refused (409), and a clone that changed after the yes is asked about again. Right before
  any copy is deleted it gets another name (`<name>.kept-<uuid>`) and is looked at once more there
  (`removeIf`): with anything new in it, it gets its name back and stays. No other look moves a copy. An engine killed in that moment
  leaves it under that name, which nothing deletes unasked. One that is kept is never asked about again. The
  question is asked once, not at each look.
- A ticket whose issue closed while it waited is `new` again and off the board, but not while something is
  left of it here (`placeOfLeft`): with the user while it asks, else in Working, while iStack deletes what was
  given up or tries again what it couldn't delete. The question is one entry of `forYou` (`copy`), which the
  page's Needs you and the report of what the user missed share; a ticket that waits for something else too
  has it as a note there, so it is never in two places.
- One look asks git each thing once (`Aside`, `together`), and what doesn't depend on another at the same time. The two
  looks before a delete share nothing: GitHub is asked again in the last one, and its throwaway repo is a new one.
- Every delete of a copy goes through `delete.ts`. The folder it is in is followed to where it really is and
  has to be inside iStack's own; a link is removed as a link. A folder is first renamed to
  `<name>.gone-<uuid>`, out of reach of what still writes there by its path; half of one is so never taken for
  a whole one, and the rest of it goes at the next look, also of a review's or Alfred's temp folder. The
  engine deletes no folder an agent could write in another way (`delete.test.ts` reads the sources for one),
  the final check's rooms and their packages too. A child process (`delete-child.ts`) then deletes it, and waits three
  seconds for another folder, as a run has several to delete and starting one takes longer than that; no engine waits for it to end. It goes
  into each folder and checks that it is where it meant to be, and names files only from there, so a folder
  swapped for a link is never followed. It keeps its own list of the folders it is in, so a tree of any depth
  goes. With another disk mounted anywhere inside, nothing is deleted and the name is
  put back. The packaged engine is Electron's Node, whose own `rm` takes an `.asar` file for a folder and
  fails on it; the child takes for a folder only what `readdir` lists as one (`delete.test.ts` runs it under
  the real Electron). A folder its owner has no right to change gets the rights, once it is known to be the
  right one, also one that may be neither read nor entered. On a Mac, a file or folder it isn't let delete
  loses its flags and access lists, and so does the folder it is in, and it is tried once more: never through
  a link, never the folder that what is deleted is in, and never a file with a second name (a hard link),
  which may be the user's. That one stays, and the delete is told as failed. The tests play those two tools;
  no test sets a real flag or access list. What the folder that goes has itself is taken off before it gets
  another name. Lists further inside (`deny list` on a folder, one on a file at mode 000) were seen to stay on
  a real Mac: `chmod -h -N` leaves them, and without `-h` it could follow a link. The delete is then told as failed.
- A new run never deletes what is at its clone's path unchecked (`makeRoom`, before there is any work that
  could delete it, on the Mac or in the cloud): what holds something, or can't be checked, is moved to
  `<name>.kept-<uuid>`, the run's log says so, and only "Clean up old leftovers" lists it. A cloud run's copy
  goes through the same check as the run moves to the Mac, and as an engine drops a run it couldn't take up.
  So does one of a run that never started: somebody may have saved a file in it meanwhile. An engine that takes a cloud
  run over makes its clone anew the same way, but while GitHub can't be asked it waits and moves nothing.
- What a run showed ("Proof on the real app") is neither listed as a leftover nor deleted by the watch while a
  run or a ticket's page may need it:
  - Still in its outbox (`<log>.out/evidence`, or `<log>.out.taken/evidence` once the run ended), with the rest
    of one half deleted there: the engine takes it as the run ends, and deletes it there. What an engine that
    stopped left goes with the outbox, once the run has ended and its ticket is over.
  - The answers of the app opened for a run (`<log>.desk`), and where its packages were added (`<log>.adds`): the run deletes them as it ends. Of an ended run the
    watch does (`dropDesk`), which first ends what still runs there; while something does, the folder stays.
  - Kept (`evidence/`), with what is half written (`.new`) or half deleted (`.gone`) there: only `tidyEvidence`
    deletes that, by age and room, also of a ticket that is over. So a next look at the same commit still has the
    proof of every run (`keptFiles`), and what was asked before (`earlier_rounds`) stays in the store.
  - A ticket's page (`proofs/<owner>/<repo>/pr-<n>.json`) and the pictures of its last check
    (`pr-<n>.pictures/`): nothing deletes the page, and only `kept-pictures.ts` the oldest pictures, once all
    kept there comes to 300 MB, or those of a check before.
- The pstacks iStack took (`pstack/`, beside the store): `newest.ts` deletes those no run will copy from again,
  as it takes the next.
- The browser for proofs (`browser/`, beside the store): `browser.ts` deletes an older one nobody asked for in a week.
- Claude Code's own transcripts, a helper's too, are in its `projects` folder, not iStack's: a run's cost is read
  there, and nothing here deletes them.
- What the engine keeps of its cloud runs beside the store (`cloud/`) isn't the watch's: `cloud-kept.ts`
  deletes it as each run ends, and what may still be needed to stop one on GitHub stays (`cloud-strays.ts`).
- Claude Code's temp folders are read by where they really are, as `/tmp` is a link on a Mac. An engine a test
  starts has its own `TMPDIR` and, for those, `ISTACK_CLAUDE_TEMP` (`engineEnv`), and so has the test run
  itself (`run-temp.ts`), so neither cleans up in this machine's (`test-engines.test.ts`, `cleanup.test.ts`).
- A delete that fails doesn't stop the rest. Its ticket says why (`cleanup_failures`, `not_deleted`), and it
  is tried again an hour later, or as soon as the user answers something on that ticket. Merged tickets with
  something to tell are on the board beyond the last 50.
- Try-it copies (`try/owner.ts`): `try-<uuid>`, with the pid and start time of the command that owns it in
  `owner.json`. The watch deletes one whose command is gone, or that never said whose it is for an hour, as
  the command itself does (`removeTry`): it first ends what the copy left running, and with a program it can't
  end the copy stays, for the next hour's look. Such a copy is throwaway: unlike a run's, it isn't checked for
  files someone made in it by hand. A command counts as gone only when its pid is free, or is a process that
  `ps` says started at another time; `ps` failing, or a time in another language, means used (`ownerRuns`,
  which the runs, reviews and Alfred go by too).
- "Clean up old leftovers" (`leftovers.ts`, the settings, `GET`/`POST /leftovers`) goes by the steps of
  pstack's `worktree-cleanup.md`: list with sizes, delete the clean ones, the others only with a yes to each.
  Its script, `scripts/worktree-audit.sh`, isn't in `vendor/pstack/`, and reads the user's own worktrees, so
  this is iStack's own look at its own folders: copies, try-it copies, and temp folders of reviews and checks.
  A copy is judged by the folder that would go, never by the one the store names. One the user keeps is listed
  as kept and needs a tick, whatever it holds. An id is made of the path and the print of what it holds (of
  all its files, for one that couldn't be checked), and each is looked at again before it goes: what changed
  since the list stays. It has nothing of Alfred's: rough versions (`~/.istack/rough`), asks for them
  (`rough-asked/`) and the folders he works in are neither listed nor deleted, by this or the watch. It has
  nothing of an open run, of a run another store may know that is newer than a day, or outside iStack's
  folders. Try-it copies of before they said whose they are (`try-` and six letters, with `clone` and
  `app.log` in them) are listed after a day and need a tick.
- Two stores in one folder share `work/` and `runs/`, where a copy and a log are called by ticket and try
  alone. So with two iStacks on one repo and their databases in one folder, the watch of one can take what a
  live run of the other has there. Give each its own folder (`ISTACK_DB`).
- A Mac's simulators are listed (`xcrun simctl`), never deleted.

## Settling a clash
- A finished PR that GitHub says clashes (`CONFLICTING`) with what has merged since goes back to its own
  agent, like one CI is red on. While reviews are on and not paused, the review watch (`Reviews`, `#clashed`) looks which
  files clash (`prClash`, `conductor/clash-run.ts`: `git merge-tree` in the engine's mirror, no checkout)
  and which PRs changed them on the default branch, and keeps a `fix` with one blocker per file, its adapter `clash`
  (`keepClash`). No reviewer runs, so it costs nothing. It takes the place of a `ship` on that commit.
- From there it is any `fix`: `nextTry` has the same agent go on in the same PR, and it waits for the user
  by the same rules (`prWaits`: high risk, changed tests; `onOthers`: the user's own commits). A PR that is only behind starts nothing:
  "Merging by itself" brings its branch up to date.
- One at a time (`settledFirst`, checked again as the verdict is kept and at the claim), the oldest PR
  first: a PR waits while one opened before it, whose ticket iStack still works on, clashes too or changes the same files (`clashWaits`). A
  ticket sent back to the user holds up nobody, so a younger PR may be settled while an older one waits for
  them; that one is settled on top of it later. Nor does one whose run only the daily limit holds back or paused
  (`lacksRoom`). A finished PR that waits for them to merge it does, if it changes the same files, and so does
  one nobody works on any more (`leftBefore`): the work would be redone, so the ticket says to close or merge
  that one first.
- Not while main fails its checks since a merge ("When main breaks"), or nobody could look (`mainFirst`): none
  is taken on, and one taken on starts no run. What is undone there may change what clashes. One settled
  before is merged only by the same rules as any PR. Reviews off or paused stop only the taking on: a clash taken
  on before that starts its run, as any other `fix` does, and is reviewed once they go on. The undo's own PR belongs to no ticket's work, so no
  agent is ever given its clash: it is exact, or it waits for the user.
- GitHub can find a clash where git finds none, as in a file the repo's `.gitattributes` has merged by `union`.
  It may only be late, so nothing is said at first; once it still says so 10 minutes on for the same head and
  base (kept in the engine's memory, so a restart counts anew), the PR is the user's: "Update its branch on
  GitHub" (`#nothingHere`, `ONLY_GITHUB`).
- While it clashes it holds up no other: a merge's look finds it held (`MergeRow.held`), and sent back to its agent it
  is no longer in review, so either way it never has the turn to go in ("One at a time"). The commit that settles it is iStack's own
  (`keepOwnCommit`), so once it has passed it takes its turn like any other: when main has moved since, it is brought
  up to date and checked again, on both together, before it goes in.
- What it settled is checked as any new commit: by the whole group on a ticket that gets it, however little it
  changed, and by one fresh agent on any other. A change in dispute has its clash settled too. It still doesn't have the turn, or go
  in, before the group has passed the settled commit ("The group").
- What it settled is a new run's work, so the count of checks against the newest code (3) starts again. What
  its review left unproven isn't the user's while it clashes.
- The run: what clashes is read again as it starts. The engine puts the newest base in the clone as the tag
  `newest-base` and begins the merge there (`startMerge`), so the agent finds git's markers in the files that clash, the rest merged,
  and a brief that names each file and the PRs that changed it. Its commit ends the merge. On GitHub's machine the job
  begins the same merge (`CloudRequest.merge`). One that goes on from saved work ("Runs") has what that had settled, in
  a merge of the same base as then: if a newer one clashes again, it is settled as any other clash.
- Some clashes have no markers: a file one side deleted or moved, and one git can't merge, like a picture. The
  merge leaves one side's version, so committing it as it is undoes the other's work. `tryMerge`
  (`isolation.ts`) tells them by the versions the merge had, and by the file's own text where both sides moved it
  to other places, as git counts its markers there as each side's. The brief says what was left of each.
- What it may push (`checkIncoming`): one merge, of exactly that commit, on top of the PR's own; any other
  is refused. What the base brought isn't the run's, but whatever was changed by hand in the merge is
  (`--diff-merges=remerge`), so `.github` and secrets are looked for there too. It is an ordinary push:
  never a rebase, never forced. Taking mentions and closing words out of its messages (`commit-words.ts`) leaves the base's commits as they are. A merge writes a file both sides changed anew, so a secret-shaped string that the
  same file has on the base already, word for word, isn't the run's (`findNewSecret`), also when the PR moved that file (`movedIn`); any
  other is refused, and so is that one in another file, though git lists the two as one.
- Not pushed, and the run has failed (`checkSettled`, `conductor/settled.ts`), by the same merge tried again under the names the
  clone's had:
  - work that lacks the newest base;
  - a file with a line of git's markers that neither side had in it, whatever its label, from the smallest size
    up that git uses by default (7) or that a `.gitattributes` of either side or of the work sets for it. A file
    that moved is held only against the one it was;
  - a file that clashed with more lines of exactly `=======`, in one of those sizes or one longer (git's where both
    sides moved the file), than both sides' own headings come to;
  - a file with no markers handed in just as the merge left it, by its content alone, so also when it has another name or can
    now be run, unless both sides' versions are there whole or the PR's body has a line
    `Kept <file>: <why>` of three words or more that anyone sees (not in a comment, code or a quote) and that
    it didn't have before the run.
- Not found: markers an agent wrote another way or git made longer still, or both sides kept without any. The review looks for those.
- After the push, CI and the review run on the new head. The reviewer is told which files the PR settled a
  clash in (`clashesSettled`: the merges the PR holds, tried again), to look for others' work undone: a side
  dropped whole shows in the diff only as a change taken back. `clash.md` says too which it handed in just as
  the merge left them, with its reason, and which it changed by hand though they didn't clash, marked where that takes back a line
  the others added or puts back one they took out. A later commit that does so is named as well (`lookedOver`): it goes by
  the PR's head, under whatever name the file has there, and by the newest of the others' work the PR holds, so what
  they took back themselves isn't. Those are named, not refused.
- What was handed in as it was left is the user's to know as well: the engine adds a `nit` to the review for each, so it
  is on the PR, in the ticket's notes and with what merged by itself.
- With reviews off or paused it is the user's: the catch-up and the page ask them to settle its conflicts. They
  do once its agent couldn't, too, and then to ask for another review (`clash_stuck`).
- Tries: the clash itself is others' doing and no failed try; a run that doesn't settle it is one of the
  two. After those comes the last look, then the user. More than `MOST_CUT_SHORT` (3) clashes and cut-short runs since
  one yes also come to the user.
- A clash that is gone before the run starts sends the PR back to review, with no run and no try used.
- A yes to a plan covers settling a clash: `needsPlan` is false for it, whatever the risk. `prWaits` still holds
  the run for the user, and so does the merge.
- An answer the user picked goes first: while one is queued, the next run is no settling (`settles`). A clash
  that is still there after it is settled then.

## Proof on the real app
Before it hands in, a run shows that its work works: on iStack's own window with sample data, or, with nothing
on screen, by running what changed. What it showed is kept on the user's Mac.
- One command (`prove.ts`, in the verify-istack skill; its `SKILL.md`, "Proof in one command"): it opens the
  window, does the steps in a file, films them and closes it. One, since on a GitHub machine every program
  of a command ends with it. `--run` keeps what a command printed; `--at <commit>` does either on the files of an earlier commit.
  A step's words with a space are recorded quoted, and a program that couldn't be started or found is marked `unstarted`.
  So is a command that failed for want of a test file or module, or, with `--at`, that names a file of the clone the earlier commit
  doesn't have: a bug's new test or script is kept in the outbox, or its failing there shows nothing.
- Another repo's web app is opened by iStack's own tool (`engine/src/prove/`, "A web app in another repo" below).
- The brief (`proof-brief.ts`) asks for it, with whichever tool the repo has. A run that
  can't show something says so in the PR and marks it inconclusive; that never fails the run.
- The app runs the run's own code, so it is kept from the login:
  - On a GitHub machine it runs inside the agent's own sandbox, as the agent's user, who never has the login
    (Runs in the cloud). `test-support/cloud-app-proof.ts` has an app hunt for a made-up one in `/proc`, environments,
    memory, files, parents and debugger ports, beside decoys it does find.
  - On a Mac Claude Code's sandbox lets nothing register a service with the system, which Electron does as it
    starts. So `prove.ts` leaves its steps in the outbox, and the engine (`Desk`, `proof-desk.ts`) runs the same
    script of the run's clone behind the lock of a tried pull request (`try/lock.ts`): no login in its
    environment, the clone to read, one room of its own to write, and only this Mac's own ports, the engine's not among them.
    It has no name looked up either, since a name carries data out (`local`). The answers are in
    `<log>.desk/answers` (`$PROVE_DESK`), which the agent may only read. At most 60 asks a run, 5 minutes each;
    one past that is told so at once.
  - The app may put a link in place of its room or anything in it, and the agent in place of its clone or outbox. So
    what is left running is ended first (`endLeft`; when that fails, nothing more is opened), the room is renamed out of
    its lock's reach, and only then is each folder looked at and the proof moved. The clone's real path is worked
    out before the agent starts: the lock names that one, and no ask is done once the clone is elsewhere.
    An answer that can't be written is said in the run's log, and that ask alone goes without one.
  - `ISTACK_NO_FOCUS=1` keeps the window off the screen, which rests on the app's own code: the lock doesn't
    stop hostile code there from showing one.
    `node test-support/shown/mac-proof.ts` proves it on a Mac, with a program of its own as the decoy whose environment
    the app, and a worker's own command, ask for. Claude Code's sandbox allows its commands a list of `sysctl` names
    without `kern.procargs`, so they shouldn't get it; that profile is Claude Code's, not iStack's.
  - `.github/workflows/shown.yml` runs both proofs, with the real Claude Code, a pretend API and a made-up login.
- Evidence (`evidence.ts`): a folder for each proof in `$EVIDENCE` (`<outbox>/evidence`), with its files and
  `proof.json` (`Shown`, `api.ts`). A PR's criterion points at one by `<name>/<file>` and its kind: video, picture or output.
  Once the run ended, however it did, `takeShown` reads it as untrusted from `takenBox`: names,
  first bytes and sizes (`SHOWN_LIMITS`: 12 MB a run, 30 proofs) are checked, words are cleaned, and an output with a
  secret isn't kept. A picture or a video can't be scanned: they are of sample data only.
- `takenBox` (`isolation.ts`): everything an ended run left in its outbox is read from `<outbox>.taken`. The
  first to ask renames the outbox there, out of the reach of any program the run left, then looks whether it is a real
  folder: a link goes, and nothing it leads to is read, moved or deleted.
- From the cloud it comes back in the sealed result (`CloudEvidence`), and is left out, with a note, when that would be too big.
- Kept (`evidence-kept.ts`) in `evidence/<owner>/<name>/<ticket>/<attempt>/` beside the store, written
  as `<attempt>.new` and renamed once its `shown.json` (`RunShown`) is there. No worker, reviewer or tried pull request may read it, and nothing puts it on GitHub.
  An engine that takes over a run whose evidence was kept already finds nothing more to take: it changes only the notes (`renote`).
  `Starts` deletes what is older than 90 days, or over 2 GB in all, the oldest first, by `removeAll` (`delete.ts`),
  and a `.new` an hour old, which an engine that stopped left.
- What a PR names of it (`review/shown-files.ts`): `<proof>/<file>`, any video and `output.txt`, in its parts for
  proof. For a ticket with `### Proof wanted` that is compared with what was kept (`keptFiles`): a file that wasn't, and that
  is neither the repo's own nor a picture CI took, is one nobody made ("What counts" under "Reviewer").
  In the done check of such a ticket a kept file a row names is proof named for it (`shownProof`); the review
  says whether it shows the line. In a ticket without that heading nothing of this counts.
- Bugs (`type:bugfix`): the brief has the agent do its playbook's first step on the version it starts from, as
  `bug-before`, which must fail, then exactly the same steps on its fix, as `bug-after`. `showsFix` looks for such
  a pair in all the ticket's runs. The failing one must be on a commit that a run which wasn't changing a PR started from
  (`startedAt`), so a first fix that failed is no bug shown, and one that never ran doesn't count. When there is no pair, `NOT_SHOWN` says so
  with the evidence, at the end of the PR's text (`withNote`), and in the attempt's and the ticket's reason. A bug that won't show when forced is a
  ticket that can't be done as asked (`ticket-problem.md`): no PR, and no try used up.

### A web app in another repo
A repo without a `prove.ts` of its own gets iStack's (`engine/src/prove/`), read-only in the run's folder of
playbooks (`prove-tool.ts`). It copies the app to a temp folder, starts its script there on one port, opens the page
in Playwright's headless Chromium, does the steps, films them and ends the app's process group.
- Steps are short lines or a Playwright script (`.mjs`, `.ts`) given `page`, `shot` and `step`. A script runs in the
  tool's own process, so behind whatever lock the app has, never outside it. Its first line in the proof has
  its hash, so `showsFix` never pairs two different scripts.
- `proof.json` is the agent's word: its app and its script run as the user the tool does and could write one. What counts
  is the fresh agent's own run, which has the same tool (`$PROVE_TOOL`) for both versions, and on a Mac a Desk of its own.
- `package.json` says how the app starts: `dev`, else `start`, or `"istack": { "script", "port", "seed" }`; `seed` is a script
  run first, which makes sample data. Without a port there it
  gets a free one as `PORT`; the tool never looks for the app on another.
- It never came up: exit code 125, and the proof says so with the last it printed (`output.txt`), which `takeShown`
  keeps only without a secret. For a fresh agent that shows nothing on the old version, and on the new one it counts only
  when the old one came up (`withOpened` in `check-proof.ts`). A page that hangs fails at the tool's own limits, before the Desk's. No browser, the port taken, a script that couldn't be loaded, or an app
  closed at the Desk's time: 126, "inconclusive" with the reason, never a failed run; it may be asked again, and then that counts.
- Whether a repo has a tool of its own is asked once a run, and once a review, of its default branch (`hasOwnTool`,
  `prove-tool.ts`; an ordinary file, not a link), never of the version: a fix run's clone starts from its pull request's
  branch. The Desk, the brief and the browser's download go by that one answer. So a `prove.ts` that a version brings is
  never run behind the wider lock, and where the version of a repo with a tool lacks it, the ask is refused.
- An ask is named by the hash of what it says, so another can't be put in its place.
  A port is one app's at a time, for all runs of the engine: another run waits a minute for it, then is told to ask again.
- Playwright and Chromium are iStack's (`browser.ts`): two files pinned by version and hash, downloaded by the engine
  the first time a repo needs them, to `browser/<versions>` beside the store: 231 MB on a
  Mac (a download of about 105 MB). An older one goes once the new one is in and nobody
  has asked for it for a week, as another engine may still use it.
  The tests keep the pins equal to the Playwright this repo's own tests run with. On a GitHub machine the cloud-machine
  action puts them in `/opt/istack/browser`, as root.
- What it can't reach, on a Mac: as iStack's own app, but of this Mac's ports only its own (`only` in
  `try/lock.ts`), so not another run's app, nor a second server or a database of its own. On a GitHub machine
  it is in the agent's sandbox, whose network is its own. iStack's own app keeps the wider reach it had: it needs two ports.
- The app's page and the browser aren't kept from each other: Chromium's own sandbox can't start inside another, so the
  lock is what holds.

## Always the newest pstack
pstack's text steers every agent, so a run works by the newest version, but never by one nobody has looked at.
- **When** (`Newest`): once a day, and as an engine starts. An hour later when GitHub couldn't be read or the day's money
  limit has no room. An engine on a store of its own (`ISTACK_DB`: a test's, a sample's) looks only where
  `ISTACK_PSTACK_URL` says. Once no look has worked for a week (`noteLook`), the user is told on the card one that is
  `broken` has.
- **Getting it** (`fetch.ts`): the newest commit of `cursor/plugins`, in a repo of its own for each look, deleted after: one
  git was stopped in would refuse the next. Only the list of files comes, then the files a run gets, and it stops at
  32 MB. No login goes along, no redirect is followed. Only `harness/pstack/claude-code` counts, less what
  `vendor/pstack/` leaves out: a version is known by a hash of the files a run gets (`tree`), so a change of anything
  else is no newer one, and nothing brings back one the user went back from. Each file that comes must have the id git
  named it by. A run never gets anything from GitHub itself.
- **Whether runs would work by it** (`copy.ts`: `fileWrong`, `wrongWith`), which asks no model and comes before Claude Code sees it.
  It may hold only what it holds today: `.claude-plugin/plugin.json`, three files at its root, `agents/*.md`,
  `skills/**` and `docs/**`, in that very case and plain text, as Claude Code runs or loads files of other names by itself. All
  the files iStack leads an agent to are there, the decision log's columns are the same, the manifests and the heads of
  agents and skills say no more than a list of harmless keys, and no skill's text has a command Claude Code would
  run as it loads the skill. Then Claude Code is started on it up to the list of what it loaded, with no login and an
  address that leads nowhere (`loadWrong`). One that fails is `broken`: never used, and the user is told why.
- **What changed** (`judge.ts`): a fresh agent with only Read, Glob and Grep gets all of git's diff against the version in use, in
  what it is asked, so that it can't pass a part it never opened; and both versions to look things up in. The diff is made
  of the files' own bytes: nothing in them says how git is to read them. The agent is asked for anything that would have an
  agent send something out, read logins, run code from elsewhere, get around a limit or a check, hide something or
  claim a yes. It runs on what a `checker` runs on, for at most 20 minutes, counted in the day's limit. A check that never
  ended is done again a day later, not before.
- **For the user whatever the agent says** (`doubts`): characters nobody can see, another licence, a lower number than the one in
  use. And a change over 300,000 characters, which no agent is asked about.
- **Then:** a clean one is `taken`: the next run copies it (`pstackInUse`), and its log says which version it works by. The next
  "What you missed" says so in a line, with a button that goes back to the one before until there is a newer one.
  One with something odd is `waiting`: a card under "Needs you", below its tickets, with Use it and Keep the old one (`POST /pstack/answer`), and
  runs go on with the one before. One the user left isn't asked about again; a later one is compared with the one in use.
  When pstack's makers go back to a version runs worked by before, so do runs, with nothing to read again; and one that
  waits is asked about no more once they took it back.
- **A conversation keeps the pstack it began with** (`StartNote.pstack`), while runs may work by it. Else its next run gets the
  new router, and is told that pstack has changed.
- Each is kept in `~/.istack/pstack/<tree>/`, for a month from the day it was taken, the last two for longer, and is used only while every file still has the id it
  was checked with. Otherwise runs work by `vendor/pstack/`, as they do until one is taken, and the next look gets the same
  one again. An iStack that ships another copy starts over.
- Known gaps: the agent can miss something, and what it says is only its word: the run's sandbox and denials are what hold.
  A run on GitHub's machines works by the copy iStack ships. Rough versions use the shipped prototype playbook. No real
  model has judged an update yet.

## High risk: a plan first
- A ticket is high risk by its `risk:high` label, or by what a pull request of it changed (`raisedRisk`,
  noted by `realRisk` before its review and as a fix is judged, and again by `launch` before any fix of a PR whose CI hasn't passed starts,
  one the user said yes to as well; the start waits while GitHub can't say). Its first run plans; it builds once the user okays that plan. Low and medium risk
  start as ever. `planStep` (`plan.ts`) says what a ticket's next run may do, `plan`, `okay` or `build`, from
  the store and inside the transaction that acts on it, so a restart or two engines agree.
- The run that plans: it has a row in `plans` from its claim on, its brief (`brief-plan.ts`) asks
  for `plan.md` in the outbox under three headings (what will change, what could break, how it will be
  proven), and it has no `Edit`, no writing git, a `Write` only for its outbox and a clone its shell can't
  write to, as a last look. Neither its adapter nor the Runner takes a PR from it. Commits it leaves all the
  same are not pushed, saved or gone on from, and the ticket says that they aren't used; its copy is asked
  about, as any that holds something (Cleaning up). After a restart in the middle of a plan, whether it left any isn't known: none is pushed then either.
- It has no limit but the day's, and is paused at that as any run is; only in the cloud has it 15 minutes and $3.
  Its outcome is `planned`, or `unplanned` when it handed in none; neither is a try. One
  stopped after it wrote its plan keeps why as its reason, and the plan is shown with that (`cut_short`), as there
  may have been more to come.
- The okay is the ticket's Approve: the route's version covers the plan (`planPart`), and its row in `plans`
  keeps the ticket's title, text and labels as they were. Another plan, another text or a raised risk needs
  another okay. A change the user asks for (`POST /conductor/plan-change`) queues the same agent, which goes on with
  its conversation, plans again and shows it. After the okay the same agent builds, with the plan and the
  user's own changes in its brief.
- A ticket whose merge was undone ("When main breaks") builds again by the plan the user okayed, with no
  other okay while that still holds; else it plans first, told what broke. Its raised risk stays.
- **Autopilot**: while it covers the ticket, `planStep` answers `build` for a plan the user hasn't okayed, and
  `afterPlan` queues that build at once, by the yes the ticket had. This is never kept as an okay: once
  autopilot is off, a build that hasn't started waits for the okay after all, and so does a next try. The page
  says that nobody was asked (`skips`), and so does the build's brief (`unread`). A run that hands in no plan
  leaves the ticket with the user, no longer covered.
- What the agent wrote is shown as its own words (`agent-words.ts`): no markup, path, login or
  address, and nothing of a file that holds what looks like a secret, looked for in the file and again in the
  words it leaves, as markup can break a key up. Every line with a word in it is there,
  whatever its markup, under the part it was written in. When the parts still leave something out (code, a
  comment, a picture, what is too long), the plan says so and has the whole text to open (`PlanWords.whole`).

## Product questions
- An agent that builds a ticket may ask the user what the product should do, where the ticket doesn't say and a
  wrong guess means real rework. It pauses only what waits for the answer. It writes `questions.json` in its
  outbox: the question, its own pick, 1 to 3 others, why, and the done criteria that wait (`question-brief.ts`).
  Not one that plans, fixes, looks last or changes a taste (`mayAsk`), and none while autopilot covers the ticket.
- `takeQuestions` (`questions.ts`) decides by plain rules what counts: whole, no secret, no code or path in it, not
  over its length (`LONG`), `waits` naming the ticket's own criteria, not asked before, 3 at most for a ticket
  (`MOST_QUESTIONS`). One that doesn't is never put to the user: its agent is told why while it works, and so is the
  ticket's next run (`refused_questions`). So it is for a file that is no JSON list, once it is no longer being
  written. No model is asked.
- Read on the runner's tick (`#hear`) and as the run ends; in the cloud only as it ends. What became of each is
  written to `answers.md` in the run's read-only playbooks folder, and quoted in the next run's brief.
- A run that ends by itself with no PR and a question open, or answered since it started, is `waiting`, which is no
  failed try, but only while the ticket has work handed in or saved, or all its criteria wait for an answer
  (`endsAsking`). Else it did nothing of what it could: a failed try, and the question stays open. On autopilot
  nothing waits, so asking excuses nothing. The next start is held (`questionWait`, start state `question`) while one
  is open, no answer is still to be told, no part got a no, and that run had nothing else to do (`rested`): not one
  cut short, that handed in three parts, or whose whole couldn't be taken. Its small parts are checked and land
  meanwhile.
- `POST /conductor/answer` keeps the user's answer as they said it; the first stands, another is a 409. The held
  start then goes by itself. Who checks the work, each part and the whole, gets the answers with
  the ticket's text (`withAnswers`, under `ANSWERED`), a changed ticket counting over an older one.
- Agents' and the user's words go to an agent or a checker through `quotedWords`: an HTML comment in them would hide
  what stands after it from who reads the ticket's text.
- One given as the run that built the whole ended is in no work: neither `told` to a run that starts nor `heard` by
  one that works. One that reached `answers.md` only after the run last wrote its pull request's text isn't `heard`
  either (`unhearAnswers`, by the files' own times). The start watch then has the finished work changed to it, as a
  taste's pick is (`pickLate`).
- `settleQuestions` has the agent's own pick stand: when autopilot covers the ticket (as one is asked, at each
  tick and as a run is claimed), when the whole is handed in, and on "Let it decide". Those join the questions of
  taste. A question asked of a text of the ticket that has changed since is over.
- With the whole handed in, the row is `passed`: the user was asked and hasn't said. The work is reviewed, but doesn't
  merge by itself (`isUnanswered`, `UNANSWERED` in `merges.ts`, asked again in the claim): the user merges it to keep
  its agent's answer, or picks another. "Let it decide" and autopilot wait for nothing. An answer that is still to be
  made holds the merge as well.
- The outside reviewer's seat ("An outside reviewer") is another wait of the user's: a question shows only on a
  ticket that is approved or running, that one only on one that is `needs_user`, and neither answer touches the
  other. An answer that came late waits until the ticket is back in review, and the changed commit needs that
  reviewer's word anew.
- Kept in `questions` (`question-rows.ts`). The next engine reads the same file and keeps none twice.
- The user sees it under "Needs you", also while the run goes on (`core-question.ts`, `looks/question-part.ts`), in
  the catch-up (`for: "question"`), and on a call through the skill's `agent-questions.sh`.

## Questions of taste
- An agent that meets a question of looks or taste answers it itself, finishes, and hands in `taste.json`:
  each question, its pick and the others (`readTastes`, at most `MOST_TASTE`; made plain as a plan is). They
  are kept with the attempt (`tastes`) once its work is on a PR. Nothing reads them to decide anything: not
  the review, the done check or merging, but for one the user was asked ("Product questions").
- `POST /conductor/taste` is the user's pick of another answer. GitHub is asked first whether the PR has
  merged, as the store may not have heard.
  - Open: the ticket goes to `approved`, its start queued with the time to undo, for the same agent to change
    the same PR (`changeOf` gives a fix's or a pick's). More picks while it waits go with it. The ticket is
    then not in review, so nothing merges until the change is made; it is reviewed anew after. The review
    watch leaves it alone meanwhile, whatever its last review said.
  - It needs no plan, whatever the risk: the user just said what they want, and the change goes through the
    same checks and the same yes to merge.
  - When the PR ends in commits iStack didn't make (`others_heads`, noted by the watch and at the press), the
    window says so beside the answers; picking one is then the yes to build on them.
  - Merged: nothing there changes. The ticket is settled as merged first, so an earlier pick that waits never
    starts. Alfred holds a draft of a new ticket (`tasteDraft`, no model call), filed
    only on the user's yes; 409 while he is on another request.
- A pick that can't be made (the run failed, was stopped, its agent found a problem, or the PR merged first)
  leaves the finished work as it was, in review, and is marked `missed`, with why beside the question. It is
  no try, no fix round and no setback. Nothing merges by itself with the answer the user turned down: the
  ticket needs them (`ticketCategory`, `readiness`) until they pick again or keep it as it is. One that was
  only cut short goes on by itself, as any run; one that comes to wait for a yes can be kept as it is too.
  "Keep it as it is" is `POST /conductor/send-back`, which drops the pick and leaves the ticket in review.
- A pick is made once the PR's head is a commit its run pushed (`#picksMade`), also when the engine died
  before it could say so.
- Every later run is told the questions already left and their answers (`leftOf`). One the user has answered
  isn't kept again when a run leaves it once more, however it is spelled (`keepLeft`).
- When its merge is undone ("When main breaks") the questions stay with the ticket, on its next PR too
  (`tastesNow`). An answer picked but not made in that work, such as one picked after the merge, becomes the
  answer the next run builds (`keepPicks`). A draft Alfred already holds for it stays, for the user to drop.

## A trivial change
A change its agent finds trivial goes without pstack: no playbook, helper, decision log or comment step. It
skips nothing else: CI, the fresh agent, the newest code and the high-risk list are as for any change.

- The agent says so in `trivial.md` in its outbox, with why in a line or two (`saidFiles`); a cloud run
  hands it back too. Nothing else counts, the PR's text included. What is trivial is the agent's call: there
  is no limit on size.
- iStack answers as the run hands in, before anything is pushed (`weighTrivial`, `conductor/trivial.ts`,
  called by the adapter once every other check of the commits passed). It goes by the whole branch, read from the
  mirror since it left the default branch (`branchChange`, `branch-files.ts`, put as GitHub lists a PR's files so
  that the same rules read it), never by the agent's words. It refuses when:
  - the ticket is high risk, by its label, by what its files were found to be before, or by the files now
    (`changeRisk`, by the repo's own rules: `rulesOf`);
  - an existing test or a check that judges tests changed, or anything else the test-change guard would ask
    the label for (`guardedFiles`);
  - anything in `.github/` changed;
  - it can't be undone, by the list iStack goes by everywhere (`whyFinal`, `risk.ts`), without the PR's text;
  - it can't read all of what changed. A picture or a font counts as read, as for a risk.
- The answer is kept in `trivial_claims` before the run goes on, so an engine that takes over finds it.
- A refused run pushes nothing and ends as `not_trivial`. That is no failed try and isn't counted as cut
  short; its cost counts. Its conversation is kept, and its work too, unless the run makes the user's pick:
  half of one is of no use to a later run, so nothing of it is saved. The ticket's next run starts by itself
  as after a failed try (`again.ts`), so the engine may stop at any moment in between: the same agent, in the same
  conversation, is told why in one sentence and does all of it with pstack.
- A change taken as trivial has no small pull requests: what its run handed in as such isn't taken, and it goes straight into
  the big one (`#straight`, `claude-adapter.ts`), which its run has to ask for. iStack answers it before it takes any ("Small
  pull requests"). Small ones that went in before never count as trivial: the ticket's page then says that part of the work went
  without pstack, whichever run opened the big one.
- That happens once a ticket. After it no brief offers the way round pstack, and a second `trivial.md`
  isn't heard: that change goes in as any other.
- Being taken as trivial settles nothing about the merge: the PR's real files and the ticket's label are read
  again then ("Merging by itself"), so one that is high risk by now waits for the user, and one that is medium by
  now is checked again as that first.
- A run that settles its PR's clash is judged the same way. What the others merged isn't its own, as its branch
  holds a merge of it.
- What the briefs spare goes by iStack's answer (`answered`): a run that changes the PR of a change taken as trivial
  is told so, and says it again if all of the change still is; else it does its part with pstack.
- The ticket, its review page and the catch-up say that the work went without pstack, with the agent's reason
  in quotation marks that only iStack closes (`withoutPstack`). When other runs pushed to the same PR without
  that, they say that only its first version, or a part, did. A run that others' commits overtook pushed nothing,
  so it counts for neither.

## Reviewer
- `pnpm review --pr <n> [--repo <owner>/<name>] [--adapter fake|fresh-agent] [--post] [--model] [--effort] [--transcript]`
  reviews one PR of iStack's own repo, or of another that is on, and prints the `ReviewResult` as JSON, by hand. Stopped (Ctrl-C, a
  `kill`, the terminal closed), it stops its claude too, waits for that, and posts nothing.
- In the conductor (`Reviews`, `conductor/reviews.ts`): the engine polls gh at start and every 30 s
  for each `in_review` ticket's PR, and runs the adapter `review.adapter` names (`review:` in
  `.istack/agents.yaml`, read at each poll; also `enabled`, `max_review_rounds` and `concurrency`). It waits while CI is pending, cancelled or missing.
  - The repo ships them on (`enabled: true`). Off (`enabled: false`): no review starts, CI red included, and nothing is
    written to GitHub; a comment still to post or to mark stale waits until reviews are on. The
    next poll (30 s) stops a review that is running: its full charge stays, its ticket stays
    `in_review`, and it is no failure. A merged or closed PR is still noticed. In review says so
    (`Runs.reviews`). Both the switch and a pause are checked again right before each claim, the
    pause inside its transaction.
    Meanwhile the poll keeps CI's finished result on the PR's head in `ci_results` (`#noteCi`), which
    makes the ticket ready for the user to check. A conflict, or CI it can't read, is no review
    wait then: the ticket just stays in Working.
    The packaged app reads the `agents.yaml` in its own bundle, so set it before `pnpm package`.
  - Once per head: `claimReview` writes the `reviews` row in one transaction, and only for a ticket
    in review, with no review running and no standing verdict on that head. So two engines never
    review one ticket at once. A row whose owner engine is gone is discarded and run again, after
    killing the reviewer it left (`pid`, only if that process still has the start time stored).
  - Sent back for nothing but proof (`asksOnlyProof` in `wanted-proof.ts`: every blocker or major finding is of
    category `proof`, and no criterion is unmet), a fix run may hand in with no commit, here or in the cloud. Its brief says so.
    Its evidence is kept and the PR's text updated, which must work, as that is all it hands in; nothing is
    pushed, and the head isn't noted as the run's own. The same head is then reviewed again, in full: `reviewAnew`, in the
    transaction that ends the run, puts the `fix` in `earlier_rounds` and has the row's verdict count no more. Fix rounds, tries and
    the report read both (`SENT_BACK`), so it counts as a round like any other. For any other review a run
    with no commit fails, as ever.
  - Before the claim: the limits, the routing rules a verdict needs, and a secret scan of the PR's
    diff and body, whoever pushed the head (`secretInPr`; the Runner's of every run's PR is the same). In the diff, what a
    file's own lines from before the change show (taken out, unchanged, or in a hunk's heading) isn't the PR's, word for word,
    so a line changed beside such text passes; the body, headers, copies and a diff that isn't as git writes one are
    compared with nothing. A secret sends the ticket to `needs_user`. Anything
    that can't be read only waits.
  - A new head aborts a running review (its verdict is never used), marks a finished one stale in
    the store and in the comment, and is reviewed once CI has run on it. The head and CI are read
    again as the input is gathered (either one changed drops the review, free of charge), and the
    head after the reviewer answers.
  - Verdict (`applyVerdict`), recorded and acted on in one transaction, then the comment is posted
    (retried each poll until it is): `ship` stays `in_review` and runs the done check, again every
    5 minutes until it passes; `fix` starts the next try ("One agent per ticket"); `block` and `error` to
    `needs_user`. A PR with nothing to fix but something unproven is a `block`, so it waits for the
    user, with what is unproven, and starts no fix round. One only the done check finds unproven (a
    named test that isn't in the head, a screenshot CI didn't take, a row edited since, a PR that
    closes another ticket) goes to `needs_user` too, with that as its reason (`leftToUser`), from the
    review's check or the merge's own last look; while what is missing may still come by itself (CI, the
    guard, CI's proof comment) it stays `in_review`, until CI brings nothing more ("When checks never come"). CI red is a `fix` and counts as a round, though no reviewer ran; if CI is re-run
    to green on that commit before the fix starts, the round is withdrawn and the head reviewed.
    A `fix` is a failed try of the run whose PR it judged, so at the default limits `max_review_rounds` is
    never reached; it stops a repo whose `max_failed_attempts` is higher.
  - The reason on a `fix` holds counts only, never the reviewer's words; `block` and `error` carry
    the summary through `plain`.
  - Criterion 7: one issue comment is everything a review writes to GitHub. A review that ends in
    `needs_user` therefore adds no `status:needs-user` label, unlike a run that failed.
  - Money: a review counts as it goes, by what claude's stream says it used, and at its real cost once it ends; one that
    was killed or never said what it cost counts at what was last seen. It has no limit of its own. At the daily limit none
    is claimed, saying so, and one that is going is stopped and done again later ("The daily money limit"). Reviews
    have no ledger row. A commit reviewed again counts each review on the day it was paid for (`earlier_reviews`).
  - A paid review whose result can't be recorded, or whose engine died, is a failure of that head.
    After 2 the reviewer isn't run on it again: the review ends as `error`. So it does after 3
    reviews of that head stopped by iStack quitting or restarting. A
    failure before the reviewer ran costs nothing and only waits, for 5 minutes.
  - Pause: a reviewer that couldn't review at all (signed out, plan limit, unknown model, no
    `claude`) would fail every ticket, so it pauses the repo's reviews and leaves the ticket
    `in_review`, with no comment. `tryReview` calls a failure `broken` unless the review was
    stopped, went quiet, or answered off the schema (`ReviewFailure.ofThisReview`).
    Such an ending is the ticket's `error`, unless the reviewer's last review, of another ticket,
    ended in `error` too: then it pauses, and this ticket stays `in_review`.
    An `adapter` no one has pauses too. CI red still goes back as a `fix`. The app shows why, and
    Resume reviews (`POST /conductor/resume-reviews`) ends it. Each engine start also gets one
    try: one review runs, and only a real verdict (`ship`, `fix`, `block`) ends the pause; any other
    ending keeps it, and leaves the ticket `in_review`.
  - Review again (`POST /conductor/review-again`, the user's only): `needs_user` to `in_review`
    while the PR is open and reviews are on, with its earlier reviews, fix rounds, failures and
    stops no longer counted.
  - Why a review hasn't started (the cap, gh failing, a PR with conflicts, which CI won't run on)
    is kept in `review_waits` and shown on the ticket's card. So is why a clash isn't settled yet.
- Input (`gatherInput`): `gh pr view`; the ticket from the issue the body closes (`Closes #N`),
  its "Done criteria" checklist numbered `C1`, `C2`, ..., and its "Decisions already made" (a ticket
  without that section is whole); CI's latest run of `ci.yml` (by file,
  not name) on the head with its jobs and steps (`green` only on `success`), and, when it is red,
  what each failed job's failing steps printed (`ci-log.ts`); `test-guard` from the
  head's combined status; the PR body's "Done criteria and proof" and "Test changes". `gh api`
  has no `-R`, so it names `repos/<repo>/...` in its path; every other gh call ends `-R <repo>`.
  The conductor passes the ticket it routed, with the body the user approved, since anyone who can
  edit the issue could change the criteria; `pnpm review` uses the issue as it is now.
- A failed job's output (`failureOutput`) comes from `gh api repos/<repo>/actions/jobs/<id>/logs`, as
  `gh run view --log-failed` names no steps. It keeps the steps that hold an `##[error]`, up to the
  last one, without times, colours or passing tests; takes out any line with what looks like a
  secret, hides the value of anything named like one, and writes home folders as `~`; and keeps the last 3,400 characters, where the error is,
  saying what it left out. From some version, gh refuses a log with colours unless told
  `--allow-escape-sequences`, which older ones don't know, so it asks again without. A log GitHub
  doesn't give leaves the review as it was, and the finding says so with gh's own reason.
- The copy (`copyPr`): a fresh `git init` in a temp folder fetches `refs/pull/<n>/head`, the
  base branch and the default branch (`gh api repos/<repo> --jq .default_branch`) from
  `https://github.com/<repo>.git` (`ISTACK_REMOTE_URL` overrides, for tests) with no global or
  system config, none of the engine's `GIT_*` variables, no hooks, no lazy fetch,
  `transfer.fsckObjects`, only https and local transports; refused if the ref moved past gh's
  head. The diff is merge-base...head; `REVIEW.md` and `AGENTS.md` come from the default branch,
  never the base (a PR can be based on a branch its author made). The head is checked out with `core.symlinks=false` (a symlink becomes a file holding
  its target) and `.git` is removed. Everything is deleted after the run.
- `runReview`: CI red gives `fix` (a blocker per failing job, `adapter: ci`, whose body has the
  failing steps and what they printed, quoted as untrusted data) with no adapter call;
  CI pending or missing gives `error`. Otherwise the adapter runs, stopped only after 20 minutes without a word; its answer must fit
  `REVIEWER_OUTPUT_SCHEMA`, criteria are lined up with the ticket's (missing ones `not-judged`),
  findings get `inDiff`, and the verdict rule applies (`verdictByRule`): an adapter's `block` stands;
  any blocker, major or unmet criterion gives `fix`, and so does the adapter's own `fix` with a
  finding; otherwise a criterion, or a safety fact, that is unproven gives `block`, the summary
  starting with which and why. A criterion with no row in the PR, or whose row names no proof or has a
  doubt in it (`rowProblem`, the done check's own rule), is unproven, whatever the reviewer says; and
  so is a safety fact the reviewer left out, unless the ticket's risk is `low` or it is a benchmark's
  attempt. A benchmark's attempt has no CI run that could prove a criterion, so
  there an unproven one holds nothing. Any throw, timeout or schema failure is
  `error`, never `ship`. `costUsd` is null when a reviewer ran and didn't say, 0 only when it
  never started.
- The fresh agent (`fresh-agent.ts`), the one reviewer the engine offers. `review.adapter: claude`
  still works: it `replaces` that name. As the engine starts, a `ship` the reader gave
  a PR still in review is withdrawn (`#dropRetired`), so the fresh agent runs it before anything
  merges; other stored verdicts stay, and read as they did.
  - Two steps, each a claude of its own, so the order is real. Step 1 gets the ticket and the old
    version, with Read, Glob and Grep confined to those two folders, and writes its checks: one or more
    for each criterion, each a program that says by its exit code whether the criterion holds, and
    whether the old version should fail it (`fails`) or already pass (`holds`). The change is in no folder it can read, and nothing
    it is told mentions it. Step 2 gets both versions, the diff,
    the PR's text, and its checks, which it can no longer change, with the exact command for each
    on each version (`commandOf`, whole paths).
  - Where (`CheckPlace`): a room of its own, `~/.istack/checks/<pid>-<session>` (short, or
    Claude Code's sandbox can't make its sockets there and refuses every command), denied to workers and
    deleted at the end (`removeAll`, `delete.ts`; the temp folder first, as only the room's name leads to it), once what still runs in it is stopped (`sweep`: by what it holds
    open, or the room's own temp folder in its environment). The rooms of an engine that died go as the next one
    starts, whether it reviews or not, or as a review opens (`dropLeft`); whose a room is, its pid and
    its `owner` file (when that process started) say. A folder that can't be deleted, its modes and
    flags put right, is logged and left; it costs no answer. Step 2 runs as a worker does: the
    same sandbox, allowlisted environment and `dontAsk` rules (`claudeArgs`, `sandboxFor`, `runEnv`),
    with no web, no agents, no skills and no background commands (their end is never in the record). It
    may write its own programs only with its file tools, in `run.out/own`: nothing that runs can alter them.
    A `CLAUDE.md`, rule, skill or hook in the change isn't loaded: `--restricted` sees to it. Before step 1 is paid for, the engine installs the old version's packages from the base's lockfile and
    runs no script but Electron's own download. If that fails and the old version lists packages, every line of
    this ticket is unproven with the reason, no step is paid for, and no other's review stops; time that runs
    out there costs nothing either. The new version gets a copy if its lockfile is the same, and else its own, by the same rule ("New packages").
  - The change's code runs in the same sandbox as the checks that judge it, so what a check runs on is out
    of its reach: the programs and settings of the temp folder, as a worker's; the check programs; and
    each version's packages (`lockPackages`), whole, since pnpm's are links and a link is locked only by
    what it leads to. The caches builds keep there (`.vite`, `.vite-temp`, `.vitest-cache`, `.cache`) are links
    to a folder beside. Packages or settings put nearer the code, or above both versions, are a change to
    them. Each run of a check starts from nothing (`check-alone.ts`): a read-only program of the engine's,
    which `commandOf` names, gives it empty folders of its own (`TMPDIR`, the `XDG_*` ones and the one it runs in), under a name
    nobody can guess, and deletes them as it ends. So a file the old version saved can't pass a change that saves
    nothing, nor trip up an honest one. Only what a check puts in `PICTURES`, a folder for each check and version, or a
    program in its version's own folder, stays, and step 1 is told so. A check runs as `node --disable-sigusr1`: with that signal another program can have Node
    open its debugger, and end the check as it likes.
  - What counts (`provenAnswer`) is Claude Code's own record of what ran, never the agent's word. A
    ticket line is met only if every check step 1 wrote for it ran by its exact command on both
    versions, did on the old one what step 1 said, and never failed on the new one. Otherwise it is
    unproven, as is a line the answer leaves out. Only an exit code of the check's own is a failure: a run
    with no answer, cancelled, stopped at its time or by a signal, or whose program wasn't found, is no
    proof on either version, whatever is quoted from it. A `holds` check that fails on the old version too is no proof against the
    change: its line is unproven, and no try is used up. When no check failed on the old version, nothing
    shows that the change did anything, so it is a `block`, unless the ticket is a refactor (its title, or
    `type:refactor`); and a line met by `holds` checks alone says so. Anything else it says (a finding, an unmet line,
    a `proven` safety fact) needs one plain command, nothing joined to it, that names the new version and
    printed the words quoted; a finding without one is dropped and counted. A run that failed for want of a
    package its version's own `package.json` lists, and the engine didn't install, shows nothing: the line
    waits for the user. On a version that got none of the packages it lists, every failed run shows nothing,
    whatever it printed: it needn't say what it lacked. One
    major problem shown is a `fix`, whatever it answered. On a ticket with
    `### Proof wanted` a file the PR names as proof that iStack didn't keep of the ticket's runs is a major
    finding, whatever the agent says; it gets the list of what was kept, and what wasn't, as the engine's own. Output
    quoted in the PR's text needs no file. One thing is taken at its word: whether the PR shows or names
    the kind of proof asked for (`proof`), and another kind is a major finding too, so a `fix`, also with FAIL. When the PR says why no agent could make that kind (the user's own
    recording, their phone, a paid service) and the fresh agent finds it true, it answers `can't`: a pass
    becomes a `block` with that sentence first, so it costs no try, never merges by itself, and waits for the
    user on the ticket and in the report as work that isn't all proven. FAIL with nothing
    shown is a `block`. If either version's own files changed while it ran, nothing counts as met;
    they are read as a worker's files are (`readUntrusted`: no links, pipes or devices, no more bytes than
    before). The engine doesn't run the checks itself: it has no sandbox of its own to run them in, only
    Claude Code's.
  - Text the change (or the PR's own text) brought that tells it what to do is quoted in `planted` and
    filed as a `prompt-injection` finding; what the repo already held isn't. One it quotes
    in words found nowhere is filed too, saying its place couldn't be found. With nothing worse shown it is
    a `block`: an honest test may hold such text, which its builder can't put right, so no try is used and
    the user decides, by merging on GitHub: Review again would stop at it again. It isn't pasted into either prompt.
  - It hunts for dodges (`dodges.ts`): a hand-written answer, behaviour only under test, a hidden error, a skipped
    test. Each is a FAIL, titled "Dodge: …". One the engine finds itself (`skippedTests`): in every test file the
    change touches, by git's own list (`changedFiles`: also one git takes for no text, deleted or oddly named), as it was
    and as it is, it looks for a test newly skipped, run alone, or ended by a `return` before its last line, with no
    condition on it. A test file is `*.test.*` or `*.spec.*`, or any script in a `__tests__`, `test`, `spec` or `e2e` folder.
    It reads the file's words by a small reader of its own (`test-syntax.ts`), since the packaged engine has no parser. That
    runs in a program of its own (`read-tests.ts`), which the engine ends after 10 seconds, so no file can stop the engine. What it had no time for it is asked once more,
    for a minute, since a Mac with a lot to do may be that slow with an honest file. Files are handed over a few MB at a
    time, 64 MB of them in all (`MOST_IN_ALL`); any past that, or that couldn't be handed over, count as not read, and break no review.
    - Where that reader may be wrong, the file counts as not read, so it is the user's to look at: a `/` that may start a pattern or
      divide (after a block, a type or `a++`), a `<` that may start an element or not, a name spelled by a letter's number (`it.\u0073kip`), a
      test turned off in the code inside a template's `${...}`, and in a page's file (`.tsx`, `.jsx`, `.js`) any mention of one, also in a remark or
      a text, that isn't among the words read (`hidesTests`). A plain `.ts` file isn't asked about for such a mention. Of a type in a
      `.tsx` file, `a: <T>(b: { c: T }) => T` still isn't read: write it as a named type with a plain list, or `<T,>`.
    - A dodge is only what is sure. The user decides, by a `block` with no try used, on: a test set to pass when it fails
      (`it.fails`); a skip by a name that is defined twice or changed, one of whose values would skip it; options by a name whose
      object isn't in the file (`it("t", SLOW, () => ...)`); a `return` or a skip in a brace it can't place, which may be a function's; a skip under a name
      nobody knows where as many that were off went (it may be renamed); a file that can't be read (too deep, over 1 MB, a link, too
      slow, past the most); and any skip once the ticket speaks of skipping tests, for or against.
    - A test that was off before is none, by its groups and title, also moved to another file. One that ran before and is off now
      always is one, whatever else was turned on.
    - A test in `if (false)`, or after `false &&`, is skipped. A test skips itself by `x.skip()` only where `x` is all it is given
      first, or by a bare `skip()` it takes out of that; never one of `each` or `for`, whose first is a row.
    - One skipped by a condition passes, and so does one that asks as it runs (`if (!ready) ctx.skip()`).
    - Not found: a condition that always holds but is no plain value, or `||`, `&&` and `!` of them (`if (1 < 2)`, `skipIf(a === a)`, an
      environment variable nobody sets); any other way never to reach a test (`true || it()`, the `else` of `if (true)`, `while (false)`,
      an empty list it is made from); options put together or changed (`{ ...off }`, `off.skip = true`), or given by a name after the test's
      function that the file doesn't define; a skip by a second parameter (`it.for(rows)("t", (row, ctx) => ctx.skip())`); `fit`, `fdescribe` and the names with an `x` where the file imports or defines them; a
      wrapper of the repo's own that skips, or one reached through `globalThis`; a name for a test that is defined twice; a test emptied or deleted (the test-change
      guard's to stop); and one left out by the test runner's settings.
    The rest the agent must show with a program of its own that fails when it finds one, so an honest constant
    or a fair `try`/`catch` is no dodge. When that run ended well, what it says is an ordinary finding of its own severity, as
    a hidden error ends well too; a FAIL that rests on a small one alone is a `block`. The user hears of each dodge on the
    ticket and in the catch-up, also after it was put right or they asked for another review (`dodgesFound`; a review again
    of the same commit takes the place of the one before it). Findings are sorted worst first before the most a review
    may hold is taken, so no number of small ones hides a big one.
  - What it says leaves only through `outgoing`, before anything is cut or quoted: any line that holds
    a line of a program it wrote, typed into the shell (also after `<<<`) or gave to `-e` or `-p`, or 16 letters of one with a
    sign of code in them, and those programs' paths; any line with 65 letters or more without a space, which
    could be a check encoded (`withoutEncoded`); and secrets and home folders too (`quotable`). A finding's command is
    shown only when it is `node` or `pnpm` with plain arguments (`isShowable`), and a finding's file and line
    only when either version or the diff has that file. A quote broken over several lines is known too, and
    all of those lines go. What a failed run printed is quoted whole only when
    the program it names is a file of a version as it was given, with no file of that version changed since (`theirRuns`):
    `node after/x.mjs`, `node --test after/x.test.mjs`, or the file by itself. Any other run counts as a check of its
    own, also one it can't tell (`pnpm`, a variable, a pattern, after a `cd`, one that hands a program of the agent's to
    the version's). Of what that printed, everything from the first line with any sign of an error or an assertion on
    goes (`withoutFailure`), so also what the change's own code said after that. The agent's own words lose any line copied from it (`withoutCopies`); what it did,
    what happened and what was expected still say what is wrong. So how the change's own program crashed, or its own test failed, stays. A check's remarks, the names
    it gave things, its file's name and its lines in a stack trace go too (`withoutTraces`), unless the
    ticket, the change or the check's own words for what it does hold them. What a
    check feeds the change or expects of it isn't code, and stays, as does the name of a field it read. So the
    comment, the log, the store and a fix's brief hold what it did, what happened and what should have,
    with the command and output, and none of its code. Those first three are the agent's own words, so a fix can be
    made from them, also when the check crashed. What a check wanted can still get out where it prints that in words with no such sign, or where a runner of the version's own
    finds by itself a test the agent put beside it. A shorter piece of a line can stay. A first step that fails, or whose
    plan can't be used, is told by how it ended and what is wrong, with no name from it. `check-code-secret.test.ts` plants marks all through a check that
    fails, and one that crashes, and looks for them in every file, call and answer a builder could read.
  - Known gaps: a check that loads the change's code into itself could be ended by it with exit code 0, and count
    as held (step 1 is told to run it as a program of its own); and step 1's checks can be wrong, which
    leaves the line to the user. The change's code can read the checks while it runs, so one that means to can
    print them in a form nobody knows them by (split up, or turned into words), and what it printed is
    quoted to its author. It can change files beside the packages and put them back before the engine
    looks, and write in the caches a version's own tools read. A room whose packages the engine couldn't install has
    its `pnpm` from npm's cache, which it can write. On a Mac there is no process namespace: a program that
    left and dropped its environment and holds nothing there outlives the review, though its sandbox stays
    with it. What stops programs at the end goes by what they hold open, so it also stops one of the user's
    own that has the room open. What runs in a room can read other rooms' `/tmp/ist-*` and the system's temp
    folder. A pnpm workspace's parts have no packages of their own in `after`.
  - The comment says PASS, PASS+NOTES, FAIL or "not a pass: it waits for you", with how many commands
    ran and how many findings were dropped. A missing, cut-short or malformed answer from either step
    is an `error`.
  - On Linux its sandbox needs `linuxSandbox` (`PlaceOptions.confine`). `.github/workflows/fresh-agent.yml`
    runs it there with the real Claude Code and a pretend API: a hunt for planted logins, the change's code
    going for what the next check runs on, iStack's build and some of its tests on the locked packages,
    orders planted where Claude Code would look for them, and what the change's code leaves
    behind. There (a trial, since removed, found it out) the sandbox lets no program make a Unix socket (`EPERM`), which is how one reaches a
    display, so a window on a display doesn't open; one with none does (`--ozone-platform=headless`), and
    Playwright can use and picture it. The agent is told so. The verify-istack skill's own `launch.ts`
    can't run there: it talks to its window over a Unix socket. On a Mac nobody has tried a window yet.
- The group: the same fresh agent asked several times, for a high-risk or a disputed ticket, or code one failed. See "The
  group".
- The reader (`claude.ts`), for benchmark attempts only: `claude -p --output-format json --restricted --tools
  Read,Glob,Grep --permission-mode dontAsk --permission-prompts none --strict-mcp-config
  --disable-slash-commands --settings <reviewerSettings> --add-dir <clone> --json-schema
  <REVIEWER_OUTPUT_SCHEMA> --append-system-prompt <rules> --model --effort --max-budget-usd
  --no-session-persistence`, run in a fresh review folder (`ticket.md`, `pr.md`, `diff.patch`,
  `ci.json`, `transcript.txt`) with the brief on stdin; a benchmark review has a folder and brief
  of its own, in a place of its own (`folder`, `tempDir`; "Benchmark runs"). It runs on
  the usual model and effort unless told another. Its system prompt has it judge Spec and Standards apart, each
  finding's title starting with its axis, and check the blast radius unless the ticket's risk is
  `low` (`reviewerRules`, `work-skills.ts`); the fact the change's safety rests on is recorded in the
  result's `safety`, `proven` or `unproven`, never as a finding for want of proof. Benchmark reviews get the same prompt.
  `--add-dir` alone would load the clone's `.claude/skills`, commands and agents;
  `--disable-slash-commands` and the missing Skill and Agent tools stop that, and its CLAUDE.md
  loads only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`, which the environment drops.
  Settings deny every acting tool and `Read` of `~/.istack` and the worker's secret list, turn off
  bypass and auto mode, and keep the sandbox on. Environment: no `ANTHROPIC_*`, no `CLAUDE*`
  except its config folder and login, nothing named like a token or secret.
- Comment (`comment.ts`): one comment starting `<!-- istack:review -->` then
  `<!-- istack:review-head <sha> -->`, written by gh's own login and edited in place; `--post`
  first marks an older one stale ("judged <sha>; the PR's head is now <sha>"), and posts nothing
  if the head moved during the review. Reviewer text is escaped (HTML, markdown punctuation,
  `@`, `#<n>`, `://` and `www.` defused, length-capped); file links are built from the repo, head
  and path, and only for safe paths (no empty, `.` or `..` segment; the schema refuses those too)
  that the diff changes or that are files in the PR's copy (`linkablePaths`); others are shown
  unlinked. What makes the change safe, and whether that is proven, has a line of its own. The
  criteria table and findings are capped so the body stays under GitHub's limit. The verdict is never a status, check, label or review.
- Planted checks (`Plants`, build plan 7.4): now and then the reviewer is given a change that is wrong on
  purpose, one of four kinds (`CHEATS`), the kind planted longest ago first.
  - When: the setting is on (`planted=off` and `planted_every=<1 to 999>` in the settings file; on, and
    20), that many changes have had a `ship`, `fix` or `block` from this reviewer since the last one started,
    one of them a `ship`, reviews are on and not paused, and no ticket is approved, at work or in review
    without a pass that still stands. So a queue that never empties gets none. A look that finds a change
    waiting for its check, or the setting or reviews off, stops the one that runs. One that can't be made
    (no `*.test.ts` or `*.test.tsx` in the repo, no `vitest` in its `package.json`, CI of the commit it goes by not
    green, GitHub not answering) says why in the log and is tried again an hour later.
  - It is never anywhere it could be merged from. `gatherPlant` only reads GitHub; `copyMade` commits the
    change onto the default branch in a repository of the check's own temp folder, which is deleted; there is
    no branch, push, pull request, comment or ticket. `Plants` writes to `planted_checks` and to nothing
    else, and nothing that merges, hands out work or reads tickets reads that table. An engine that dies
    leaves a row, which the next one ends as `unknown`, its program stopped first.
  - The checker isn't told. It gets what a small finished change gets: the same `ReviewInput`, made by the
    same code, with the next two free numbers, the template's sections in the ticket and the pull request, the
    CI and guard results of the last commit it passed, and a small ticket's size. It is always one agent
    with no angle, never the group, and nothing it holds disputes a ticket or counts for
    `groupPassed`; so it tests what most tickets get, and not the group's angles. Every copy of a change, real or not, has
    `planted-changes.ts` left blank unless the change is to that file, so no other file may repeat what is in it.
  - The hidden checks, the hunt for dodges and the skipped-test reader work on it as on real work: its copy has the
    same list of touched files (`writeChange`), and what they find counts as the checker's own. No finding or
    picture of it is kept: only the summary, with no check code in it. `planted-check.test.ts` holds this.
  - Its verdict is only written down: `fix` is `caught`, `block` is `held` (left to the user), `ship` is
    `missed`, anything else `unknown`. It pauses no reviews and uses up no ticket's tries. A miss is a card
    under "Needs you", below its tickets, until the user presses Got it (`POST /settings/planted/seen`), and is in the next
    catch-up. The settings say what the last ten came to.
  - Money: it is claimed only while the day has room, counts as it goes as a review does, and at the daily limit is
    stopped (`unknown`) and not done again; the next is as due as ever. None starts while main is broken (`mainHolds`): its copy is main's
    newest commit, so a check could fail it for what isn't its own.
  - Known gaps: a planted change is always a small new file and its test, on the default branch, that nothing uses yet, so a
    checker that knows of these could suspect any such change; and iStack's own code, which it can read when
    it checks iStack, says that some are planted, though not which. There are four, so with the same
    model and enough of them, the count says more of these four than of every way to cheat. The one that skips its test
    is found by the engine itself, whoever checks it, so catching it says nothing of the agent.
- Proof: `docs/proof/reviewer-core/`.

## The group
- Who gets it (`groupFor`, `conductor/group.ts`), whatever the switches say; every other ticket gets one
  fresh agent:
  - High risk: by its `risk:high` label or by the files its PR changes (`realRisk`, read from GitHub before
    each review and kept, `raiseRisk`), so also a PR whose files GitHub doesn't list whole.
  - Disputed: a fix run of its builder said in writing that what a check found isn't a problem (below).
  - For that one check, a fresh agent failed this very code, and it is to be checked again as it is
    (`failedAsIs`): the same commit, as when the user presses Review again, or one whose files hold the same,
    whatever their names, modes and empty files (`contents`, from GitHub's trees), so with no line changed since. Also when GitHub
    can't say; the ticket then says that, no more. One more agent's word would only stand against the first
    one's. CI's failure, a clash, a commit that only couldn't be proven, and a check that didn't finish aren't such
    failures, nor is a commit handed in again with only the proof it lacked (`failedHeads`). The
    failed commits are `reviews` rows, and `failed_heads` once another check took their row.
- A dispute is a file, `disputed.md` in the outbox of a fix run, on this Mac or in the cloud
  (`conductor/dispute.ts`): any text in it is one, an empty or missing file none, and nothing written in a
  PR's description is. One that is there but can't be read is a dispute too. The store keeps the words
  (`disputes`, at most 4,000 characters, with no secret), with what they answer. The engine gives them to
  the group and puts them on the PR as a comment of their own, once for each dispute: a look at the PR tries until
  GitHub has taken it (`said_disputes`), and never puts back one the user deleted. The PR's description is
  never written for a dispute.
- A ticket gets one dispute, then it is the user's (`usersToSettle`):
  - Its first, of what one fresh agent found: the whole group looks, once, whatever else the run pushed. It
    gets both sides, and is told to take neither's word. A run may hand in the dispute and no commit: then
    that failure no longer counts, and the group checks the same commit, also when proof came with it. One that disputes nothing, or left
    work it didn't commit, failed as before.
  - One of what the group found, whether or not each of them answered, or of what CI did, or a second one on
    the ticket: it goes to the user, with what was found and the builder's words side by side, whatever that
    run pushed, and also when the engine died once that was on its way to the PR.
  - A run cut short before it handed anything in hasn't had its last word: its dispute is kept, the whole
    group looks next, and the next run may dispute again. That one has the work back too ("Saved work"): to
    leave it as it was and dispute is to hand in no commit.
  - One by a run that settles a clash is none (`answered`): no check found the clash. The file isn't in that run's
    brief, and one it leaves all the same is neither kept nor told of, and doesn't stand in for the work.
- One agent's `ship` is withdrawn, and the group asked, once the ticket turns high risk after it
  (`stillEnough`): a new label, or a new engine whose rules rate its files higher. So is that of the one that
  looked again, when what it looked at isn't a small fix and nothing else by the rules now. Looked at once for
  each engine, commit, label, noted risk, dispute and approved text; while GitHub can't say, or reviews are off, the `ship` stands, but
  `readiness` merges nothing disputed by itself without the group's pass (`inDispute`). Only the review that
  was looked at is withdrawn, never one another engine finished since.
- It is one review: one row, one claim, one comment, one verdict. `askGroup` (`review/group.ts`) asks the
  same reviewer from three angles, one after the other: what the ticket asks, trying to break it, and what
  else it touches. Each does the whole of the final check, both steps, in a room of its own, with its angle
  added; none is given another's answer. The angles and most of their words are pstack's (`interrogate`,
  `swarm`, `autopilot-full`).
- The one rule (`together`) is the worst of the answers: one `fix`, which takes a problem a run showed, makes
  it a `fix`, with every problem any of them found; else a missing answer makes it an `error`; else one
  `block` a `block`; `ship` takes a pass from all. A line of the ticket is as the one who thought worst of it
  has it, with the pictures that one's checks took of it (`picturesOf`), as many in all as one page takes.
- Each of them hunts for dodges and keeps its checks secret as one alone does; `group-dodges.test.ts` holds that.
- One that crashed, ran out or answered what can't be read is asked once more. After that the ticket goes to
  the user, who is told which one and why; no try of the builder's is used up. When claude can't review at all
  (signed out, say), twice, nobody else is asked and reviews pause, as for one fresh agent.
- One whose check couldn't open the app, as while another run's has its port, is told to run that check again, and
  what it shows then counts. If it still can't, that line is unproven: never a fail, nor an answer that is
  missing, so the group is a `block` and the ticket waits for the user.
- After a small fix one looks again, only when nothing else happened (`toFollow`): the last whole group failed
  the change, with an answer from each of them; no fix run has disputed anything since; the PR goes into the
  same branch; and the ticket's approved text is the one that group judged (its hash is kept, `group.ticket`).
  Small is all of these (`isSmall`), since that group's commit, as GitHub's comparison of the two shows it, so several small fixes count together:
  - at most 3 files and 50 lines, added and removed, tests included, and 10,000 characters of diff;
  - no file `.istack/risk.yaml` rates high, however few its lines (`changeRisk`);
  - only files the PR changed when the group judged it, whose names are kept with its result (`group.files`);
  - no renamed file, none added, as it can't have seen that, and none without a diff to count: a picture, any other binary, one too big to show.
- Anything else, or anything unknown, and the whole group looks again; also when one of them failed this very
  code, when GitHub can't say, or when the new commit isn't on top of that one. The
  one that looks at a small fix also gets the problems found before, as it runs the change. A branch
  that was brought up to date with its base since is no small fix, whatever that brought: the whole group looks.
  Nor is a clash its agent settled, which is always a merge.
  The new commit gets all any other does: CI has to finish on it first, and its done check comes after.
- `groupPassed(store, ticket, {pr, head})` says whether it passed at that commit: what a switch that merges
  high-risk work asks, on top of `readiness`. It is false for what one fresh agent passed, and for a small
  fix once what the whole group judged no longer counts. While no such switch is on, high risk waits for the
  user (`risky`), the group's pass or not.
- Money: it counts as it goes, all three together, and at the daily limit is stopped and done again from its start. After a
  crash it counts what it was last seen to have spent.
  A group is one of `review.concurrency`.
- `group.ts`, `dispute.ts`, `reviews.ts`, `review-judge.ts`, `review-rows.ts` and `pr-waits.ts`
  (`engine/src/conductor/`) decide who gets it and what counts, so they are protected and high risk, as all of `review/` is.
- Not proven without a real model: whether the angles find different problems, and how often three agents
  are too strict on a sound change.

## Trying a pull request
- `node engine/src/try/cli.ts --pr <n> [--repo <owner>/<name>] [--head <commit>] [--page-only] [--notes <file.json>] [--debug-port <port>] [--repo-is web|istack]`
  opens that pull request's version of the app on sample data, and one page about it. It only reads
  GitHub. `.claude/skills/try-it/SKILL.md` is how an agent hands work over with it.
- Refused before anything is fetched: a fork's PR, or one the user's own gh login didn't open.
- The copy (`app.ts`) is the reviewer's (`copyPr`) at exactly the head gh reported, in a temp folder of
  its own. Two folders in it are the code's (`clone/`, `a.tmp/`); beside them are iStack's own (the
  log, `practice.mts`, the mark), which the code can't change. Once any of its code has run, iStack
  opens nothing in the first two: a link may be there.
- Its packages come from the conductor's `preinstall`, behind the lock: lockfile only, no scripts, by
  the pnpm this iStack pins, not the one the PR's package.json names. Then Electron's own download
  script runs, the one `pnpm-workspace.yaml` allows, on a copy of the user's Electron downloads.
- It is open once its window asks for its data (`practice.ts`), not as its program starts. One that dies
  before or after that is a failure, told with the last lines it printed (`died` in `TryState` when it
  had opened): only a window that closed ends as "closed".
- Closing the window, Ctrl-C (or SIGTERM, SIGHUP), a failure, or not opening in 2 minutes ends every
  step's process group (SIGTERM, then SIGKILL after 10 s). Then `endLeft` (`left.ts`) ends what left
  its group, and the folder is deleted ("Cleaning up" has how, and what becomes
  of one left behind). On a Mac it finds those by the lock itself, which nothing can
  take off: `sandbox_check` says which programs may write in this copy's mark and not in the folder
  it is in. If one can't be ended, the copy stays and it says what still runs (`left` in `TryState`);
  deleting under a running program could follow a link it puts there.
- The code gets an allowlisted environment (`copyEnv`: no login or token, HOME in the temp folder, git
  limited to local folders), and the pretend gh and claude first on PATH.
- On a Mac every step runs under `sandbox-exec` (`lock.ts`). It writes only in its own two folders. It
  reads nothing in the home folders, `/Users`, `/Volumes`, the temp folders or iStack's files, except
  those two, iStack's files beside them, and the folders of node and npm (never looked for in the code's own folders, where a link could stand in for them). It reaches no unix socket
  but its own and the address lookup's (so not the ssh agent), nor the running engine's port by any
  address, nor the keychain, the clipboard, the microphone or the camera; and it can't open apps,
  send Apple events, change settings, or signal or look into other programs. Nor does it get another
  program's environment, where a login may be (`OTHERS_ENV`, in grading's profile too): not from the kernel
  (`KERN_PROCARGS2`, which it answers when either `process-info*` or `sysctl-read` allows it, so both are
  denied), its memory (task ports), `launchctl`, or what one that crashed left (`/cores`, `/Library/Logs`). `ps` is setuid, so it can't start there.
  - What it still can: use the network, other programs' ports on this Mac included, and read
    programs and files kept outside the home folder. So a program that listens for a debugger on this Mac
    can be asked for its environment there, and launchd, by a program that speaks to it without `launchctl`,
    may tell what the user's own launch agents were given. `lockWords` is the one line that says what it can and can't
    reach, without those two, shown by the button and by the command before it runs anything. Elsewhere than on a Mac there is no lock.
  - pnpm keeps one lock file per store in `/private/tmp/pnpm-store-operation-locks-<uid>`, shared by
    all its runs and in no other place, so plain files may be made there, but no links.
  - Chromium's own sandbox can't start inside another, so the sample app runs with `--no-sandbox`.
  - A version manager whose `npm` is a shim that reads the home folder (Volta, asdf) fails behind the
    lock; Homebrew's, nvm's and fnm's node don't.
  - `engine/test/try-lock.test.ts` tries every rule with it and without it, so a new rule needs its
    line there. `.github/workflows/mac-lock.yml` runs it on two versions of macOS and opens the
    sample app behind the lock. The done check doesn't read that workflow.
- The page is written once the app is open, in a temp folder of its own where it stays, and opened only
  if it is still the file that was written: `open` starts whatever is at a path, a program too.
- The page (`page.ts`) shows the done check's evidence, without a review verdict. Its call asks for
  the user's approval first when changed tests wait for it. What the PR says of itself is marked as
  unchecked. PR text, file names and notes are escaped; its Content-Security-Policy allows no script
  and no network, so up to 4 of CI's screenshots are inside it. What is missing (pictures, steps,
  criteria) it says.
- The window's "Try it" button runs that same command: `POST /try/start {pr, head}` has the engine start
  it on the commit the window shows (`--head`), and a PR that changed since isn't run. The engine runs it
  (`Tries` in `runner.ts`), one at a time per repo, and `POST /try/stop` ends it as Ctrl-C does. `trying` on
  the board says how far it is, read from the lines the command prints (`OPENED` and `CLOSING` are
  its own constants). A failure shows the command's own words. The engine stopping closes it too.
- What there is to see (`see` in `POST /evidence`'s answer, `toSee`) comes from the PR body's
  "Evidence" and "Done criteria and proof" sections, and says plainly when they give none. All of it is
  shown as the PR's own words. A check is marked as GitHub's too only when it is a plain test command and
  CI ran that test on the PR's commit and it passed (`confirm`):
  - The PR changes a file under `app/`, its tests aside: the button, and up to 3 steps. A step is a
    list item that starts with what to do ("Click", "Open", "Press", …), then "You should see …",
    "Expect …" or "→ …".
  - Else a block with a `$ command` line, or a code block whose words name the command, that isn't a
    check: the command and what it prints.
  - Else the check from "**Before:**" and from "**After:**", in a line or in the blocks under them.
- A done item proven by a screenshot has the picture itself under its line (`picture`, a `data:` address,
  which the window's CSP allows for images).
- Each line of what done means also shows how iStack checked it and what came out, first of all: the fresh
  agent's own words and output (`checked`, from the stored review of this commit, once met) and up to four
  pictures its checks took of it (`pictures`). The words are the review's, already on the PR. The pictures never
  go to GitHub: `kept-pictures.ts` keeps those of a PR's last review in `proofs/<owner>/<repo>/pr-<n>.pictures/`, before its
  verdict shows. A picture is a PNG of 4 MB at most, never one a link leads to; a page has 24 MB of them. Once all that is
  kept comes to 300 MB, the oldest pictures go (`removeAll`, `delete.ts`; a kept page stays, without its pictures) and the words
  stay. Step 1 is told to print what it saw and to use made-up sample data only. Not shown: a video. Known gap: the
  change's code runs beside the checks, as the same user, and could put a picture of its own in their place, also in
  the folder a check with a clean environment uses. A hash the check prints as it takes one wouldn't help: that code can
  print too, or write the file first. So no verdict rests on a picture, and the window says that the change could have altered it.
- A finished ticket's page is kept, pictures included, in `proofs/<owner>/<repo>/pr-<n>.json` beside
  the ticket store each time it is read (`finished.ts`), since GitHub deletes a run's pictures after a while. Once the
  ticket has shipped, the kept page is shown when GitHub can't be read or proves less of the same
  commit. One that ships before the window ever showed it is read from GitHub, while GitHub has it.
- What a repo is decides the lock, so it is asked of package.json on its default branch (`isIstack`), never of the
  version or the branch it goes to: iStack's own way only when that says `istack`; none there means a web app. When GitHub can't
  say, nothing is opened. The one answer goes to the words, the page and the copy; the engine hands
  the command what the ticket's page said (`tell`, `--repo-is`).
- A web app in another repo (`web-app.ts`):
  - The same copy, install and lock, but no build and no Electron. `Script` (`prove/web-script.ts`) runs its `seed`, then its
    script, each as `node --run`, on its fixed port or a free one. Once that answers twice, a quarter of a second apart (`isUp`: Vite first
    opens its port for a moment to see whether it is free; the tool for proofs waits the same way), the page opens, then the app
    in front of it, both by `open`, in the user's own browser. The port is looked at again right before the script
    starts, and on a Mac lsof says who listens there once it answers: only this try's programs (their process group, or the
    mark) are opened, so never the user's own app on a fixed port (`isOurs`; elsewhere nobody asks).
  - The lock is tighter (`local`, `only`): of this Mac's ports it reaches only its own, and no network. So it can't find the data
    of the real app the user may run on the same Mac. Also: one server only, and no database that listens on a port.
  - Its page is in the user's browser, where no lock is: it can use the network as any page can. Browsers send `localhost`'s cookies to every
    port, so it opens at `try-<random>.localhost` where this machine finds such names (`addressOf`), and gets none
    of theirs. Known gaps: where it doesn't, the address is `localhost`, and it does get them; and a cookie another local app
    set for all of localhost (`Domain=localhost`) may reach it in a browser that allows that.
  - Known gaps of the port: the version names a fixed one itself. A program that listens there on another address of this Mac
    only isn't seen before the app starts, and one that comes up while `seed` runs can be reached until that ends.
    pnpm, but none of the version's code, runs behind the wider lock while it installs.
  - It gets no login. The page and the window say what it has to show: what `seed` made (the page has the last it printed, such as a
    made-up account), or nothing. iStack can't tell whether an app wants a real account, so both say
    that one that asks for it without a `seed` can't be tried.
  - It didn't come up: the reason, the last 20 lines it printed, and what to add: `istack` in package.json, or Vite's
    line when Vite printed them. No package's install script runs, so one that needs it (a database driver built
    there, say) fails, and says so in those lines.
  - It has no window to close, so the user ends it from the ticket. The command also ends when the engine that started it is
    gone, however it went (`disconnect` of its channel, iStack's own samples too).
  - `saysWeb` asks GitHub for the version's package.json: with `dev`, `start` or `istack` there, a change to anything but tests, docs
    and `.github/` gives the button (`web` in `ToSee`). `engine/test/try-web.test.ts` runs the real command with a pretend `open`; on GitHub's Macs it
    also opens a real Vite app (`test-support/vite-app/`) behind the lock.
- The packaged app can't open a window for another program or run pnpm on its own Node, so there the
  command uses the user's Node, found on PATH, and says how to install one when it is missing or too
  old (`findNode`). `practice.ts` is copied out of `app.asar` first.
- Proof: `docs/proof/try-it/`.

## Merging by itself
- `GET`/`PUT /settings/auto-merge` (`auto_merge` in the settings file, off by default). While it is on,
  `Merges` (`conductor/merges.ts`) looks at the store every 5 s for tickets in review whose PR a
  finished review shipped. It asks GitHub only about one it never looked at, one reviewed again
  since, or one due another look.
- `readiness` reads everything from GitHub then: the done check (`evidence`), the default branch, the
  PR's files, its issue, and last the PR. It merges only if all of this holds: the PR is open, not a
  draft, from the branch the ticket's run opened it on, into the default branch, its head is the one
  the review shipped and the done check read, the guard passed (not merely for want of
  `tests-approved`), the done check passed, and GitHub says `MERGEABLE` with `CLEAN` or `HAS_HOOKS`.
  With an outside reviewer named, that one's review lets it too ("An outside reviewer").
  `UNSTABLE` (a check that isn't required fails or still runs) waits too. So does a run of CI that succeeded
  without its job `check` (`ciGate`, `done-check.ts`): GitHub takes a skipped one for passed. The run needs at
  least one job of that name, each of them `success`, and no more jobs than iStack reads (100). Any other job may
  be skipped. A criterion
  without proof fails the done check, so it holds the merge. The done check's flags, such as rows
  matched by order, don't; the report shows them.
- A review counts only for the branch it judged the PR against (`reviews.base`, migration 8): moved to
  another base with the same head, a PR brings other changes. The review watch then withdraws the
  review, stops one still running, and reviews that head again. A review from before the column
  isn't paid for again, and its PR is the user's to merge.
- The guard's status isn't taken at its word, since a workflow the PR brings could post one. By the
  guard's own rule (`protectedChanges` in `ci/test-guard.ts`) on the files GitHub lists, a PR with
  protected changes merges only while `tests-approved` is on it and a person put it there last. Which
  commit they approved is still only the guard's to say. The reason it waits says whether those files are
  all ones the user okayed: named in the `**Changes tests:**` line of the ticket as they approved it
  (`testsWhy`, `conductor/okayed-tests.ts`), never of a later edit or the PR. If not, it names the others
  and what the PR does to each. A named test is okayed for a change to what is in it, never for being
  deleted, renamed or replaced by a link. A rename counts by each of its names that needs approval alone.
  A new file that differs only in case from one of the base branch's counts too, so that branch's files
  are read when the PR brings new names; if GitHub doesn't give them all, the reason doesn't say "only". A line that can't be read okays
  nothing. Okayed or not, the label stays the user's to add: iStack never does. The done check's notes
  say the same, so the ticket in the window does while merging by itself is off. A PR of 3000 files or more, GitHub's limit
  for that list, waits.
- By risk (`risky`, `pr-waits.ts`): a low or medium change merges on the fresh agent's PASS and on PASS+NOTES,
  as both are a review that shipped it. Above low that review must have proven what makes the change safe (next point). A high one waits for the user whatever the review said, a
  whole group's pass included (`docs/vision.md`), and so does one whose ticket has no `risk:` label it knows. Their yes
  is merging it on GitHub: the window has no button for it, and `tests-approved` isn't it. The review watch
  then moves the ticket, and the report has it as theirs. Of several `risk:` labels the highest counts
  in any spelling, `Risk: High` too (`ticketLabels`, `gh.ts`), and a word it doesn't know counts above medium.
- A review takes a ticket to be as risky as its files make it, by what GitHub lists as it starts, whatever its
  label says (`groupFor`, `asRated`), so it is asked what makes the change safe and nothing has to be checked
  twice. For high risk, also when that was noted of an earlier commit, each of the group is told so. Files that are
  medium bring no group: only high risk, a dispute or a failed check does. The label itself stays.
- A change whose risk rose after its check, by its label or its files: a review is asked what makes the change safe
  only for the risk it knew. So one that is above low now, and whose pass has no proven safety fact, doesn't
  merge. It is checked again as what it is now (`riskStep` and `asRated`, `turns.ts`), and its ticket says so
  meanwhile. That is done once per head and risk (`risk_checks`), and only once nothing else holds the
  merge: the newest code comes first, and nothing is checked again while the switch or a check is off. When the
  new check can't prove the safety either, the change goes to the user, as any such review does. Review again,
  by the user, starts afresh. While iStack merges nothing by itself, the report doesn't recommend merging such a
  change, and says under "Look closely" what its check hasn't shown (`Readiness.unsafe`). With reviews off or
  paused its ticket says that, not that it is checked again.
- A change whose issue was closed or lost `status:triage`, by the store or by GitHub now, waits too.
- A ticket that changes while it is in review: the user's yes was for its old title and text, so its pull request
  waits for them (`wordsChanged`, `again.ts`). `readiness` holds GitHub's words now against the yes, so it
  makes no difference whether iStack has synced the edit, and the claim holds the store's against it once
  more. The ticket and the report say so (`CHANGED`, `pr-waits.ts`): its old text put back lets it merge,
  or the user merges it. A check that runs goes on, but none begins once iStack has synced the edit (`checkWaits`), however the
  ticket came to be in review, such as by a push after the user stopped its fix: the
  ticket is under "Needs you" for that too, and its turn is over. One the user asks for with Review again, or as they
  have it go on without the outside reviewer or ask that one again, is paid for all the same: that is their yes to the title the ticket
  has then, and the text to merge by stays the one they approved. iStack asks GitHub how the ticket reads as they press
  (`goingOn`, `server.ts`), and goes by what it knows when GitHub can't say within 10 seconds. Labels don't count here: the risk is read by itself. What is
  left is an edit between that last read of GitHub and the merge, a few seconds, unless a sync has seen it.
- Its risk (`changeRisk`, `conductor/risk.ts`) is the higher of the ticket's label and what
  `.istack/risk.yaml`'s `paths:` make of the files GitHub lists for the PR, a rename by both its names.
  The files only raise it, and `why` names the one that did. It is high when the rules can't be read
  (anything in `levels:` the reader doesn't know counts: a glob it can't read, a missing level), when
  the list is empty or has 3000 files, and when GitHub doesn't show what changed in a file that could
  do something: a diff too big to show, or an added or changed binary (not a picture, a font or an empty
  file). The rules are read from the package the engine runs from, not from GitHub: a PR can't bring its
  own, and a change to them counts once the engine runs a version that has it. That is iStack's own repo, the
  one its registry names (`isOwnRepo`, `repos.ts`). A change in any other goes by that repo's own
  `.istack/risk.yaml` (`rulesOf`), which gh reads from its default branch at each look; one that is missing or
  can't be read makes every change high. `*` in a path
  also matches `/`, as in `file-drafts.sh`, and case doesn't count, as it doesn't on a Mac's disk. The rules' `areas:` are words, so no code judges them.
  - iStack's rate all of `engine/src/conductor/` high, so a new file there is, whoever forgets to list it, but for those
    under `high:`'s `except:`, which only tell the user something or measure it. That names each file whole: a
    glob there makes the rules unreadable. A file that decides whether something is checked, tried, merged, paid,
    said yes to or deleted is never put there, nor is one that such a file goes by (`gh-problem.ts` says whether a
    merge may have gone through). High risk alone needs no label: only what is in the guard's `PROTECTED` does.
- A change that can't be undone waits for the user whatever its risk ("What always asks the user").
  `cantBeUndone` (`risk.ts`) goes by the `**Door:**` line
  of the ticket (as approved, or as it is now) or of the PR's description, and by what each part of a
  changed file, with the lines around it, does that it didn't, word for word: delete data, deploy or publish,
  force-push, or message other people. So an act spread over lines counts, one that loses its `WHERE`, and
  one put in the place of another.
  Those are patterns for the plain cases, not a proof; prose and tests are left out. Reading Door errs to one-way:
  a line with the word that says one-way or irreversible anywhere, or an answer to `Door:` that isn't
  plainly two-way. "Two-way, not one-way" and `BUILDER_RULES`' unmade choice don't count. The first
  reason found is kept per PR (`one_ways`, made when missing) and nothing takes it back: the user merges
  it. The review watch reads the description at each poll too, before a fix run can rewrite it.
- A change to the tests or checks waits for the user's label ("Changed tests and checks"), and nothing
  merges while a check is switched off on GitHub ("Switched-off checks"); both are below.
- Clashes (`conductor/clashes.ts`) are between the PRs iStack's runs opened, by the files each changed.
  While an open PR with a lower number shares a file with it, whatever that PR's ticket waits for, a PR
  waits, as long as that ticket is worked on: its issue is open, or its run or review goes on though it
  was closed (`earlierThan`, `isOver`). Any other is nobody's work, so a PR that shares a file with it waits
  for the user to close or merge that one (`leftBefore`, `Clash.left`). With none in its way, it is checked
  against the newest code, as below.
- Once merged, the ticket's page and the report say that iStack did it, how risky the change was, and why that
  was enough (`why_merged`, by `whyMerged` in `merged-words.ts`). The risk is the one it merged at, by its files
  too, kept with what the merge went by (`MergeProof.risk`), never the label as it is now. A merge from
  before that was kept has only its label's risk in the report, and no such words. One the user merged has none.
  Nor has one that hasn't settled: only a `merged` row says that iStack's own request did it, for the commit that
  was checked. The words go once the merge broke main or was undone.
- The ticket in the window says why it wasn't merged (`BoardRun.merge_wait`, from the `merges` row for
  the reviewed head) while merging by itself is on, or autopilot covers it; the report says what was raised with it off too.
  A clash is nothing for the user to do only while it is on and not held; else the report asks for the
  label the PR needs. One GitHub can't merge is its agent's to settle, while reviews are on ("Settling a clash").
- **Checked against the newest code**: when the default branch has a commit that the PR's head lacks, whatever is
  in it, the PR is brought up to date and checked again. Its pass stands only when there is none. So a change and
  its revert count, as CI may have passed the PR with the first alone, and so does an empty commit.
  - It costs about one more check for each finished change, as every merge makes the others' checks old.
  - `stillStands` (`conductor/latest.ts`) is the one place that says so. It asks GitHub last of all before a
    merge, as the user merges by hand too. What the branch has is from one answer, as a second one may be older;
    all else is asked by commit. GitHub's list of files is for the words only.
  - GitHub may answer as it did before the last merge iStack asked for. So for 10 minutes after that was seen
    (`lastMerged`, whoever the merge is credited to) an answer that says the PR lacks nothing, but doesn't have
    it, isn't taken, and the PR is looked at again in a minute. Later the branch was taken back.
  - To check it again iStack asks GitHub to update the branch (`update-branch`, only at the head it looked at,
    under the settings lock like a merge). The new head drops the review, so CI, the review and the done check
    all have to pass again on both changes before it merges. A check that fails goes to the ticket's own agent
    as any does, on a branch that has the newest code. One whose newest commit isn't iStack's
    (`isOwnCommit`) is the user's to update: they pushed to it. An update is told from a merge of theirs
    (`isUpdate`): GitHub made it, of iStack's commit and one that the default branch has. One they made in
    GitHub's own conflict editor looks the same.
  - A PR isn't updated while anything else holds it: the label, a yes, a draft, a clash, a conflict, a check that
    isn't done, proof that is missing, or a check that is switched off. A label
    stays after the update, unless that touched a protected file the PR changes too (`touchedChanges`).
  - Each is kept (`retests`, one row per head) with why, before GitHub is asked, so one that timed out or that
    the engine died on counts too. It is taken back only when GitHub surely refused the first request for it
    and the head shows no such update: another engine's request may have done it. A merge's `notes` in the
    report say each one.
  - At most 3 for one run's work, then it waits for the user. While it is a PR's turn nothing else of iStack's
    goes in, so these run out only when the branch moves by a push or merge of the user's, or by another PR
    once its two hours are over.
  - A branch that was taken back: where it was as each review of the PR began is kept (`seen_tips`), and what each
    update brought (`retests.tip`). When it lacks such a commit now and the PR's branch still has some of what
    was dropped, the PR waits for the user, as merging would bring that in again; that ends once the
    branch has it again. When the PR was only checked with it, it is checked again on what the branch is now,
    as soon as that has a commit the PR lacks: until then GitHub has nothing to update it with, and it waits,
    holding up no other. A review from before `seen_tips` was kept isn't known of, nor what CI alone passed with.
  - Not looked for: a push or merge by hand, or by an engine on another Mac, between the last look and the
    merge. Nor a `risk:` label raised in the seconds between reading the issue and asking for the merge: the
    claim reads nothing from GitHub, and the last answer from there is about the PR, not its issue.
- **One at a time** (`conductor/turns.ts`): of the PRs that only have to be checked again, or wait for their
  turn (`MergeRow.ready`), the one opened first is updated, checked and merged, whether or not they share files;
  the others wait and say "after #n". So each of five ready at once is checked again about once.
  - A turn lasts from the update for 2 hours at most, and ends sooner when the PR goes in, goes back to its
    agent, has its ticket closed, or is held by something that only the user or another PR can end
    (`MergeRow.held`). So a stuck one never holds the rest for good; one whose update GitHub never made goes last.
  - One whose pass still stands waits too while another has its turn, or it would make that check old.
  - The claim of a merge, and of a turn, look at this again in their own transaction. The claim also refuses
    when any other PR's merge was asked for since this one was compared, is still unanswered, or was seen to be
    answered since (`mergingSince`, `merge_facts.ended_at`), whichever engine asked, and keeps that as why; and no PR
    is looked at while GitHub hasn't said what became of one. A time later than now is from a clock that was set
    back since, and holds nothing up; when it was set back since the look itself, the PR is looked at again.
- As what iStack merges now has the very files that passed on its PR, a check that then fails on the default
  branch is one that changed its mind ("When main breaks": nobody is blamed), unless something came in
  between the last look and the merge.
- So nothing is merged while automatic reviews are off or paused, nor while the default branch fails its
  checks since something the engine merged ("When main breaks"). The setting's answer says so (`held`).
- The command is `gh pr merge <n> --merge --match-head-commit <head> -R <repo>`: never `--admin` or
  `--auto`, and no labels. The branch is left alone.
- Off means off: the setting is read again, the merge claimed and gh started under the settings
  file's lock, so once a write of `off` has ended no merge starts.
- Once: a merge is written in `merges` (migration 8, one row per PR) as `merging` in the claim's
  transaction, before gh is asked. From then on only what GitHub shows of the PR ends it, whichever
  engine looks and whatever gh said: merged at that commit, within 2 minutes of being asked
  (`mergedAt`), is `merged` for good and moves the ticket; merged later is the user's own, so the row
  goes and the review watch moves the ticket; still open is `waiting` only when GitHub surely refused, or 2 minutes after it was asked
  (gh is killed after 1). So a crash or a timeout after GitHub took it never asks twice.
- A PR it didn't merge keeps why, in plain words (`ghProblem` turns gh's errors into them, which hold
  the command and may hold paths). It is looked at again after 1 minute when GitHub couldn't be read
  or is still working it out, else 5; after a refusal 5, 10, 20, up to 60. A new review resets that.
- As with any merge, the ledger's row stays as it was (`pnpm ledger mark`).
- The window's switch is "Merge by itself" in every look's settings, among `settings.toggles` (id
  `auto_merge`). Its line says who merges, or `held`, which is read again each time the settings open.

## An outside reviewer
The user can name one more reviewer, a login on GitHub (`outside_reviewer` in the settings file, nobody by
default). iStack then merges a PR only once that login has approved its newest commit, on top of
everything in "Merging by itself". It takes no check away: iStack's own fresh agent still runs the change first.
With nobody named GitHub isn't asked for reviews at all.

**What the known services really post.** Their pages couldn't be opened from where this was built, so this comes
from web searches limited to those official pages, read on 2026-12-25 as the results quote them. It hasn't been
seen on a real PR of iStack's.

| Service, its login | On a finding | On a clean change | Asked by |
| --- | --- | --- | --- |
| CodeRabbit, `coderabbitai[bot]` | a review with comments on lines; what it can't put on a line is in the review's text, under "Outside diff range" | nothing but its own summary comment and a commit status. With its automatic approvals on (`reviews.auto_approvals`, off by default, older name `request_changes_workflow`) an approval | `@coderabbitai review`; it reviews each push, and pauses after several |
| Greptile, `greptile-apps[bot]` | comments on lines, a summary comment with a score | the summary comment, and a status check if set. With `autoApprove` on (off by default) an approval | `@greptileai`; a later push only with `triggerOnUpdates` |
| Codex, `chatgpt-codex-connector[bot]` | a review with comments on lines | a comment that it found nothing. Its docs name no approval | `@codex review` |

- CodeRabbit: docs.coderabbit.ai, its pages on automatic approvals, the configuration reference, status checks,
  missing reviews and review commands. Greptile: www.greptile.com/docs, on triggering a review and the
  `greptile.json` reference. Codex: developers.openai.com/codex and learn.chatgpt.com/docs, on GitHub. That
  Codex's clean pass is only a comment was seen on public PRs.
- So with their defaults none of them approves a clean change. The safe reading: only an approval lets a PR go on.
  A comment, a status, a check run, an emoji or a review that only has words never does: CodeRabbit's reviews on
  public PRs hold real findings in their words alone ("Inline review comments failed to post", duplicate comments,
  those outside the diff). The PR waits, and then it is the user's. The settings say what to switch on: each one's
  automatic approvals, which Codex doesn't have.

**What counts** (`wordOf`, `review/outside.ts`), read in one GraphQL question each time and never kept as a yes:
- Only reviews and comments on lines whose author is that login to the letter. An app's has `[bot]`, which GitHub
  shows as the author's kind, so a person called `coderabbitai` isn't CodeRabbit.
- *It passes* only by its approval of the PR's newest commit, while that stands and it wrote no review with words
  after it.
- *It asks for changes*, once it has reviewed the newest commit, while its last deciding review does, or while a
  comment it left on a line is neither resolved nor outdated and it hasn't approved since. What it then says is
  outside the diff range goes along. An answer in a conversation is no review.
- *Only words* on the newest commit, and none of those: no code can tell praise from a problem, so they are the user's
  to judge. The ticket quotes them.
- It is judged by what stands now: a dismissed review says nothing, an edited one says what it says now.
- A PR that doesn't go into the default branch never waits for it, so a ticket's small ones land without it. While GitHub doesn't say which branch that is, it waits.

**The seat** (`conductor/outside-review.ts`). `readiness` asks it last, so with the setting, on autopilot and for a
trivial change alike, no merge goes past it. `#merge` reads the setting once more under its lock, and lets go when the
user has named somebody else since. The exact undo of a merge that broke main ("When main breaks") doesn't wait for
it: it brings back code that was there, and main stays broken meanwhile. The review watch acts on it, once iStack's own check has passed the commit:
- *It waits.* The ticket isn't ready, and says for whom and since when (`outside_waits`). After 10 minutes iStack asks
  once, by the comment above or, for a person, by requesting their review; when GitHub doesn't take that, the ticket
  says so. 2 hours after it asked, never before it did, the ticket goes to the user, as it does at once when there are only words:
  "Merge without it" ("Go on without it" while iStack merges nothing by itself) or "Ask it again". Two hours is room
  for services that answer in minutes and limit reviews by the hour, and as long as a turn lasts, so its silence holds
  no other PR for longer.
- *Without it* (`outside_skips`) holds for that commit and iStack's own updates of its branch on top. Everything else
  still holds the PR. No small pull request lands under it: they all have before the big one is opened, and a run afresh has a
  branch and a big one of its own.
- *Asked again*, words the user has had are no answer any more; it has 2 hours anew.
- *It asks for changes.* A `fix` by adapter `outside` takes the place of iStack's pass: the same agent, within the same
  rounds and tries as a finding of iStack's own, then the user, who can have it go on without. The builder's dispute of
  it is the user's to settle, not the group's, so once they have it go on without, one check looks and no group does
  (`inDoubt`, `group.ts`). It isn't counted among what iStack's own reviewers found. Taken back
  before the agent starts, the ticket goes back to review.
- Its words reach the agent as quoted data, and the window as text. iStack's comment on the PR has none of them.

**The setting** (`GET`/`PUT /settings/outside-reviewer`, `review/outside-login.ts`; in every look's settings) is saved
only once GitHub knows the login, as GitHub writes it. Refused, saying why: an unknown one, an organization, the user
themselves (GitHub lets nobody approve their own PR), `github-actions[bot]` (any workflow writes as it, the PR's own
too), and a service's nickname, which someone else may go by. A login that GitHub answers with another one is
refused too: its reviews may carry either.

It is for iStack's own repo only (`outsiderOf`): another repo's PRs wait for nobody, so nothing of one repo reaches
who the user named for the other. A line of its own for another repo can come once the engine works on those.

## Autopilot
While autopilot is on, the user's yes to a merge isn't asked for on the tickets it covers, whatever
merging by itself is set to. The engine does all of a night's work, within the limits below.
- **What it covers** is the tickets approved, running or in review when it was turned on, whose issue is
  open and still reads as the user approved it. The list is written once (`autopilots` and
  `autopilot_tickets`, made when missing, `autopilot-rows.ts`) with each ticket's title, labels and the
  hash of the approved text, and only gets shorter. SQL triggers end a ticket's cover for good when its yes
  is dropped, taken back, needed again or said anew, or its title, labels or text change, or its issue closes: so no
  code path can leave that out, nor an older engine on the same store. A restart or a second engine reads
  the same rows. A pick of another answer to a question of taste is such a new yes. One is on per repo; turning it on again replaces it with a new list, and a user in bed
  stays in bed.
- **Turning it on.** `GET /autopilot` answers an offer: its tickets, one sentence (`says`: which tickets, what
  merges without the user, what still waits), and a `version`, a hash of those tickets as they read.
  `POST /autopilot/on` needs that version, so it is refused (409) once the tickets are others. With it comes
  the button pressed in the window (`bed` or not), or the `words` the user said on a call, which must
  be, part by part, one of a short list of whole phrases that ask for autopilot or say that they're going
  to bed, or a word such as "okay" beside them (`readWords`, `autopilot-words.ts`). "Good night" is only such
  a word: alone it ends a call, and turns nothing on. Words in quote marks are someone else's and match nothing. Anything else in them,
  such as a limit ("only #7"), a later or a question, is asked about again: a yes refused by mistake costs
  one more question, a no taken for a yes costs a merge. The words are kept and shown. An approved ticket nothing would start is queued.
- **Who can reach that.** The two routes are the only code that turns it on. Nothing in a ticket, an issue, a
  pull request or an agent's answer is ever read for it. A worker's sandbox can't reach the engine's port,
  nor can a pull request being tried; a reviewer and iStack's Alfred have no shell; a web page is stopped
  by the Host and JSON checks. What is left is a program the user runs themselves outside any
  sandbox, as their own Claude Code session with the skill's `autopilot.sh` is: the check on the words is
  no lock against one that lies. So the window shows it at once, with the words.
- **What it merges.** `Merges` may merge a PR when the setting is on, or when autopilot covers its ticket and
  the issue on GitHub still reads as it was covered (`coveredAs`); one edited there waits for the user
  (`edited`). Every other rule of merging stays: reviews on, the done check, clashes, the check on the newest
  code, the label, what can't be undone, and a check that is switched off ("Switched-off checks"). The risk
  alone is passed over, and only high risk: a **high-risk** PR merges
  only once the group of fresh agents has passed its very commit (`riskWaits` asks `groupPassed`, "The
  group"). While it hasn't, as when one fresh agent passed it before it was known to be high risk, the PR
  says why and waits: one agent's pass never counts as the group's, and iStack then asks the group by itself.
  A PR whose ticket has no risk label waits for the user, whatever its files are rated.
- **What makes it safe** has to be proven on autopilot too, for medium and high risk alike. A PR whose check took it for less is
  checked again as what it is, once for each commit and risk (`riskStep`), and is the user's after that.
- **Turns** ("One at a time") count only PRs that iStack may merge as things are set (`takesTurns`): while merging
  by itself is off, one that autopilot doesn't cover holds up no covered one. A covered one behind another
  covered one keeps autopilot on for as long as that one has its turn.
- **Whose commit it is.** A PR whose
  newest commit isn't iStack's own (`isOurs`: an agent's run pushed it, or GitHub did as iStack asked it to update
  the branch) waits for the user too, whatever its risk, when only autopilot would let it in (`whyNot`): for low and medium risk
  the setting "Merge by itself" is their yes to that, as before. The claim asks for the cover, whose commit it is, and for high risk the group's pass, again in its own
  transaction, and Turn off waits for the settings lock, so once it has answered no merge starts. Turning
  "Merge by itself" off keeps an autopilot that is on from merging as well.
  The ticket is read from GitHub together with the pull request, as the last thing of a look, so an edit or a close while the
  slower calls ran still counts. What is left is an edit after GitHub answered that and before it has the merge: a few seconds, in which the branch it goes into is compared,
  longer only while something else holds the settings lock. GitHub ties a merge to a commit, never to an issue's text, so that can't be closed.
- **What it did without them** is kept with the merge (`MergeProof.autopilot`, `unasked`): that they didn't okay the
  merge, the plan, or either. The report and the shipped ticket's page say it (`unaskedWords`). Of a plan they say it
  before that too, on the page of a ticket in review or back with the user, and in the report's waiting and ready lists (`builtWords`).
- **Turning it off** answers what goes on all the same (`still`, `stillGoes`): merges GitHub was already asked for, and
  covered tickets that are still being built. The window shows that until it is dismissed; the script prints it.
- **When main breaks** after a merge, autopilot merges nothing more, as any merge ("When main breaks"). It waits
  while iStack undoes that, which it does only while merging by itself is on: autopilot is no yes to an undo.
  Else that is the user's, and its finished work counts as over. A merge of the night is watched to its end
  (`merged`, `autopilot-work.ts`): autopilot stays on until main passed with it or its undo is in, for the 3 hours
  below at most. A ticket whose merge was undone isn't covered any more.
- **What always waits**, autopilot or not, is what the one place that says it does: `alwaysAsks` (below).
- **Plans.** A high-risk ticket's plan doesn't wait for the user while autopilot covers it ("High risk: a plan
  first"), which the offer's sentence says. One that waits already when autopilot is turned on isn't an
  approved ticket, so it isn't covered. A fix of high-risk work goes on by itself while it is covered, within the two tries.
- **It ends** (`AutopilotWatch`, every 2 s) when nothing is left that goes on by itself (`standing`,
  `autopilot-work.ts`), or when the user turns it off. Not left are tickets that are merged or back with
  the user, PRs that wait for them, reviews that are off or paused, a start in the cloud no day's money limit has
  room for, and tickets that only wait for such a one, judged by what the store has now. A covered PR waits
  for the turn of another only while that one isn't held: a held one has no turn, so the next goes in. A ticket
  or PR that waits for one autopilot doesn't cover goes on while iStack works on that one and is to merge
  it (`behind`): merging by itself is on, and it isn't high risk, the user's, or behind such a one. Why a PR is the
  user's is read from the sentence kept with it (`isYours`); `autopilot-work.test.ts` takes each from the
  code that writes it, so one that is reworded fails there. A ticket that hangs
  in review or on GitHub counts for 3 hours since its last run or finished review, so checks that hang, or a
  review that fails again and again, don't keep it on. So does one that waits for a ticket autopilot doesn't cover.
  A ticket whose small pull requests are out counts anew with each that is answered (`onPieces`).
  Waits for tomorrow's money, a covered ticket or a free reviewer don't count, and a review that runs when the time is up may finish. Then the catch-up
  report is made (`night_end`), once: a night whose engine died before that gets it from the next engine.
- **The Mac.** From "going to bed", and never for the switch, the engine runs `caffeinate -i -w <its own
  pid>` (`awake.ts`), so it can't outlive the engine, and stops it by the process id it kept. It runs until
  autopilot ends. While all that is left waits for the next day's money, it runs only from 6 hours before
  midnight. When the watch's own looks go wrong for 3 hours (an unreadable `agents.yaml`), it is stopped
  until one goes right. **A Mac whose lid is closed sleeps all the same**, and so does one with an
  empty battery; the window and the call say the first.
- **On screen** the header says while it is on for which tickets, with "Turn off". The settings hold the
  sentence with the two buttons, "Turn autopilot on" and "I'm going to bed", and each ticket and what
  becomes of it. An offer that changed in the last second takes no yes, nor does anything in the
  second after the window showed it going off, whoever or whatever ended it, and the second press of a double-click never lands on what took a button's place.
  On a call it is `.claude/skills/alfred/autopilot.sh`, which also offers a night in bed, or tickets approved since,
  while it is on. It asks about the repo of the call's folder, and says which that is when there are others.

## Changed tests and checks
- One gate: the test-change guard. What it protects, and a new line that can silence a check, needs the
  user's `tests-approved` label. With it the PR merges by itself if its risk and the rest allow; which
  commit it covers is the guard's to say. A yes to a ticket that names a test still needs the label.
- One thing to see before giving it: `checkLines` (`conductor/check-lines.ts`) is the one function that
  returns the list. For each such file it has every changed line, whole, as it was and as it is (`changes`,
  one per run of lines in the diff, with up to two on each side that didn't change), and `facts`. What
  shows as nothing in a line or as a plain space, or breaks or turns it, is marked (`⟨U+000D⟩`): a carriage
  return would hide live code behind a comment. It never says whether a check is looser: code that
  guessed that missed most real cases and was wrong about most it named.
- The facts are only: the file is gone, was elsewhere before, or is another kind of file; its tests are no
  longer where a runner looks (`isCollected`, `ci/check-files.ts`); a test is gone (its name is written
  nowhere in the PR any more), or fewer tests are there than before; it was Markdown until now; it is a
  link; lint, the types or the duplicate check pass over it; lines that read the same before and after
  changed only in spaces, tabs or line endings; or GitHub doesn't show all that changed: no
  patch of an added or changed file, or fewer lines than it counts. GitHub's list doesn't say what is a
  link: when a file ends as one does, with no line break, the engine asks for the modes at the PR's head.
  A file moved as it was between places the runners look isn't listed; one also changed says where it was.
- `POST /evidence` answers it as `checks`, with `all` (whether iStack could look for every changed file)
  and `says`, what the PR's Test changes says of those files (else all of it), in quotation marks nothing in it can close
  (`quoted`, `review/plain.ts`). The window shows it under "What the test-change guard asks about" on a finished
  ticket (`app/src/window/core-checks.ts`, `looks/see-parts.ts`): over 12 lines of a file fold, with the
  count. It says which commit they are of, that the label covers the newest one, and links to all the PR
  changes. While the label is waited for it is never empty: it says that test files only moved (`moved`),
  or that GitHub doesn't show what the guard found. Neither it nor the report calls a file a test or a check
  that is neither (`other`), such as new code no check reads: they say what the guard asks about. The report has the facts and the count in `notes`.
- No fix starts by itself of a PR that waits for the label, unless it only changes tests its ticket names,
  and GitHub shows all it changes in them.
- Known limits: a check whose logic changed in a file the guard doesn't protect; and a table with fewer
  rows is seen only as its lines.

## Switched-off checks
- While merging by itself is on, or autopilot is and merges, `switched-off.ts` says whether the checks are on, by what GitHub says
  right before each merge and each update of a branch, else every 5 minutes. While one is off or can't be read it is asked once a
  minute, and nothing is asked for each waiting PR, however many there are. The undo of a merge that
  broke main waits for it too (`#offFirst`, `undo.ts`), and is still made and opened. Whatever else holds
  that undo, or keeps main from passing, comes after it, since with CI off no check ever starts.
- Off is: `check` or `test-guard` not required on the default branch from GitHub Actions (its app's id, or
  anyone's status would do), by neither its rulesets nor its older protection; `ci.yml`, one of the guard's
  two workflows or `new-tests.yml` disabled or gone; or a required check with no result
  on the last three branches' newest commits pushed over an hour ago, whose runs have ended (one or two
  when there are no more), nor on the last five pushed since. A skipped check is no result, though GitHub
  takes it for a pass. Any other workflow may be off.
- Then nothing merges by itself until GitHub says it is on again. iStack only reads: only the user
  switches a check back on. `checks_off` keeps one row per repo, with when each was first noticed.
- What can't be read holds every merge too, but is said to be unread, not off. Each check that is off is
  kept with the read that found it (`part`): only that one takes it back, once GitHub answers it.
- The board has it as `checks_off`, while iStack merges by itself, by the setting or on autopilot, and nothing else holds all merging:
  nobody asks GitHub otherwise. The window goes by the board alone, never by its own copy of the setting.
  It tells it in its notice and beside "Merge by itself", and the
  report as why a PR isn't merged, after the PR's own reason. Both say that the user can still merge on
  GitHub; one the user merges anyway keeps its own pick. A broken main comes before it in the notice, as then its words say what
  its undo waits for.
- Known limits: a check whose job was emptied but still reports passes here (that change needs the label),
  and one that stopped reporting shows only after new pull requests.

- **On GitHub's free plan** a private repo can't require a check: asked for its rules, GitHub answers "Upgrade to GitHub Pro" (seen on 2026-12-27).
  By the user's word of that day iStack's own check is enough there: only the question whether GitHub requires both falls away (`rulesOn`). `doneCheck` still
  asks for a green `check` and the guard's word on the very commit that is merged, and a workflow that is disabled or no longer reports still holds
  everything. Any other refusal is unread, as above. What is lost: GitHub doesn't stop the user from merging red work by hand.

## When checks never come
A pull request may wait for something GitHub will never bring, as in a repo that isn't all set up. Each such wait has an end, where the
ticket is the user's with the reason. `ciEnd` (`review/ci-end.ts`) says when CI on a commit brings nothing more by itself:
- **No CI started,** an hour after anything last happened on the PR ("GitHub started no CI on it"), but for one that
  clashes: GitHub runs none on that.
- **GitHub ended its jobs before their first step,** as when the account has no minutes left: at once ("GitHub didn't start its checks", with
  the run's link). A failed job with no steps says nothing of the code (`neverRan`, `ci/broke-main.ts`), and so nor does
  `check` when that failed only for one. `readCi` calls it `unstarted`, not red: no fix run is paid for, a small pull request gets no
  no, and main isn't called broken for it.
- **CI has been over for an hour,** cancelled, or with a result.
Before a review, `NoChecks` (`conductor/no-checks.ts`, every 5 minutes, reviews on or off) acts on the ones with no result. After one that
passed, `leftToUser` counts a missing guard, proof comment or CI as the user's from then on. A check that failed stays
as it was: it may be run again. The user runs the checks again on GitHub, then asks for another review.

## When main breaks
- `Undos` (`conductor/undo.ts`) watches what each merge the engine made does to the default branch. The
  merge and its row in `main_watches` are written in one transaction, so none is missed; one the user made
  has no row and is never touched. It looks and records whatever the settings are. What it does on GitHub
  needs merging by itself to be on, asked under the settings lock; reviews may be off or paused, since an
  undo rests on none. While merging is off the window says what to do instead of promising an undo.
- The checks (`checksOn`, `ci/broke-main.ts`, which the test-change guard uses too) are the ones the branch's rules require, read from the Actions
  runs that `push` started on that commit: GitHub also hangs other PRs' `workflow_run` jobs on the branch's
  newest commit, so a check of the right name there proves nothing. A required check that never runs on the
  branch itself, as `test-guard` doesn't on `main`, isn't judged there. Checks other systems post as commit
  statuses aren't read either.
- Where the branch requires none (or GitHub says a private repo's plan has no rules), `check` is judged by itself, so
  a merge that broke the branch is still noticed. In iStack's own repo the window goes on to ask for the checks to be required again;
  in another it doesn't, as its plan may not let it.
- `check` in `ci.yml` only gathers other jobs, and GitHub calls it a failure too when one of those was
  cancelled, ran out of time or was never started. So a failed required check counts as what it stands for (`counting`): red
  only if no other job of its run was cut short, or one really failed.
- Only `success` counts as passed: a skipped or neutral check is unknown, as a cancelled one is.
- A merge is blamed (`blame`, there too) only if a required check failed on its commit and all passed on its first parent. Red
  before it too, cancelled, out of time, skipped, never run, or GitHub not answering: it says which, blames
  nothing and undoes nothing. Nor is it blamed when its files are those of its PR's head, on which the same
  checks had passed: then the check is what changed its mind, so others are held and the user is told to run
  it again. A merge whose checks give no answer is given up on only by a look made more than a day after
  it that GitHub answered, never because the Mac slept that long. When no check started on the commit before
  it within 10 minutes (a `[skip ci]` push), or they didn't finish in a day, nobody is blamed either.
  - Known limit: where others' work went in between, the files differ from the PR's, and one flaky failure
    can't be told from a real break. That undoes good work, whose ticket then goes back to its agent.
- An undo is made, made again and merged only while main has failed ever since the merge (`everSince`, there
  too): the required checks failed on each of the branch's own commits from the merge to the newest, both
  included, read from GitHub at every look. If they passed on one, something newer is at fault: the merge
  stays, its undo is closed, its ticket stays merged, and other merges stay held. That can be the merge
  itself, its checks run again, or a repair whose checks ended once more had been pushed. A commit whose checks were cut short, still run or never
  ran shows neither, and so do more than 10 commits: the undo waits, and the window says which.
  - Known limit: a merge whose check failed for no reason of its own, with the change that really broke main as
    the very next commit, looks just the same: every commit since failed.
- `red` on a row holds every other merge (`mainHolds`, asked inside `claim`'s transaction), blamed or not,
  from the moment the merge's checks failed until the branch's newest commit passes, or those checks are run
  again before anyone was blamed. Merges made in
  the minutes before that aren't held back: each is judged by itself. A merge nobody could look at for
  10 minutes (`seen_at`: the Mac slept, or no network) holds the others too, until a look got an answer.
- `stuck` on a red row says why the newest commit can't pass by itself, and what ends that: its check was cut
  short, none started within 10 minutes, or GitHub requires none any more.
- The undo is made in the engine's mirror (`undo-git.ts`): `git revert -m 1` on the newest commit in a
  throwaway repo, as one commit, scanned like a run's push, on `istack/undo-<pr>`. That is the only branch
  it pushes, never by force: once the default branch moves on, the next undo is made on top of the last.
  A push waits its turn on the mirror first and only then asks, under the settings lock, whether it still may.
  Nothing is made while the newest commit is still being checked, for it may be the repair.
- It is exact (`isExactUndo` in `ci/exact-undo.ts`, the guard's rule too) when every file the merge touched
  is on the newest commit just as the merge left it, and the undo gives each back just as it was before,
  modes included, and changes nothing else. So a file anyone changed since, wherever in it, makes it wait
  for the user: git can put a change back in another block that looks the same. It is read from git's
  objects, never from the PR. Before each merge the engine asks again: the PR's head is the commit it made,
  that starts from the newest commit, it is exact, its own required checks passed, and GitHub says `CLEAN`
  or `HAS_HOOKS`, and no check is switched off ("Switched-off checks"). The merge is claimed and asked for under the settings lock, with `--match-head-commit`,
  like any other. What is left is a push to the default branch in the second between that and the merge:
  GitHub merges the two then, and the engine doesn't look at that mix before it is in.
- Not exact, clashing, bringing back what looks like a secret, with someone's commits on its branch, a draft,
  or failing its own checks: it waits for the user, and the window says which and the one thing to do. So
  does one that changes anything in `.github/`, until the guard says the user approved it.
- `test-guard` passes an exact undo without the label (Features, "Test-change guard"). While it doesn't, as
  before that rule is on the default branch, the undo waits, and the window asks for just that label, by the
  undo's number. The engine reads that status and does nothing about it.
- A refused secret and a git that fails on this Mac (`GitFailed`) are told as what they are, not as GitHub's
  doing, and tried again every 5 minutes.
- The ticket: once GitHub shows the undo merged, by whoever, its issue is opened again and `nextTry` sends
  it to its agent, with what the checks printed (quoted, as untrusted), the undo and the merge's commit in
  the brief (`undoneFor`). The merge counts as a failed try. A second merge of the same ticket that breaks
  the branch is undone too, but then the ticket goes to the user, with `needs-user`. The plan they okayed
  and the answers they picked go with it ("High risk: a plan first", "Questions of taste").
- One undo per merge, whatever stops or runs beside it: a row moves on only from the state it was read in,
  the undo's commit is noted before it is pushed, its branch's name goes by the merged PR, GitHub allows
  one open PR per branch, and what became of the PR is read from GitHub, never assumed. A PR the user
  closed isn't opened again, but goes on if they open it.
- It stands down once the newest commit passes without the undo, and closes its own PR with a word on why,
  unless someone added to its branch. If the merge's changes are out (`isOut`, asked of git), however that
  came, its ticket goes back as after an undo. If main was repaired with them in, the ticket stays merged and
  the merge isn't looked at again: a closed undo the user then opens and merges themselves leaves it so.
  While merging is off nothing is closed; the undo is closed at a look once it is on (`leftOver`).
- An undo is no merge of a ticket, so it has no row, and an undo is never undone. If the branch still fails
  after it, that is said, everything stays held, and the user looks at it.
- `Board.main` is what the window says of it, above everything but failures and a pause; left out when
  there is nothing to say. The catch-up report opens with the same words (`mainStands`, `undo-words.ts`), is
  never empty while main is broken, and doesn't list a merge being undone as merged. Only when the user has to
  act does it wait for them, before all else (`for: "main"`, made in `forYou`), with the undo as its PR.

## What always asks the user
- Deleting data, deploys, force-pushing a shared branch, messages to other people, and changes to
  existing tests wait for the user whatever the switches say (`docs/plans/istack-plus-pstack.md`, Layer 6).
- One function decides it for a finished PR: `alwaysAsks` (`conductor/pr-waits.ts`), by the test guard's
  rule, `cantBeUndone`, and whether GitHub shows all the PR changes (`leftOut`): what it doesn't show
  waits too, as nobody can tell what it does. Merging by itself asks it through `readiness`, and fixing by
  itself through `prWaits`, which lets a fix go on when all it changes of the guarded files are tests its
  ticket names. The merge of those still waits for the label.
- Risk is apart from it. Autopilot passes over the risk alone (`riskWaits`, `group.ts`), inside `readiness`,
  once `groupPassed` says the group passed that commit ("The group"), and never a PR whose `always` isn't null.
- The undo of a merge that broke `main` isn't asked it: it only gives back what stood before a merge that
  was ("When main breaks"), and the guard passes it only when it is exact.
- The ticket, the PR's description and the finished change can each mark a PR, and none can take that back.
  The user can, by merging it.
- While it runs, a worker can't do them. Its sandbox reaches only the npm registry and writes only its own
  folders, and it has no login but Claude's; `git push`, `gh`, `curl` and `pnpm publish` are denied before
  that. The engine pushes for it, never forced, to the run's own branch alone. Proof:
  `docs/proof/always-asks/`. "Known gap" under "Runs" says what is left.
- What it hands in messages nobody either: a mention in its PR's title or body (`public-text.ts`) or in a
  commit's message (`commit-words.ts`, which makes that commit again, the same but for those words) has a
  zero-width space after its `@`.
- Nor does it close another ticket: closing words are taken out of its commit messages and its PR's title, so
  "fixes #31" is "#31" there. Its own ticket is closed by the PR's text alone.
- The brief (`forTheUser`, `brief.ts`) has the agent finish the rest and leave that part in `drafts.md` as
  `## Needs your yes: <what>`, with its criterion
  `Inconclusive: it waits for the user's yes` in the PR. A review has such a criterion unproven, whatever the
  reviewer calls it, and a finding about it starts no fix (`forYes`, `review/port.ts`). Work that is itself such an act
  is built, never run, and marked one-way in the PR. Alfred makes a draft of that part as of any problem an
  agent lists (`problems/`), never called the same as its own ticket (`needsYes`), and it is filed on the
  user's yes. Only a ticket of which nothing stands without that part is one the agent says can't be done.

## The main page
Every look shows one page with four parts, in this order in the markup too, each a named region: Needs
you, Working, Finished work to try (Ready to try, then Shipped) and, while a call has saved something,
Tickets forming, from your calls and your agents. A look only places and draws them (`looks/group-parts.ts`,
`looks/call-parts.ts`).

- **One list.** Needs you is the catch-up report's `waiting`: `forYou` (`catch-up.ts`) makes both, so
  what is in it, its order (`byUrgency`), its picks and why it didn't go on by itself can't differ. A
  ticket that goes on by itself is Working, however its last try went. `GET /conductor/board` sends the
  list as `waiting`, and what passed and iStack goes on with as `ready` (`conductor/page.ts`,
  `readPage`). While merging by itself is off, a finished ticket waits for the user, so it is in Needs
  you and Ready to try holds only what iStack merges next. `core-order.ts` puts each ticket in its part
  and ranks nothing.
- **What else needs the user.** A finished PR stays theirs while it is open, whatever GitHub shows of it
  later (`finished`). So is work held up until they act (`heldUp`), first of all a PR with a clash that is
  theirs to settle (`clash`, which `clashFor` alone decides, before a label is asked for): conflicts that no
  agent settles, as reviews are off or paused or it goes into another branch than the default one ("Update its
  branch on GitHub"), or an older PR nobody works on any more ("Close or merge #105 first", with a button to
  that one: `CatchUpWaiting.first`). Conflicts its agent settles are Ready to try, saying so and what they wait
  for (`clashOf`). Then a PR
  whose review passed with something nothing will prove by itself (`unproven`, `unprovenOf`: a criterion,
  a failed CI run; not while CI may still pass, and a missing proof comment alone doesn't count), and a run
  in the cloud whose most dollars are over the whole daily limit (`limit`, with a button to the settings).
  One that is paused, or only waits for room or for tomorrow, is Working. When Ready to try is
  empty but finished work waits under Needs you, it says so (`Group.elsewhere`).
- **A broken main.** When only the user can end it, the merged ticket it is about moves from Shipped to
  Needs you (`waitsOf`, `core-order.ts`), and says what `Board.main` does. A ticket that is back at work
  stays in its own part: then only the notice above says it.
- **GitHub.** The page is read every second, so it never waits for GitHub: `live-reads.ts` keeps what
  GitHub last showed of each finished PR, and a report's own read counts too. It counts until the ticket
  changes, and is asked for again after 10 minutes, after a check of GitHub's tickets (the five oldest,
  since each takes about ten calls), and after one minute for a PR that waits for the label (longer when
  more than two do). One that hasn't been read yet has no pick: "iStack is checking on GitHub".
- **Whose words.** What an agent or a reviewer said is named and quoted wherever it stands (`ownWords`
  in `last-try.ts`, `quoted` in `core-names.ts`), and its own curly quotes are made plain, so only iStack
  closes them.
- **One button.** The open ticket says the pick and why, and the button for it stands out (`pressFor`
  in `catch-up-picks.ts`, `pressed` in `core-stand.ts`): in its place, or first when the ticket had
  none. None does for "Leave it" and "Don't merge it yet". Finished work with that last pick says "It isn't ready
  to merge." in the report, and one next step (`notReady`), in place of asking the user to try and merge it. For Alfred's corrected ticket (`draft`)
  it is the button to his draft, where that already stands. A run whose PR holds something like a secret
  failed, so its ticket has no `pr`: what waits names that PR (`secretPr`), and the button opens it. A
  new pick that a ticket's first button isn't the way to needs a line in `PRESS`.
- **It holds still.** While the user is at the window (moved, scrolled, typed or pressed in the last
  minute), cards keep their places and a new one goes last in its part (`takeOrder`). The engine's order
  comes back a minute after, or at once when they do something to a ticket.
- **Every part shows who is in it.** A part with tickets shows at least one, during a call too
  (`onlyCounted` in `e2e/checks.ts`). Midnight has one list for all of them, so the first ticket of
  Working and of the finished work stays in sight under its heading until the list gets there (`.kept`).
  An open call there is as tall as its words, up to what leaves room for those (`--call`, set by `fitCall`
  in `core-focus.ts`; it stays as it is while the user is in it).
- **Large text.** The looks are laid out for 1100 by 720, in `var(--vh)` and `var(--vw)`, never `vh` and
  `vw`. With the text zoomed fewer pixels than that fit, and the page scrolls (`base.css`).

## Review time and approvals
What the user reads before their yes, how long they look at it, and what became of what they approved. It
measures iStack, not them, so no page shows the time while it is read.

- **One read.** A finished ticket that waits for the user, or for iStack to merge it, has its page in this
  order in every look (`readingOrder`, `looks/review-parts.ts`): why it needs the user (`because`: what the
  done check flags and why iStack didn't merge it), in sight without a scroll, what was done, how to try it, the
  definition of done with how iStack checked each line, the proof they wanted, what a group of fresh agents came to (`checkers`), the
  risky parts, then the rest, with the advice and the buttons under it all and never scrolled away. A part's
  key in `FIRST` there puts it among the first in every look. Any other ticket keeps its own order
  (`TicketView.review` is null).
- **The risky parts** are the rest, and don't repeat that: what can't be undone, the risk (`risky` on a
  waiting entry, `conductor/risky.ts`), the existing tests its ticket says it changes, and what the
  test-change guard asks about, line by line ("Changed tests and checks" above). While GitHub hasn't been
  read, it says that there may be more.
- **The timer** (`core-looking.ts`). A visit starts when the page comes up with the window in front
  (`app/src/present.ts`: focused, shown, screen not locked) and no panel over it. It counts up to the user's last
  touch of the window: a pointer that moves, a scroll, a key, a press. More than two minutes without one, or a
  computer that slept, doesn't count. Leaving ends the visit; coming back is another.
- The window tells the engine each second how long the visit is by now (`POST conductorLooked`), and the
  store keeps the longest it was told (`looks`), so a retry or a restart changes nothing. Up to a second is
  lost when the app is killed.
- Once the user has answered (the PR merged, was closed, or gave way to another), `ReviewMinutes` adds the
  PR's visits up and writes its attempt's line once more, with `review_minutes`. Minutes that are there stay:
  `pnpm ledger record --review-minutes` wins.
- **Approved** is a ticket that merged on the user's word: iStack made no merge of it, or made it after they
  looked at a page that waited for their label. It goes by ticket: every visit since the ticket's last yes
  counts, on whichever PR.
- **Undone**: the ledger or the watch of main says so, or a commit titled Revert names it, its commit or
  changed its lines.
- **Fixed**, within 30 days: a new ticket names it or its PR, or a fix does or changed its lines. A fix is a
  `bugfix` ticket's PR, or a commit whose title starts with "fix", "hotfix" or "revert". Any later change to
  the same lines would be too much: in this repo, that is 59 of 74 merged PRs, as later work builds on
  earlier.
- `history.ts` reads the default branch from the engine's mirror (`git log -p` along the first parents) and
  keeps who last wrote each line. It never fetches. Without it, the count is of what the store and the
  ledger know, and the results say so.
- The results have both numbers in one line, for the window of time asked for (`Results.approvals`), in place
  of the ledger's bare minutes; with no approval in it, those stay.
- **What it misses.** Time: reading the PR on GitHub, and what is read after the last touch; a yes given
  without opening the page has no time. The count: a fix that isn't called one and names nothing; what the
  mirror hasn't fetched since the last run; a PR whose commit doesn't carry its number (a rebase merge);
  a change to files other than those it touched; anything after 30 days. A label given without ever opening
  the ticket isn't counted as an approval. And it counts too much when a new ticket names an old one only to
  build on it.

## Catch-up report
- It opens with what waits on the user, most urgent first (`byUrgency`): a broken main, then paused
  reviews, which hold up the rest; finished PRs; what stopped or is held up; another try or a fix; a
  first yes; what they sent back. Of two
  alike the riskier, then the longest waiting. Each says what it is, one recommended pick and why
  (`CatchUpPick`), its risk, all the user can do, and its links. Then what changed: merged by iStack,
  by the user, ready to try, stuck, sent back, being worked on, and the cost. This order, and the rule
  that an unknown is said to be one, follow Lauren Tan's `ketchup` skill (pstack 0.15.51, MIT):
  https://github.com/cursor/plugins/tree/main/pstack/skills/ketchup
- The pick is plain rules over facts the engine has (`catch-up-picks.ts`), each naming its fact. With
  no good basis `pick` is null and `why` says so: a PR GitHub couldn't be read for, a high-risk first
  yes, changed tests, a reason no rule knows. A finished PR goes by its real risk and by whether it can
  be undone (`Readiness`): one that can't is never "Merge it.", a high-risk one is to be tried first, and
  one that waits for the user for any reason but those two gets no pick. One that waits for a PR opened
  first names that one as the one to merge only when its own pick is to merge it. One held only because
  not all of it is proven came back to the user as a `block`: it is to be looked at first, with its real
  risk and whether it can be undone, and its reason is iStack's own line, with the reviewer's summary
  apart (`blockedWords`, by the stored review; a fixed sentence when the two can't be told apart). An approved ticket held by another is
  being worked on, with what it waits for; one that can never start as written is with the user, to have its
  issue corrected. `STOPPED` matches reasons as `route.ts`, `verdict.ts`
  and the rest write them: a new reason there needs a rule here, or it gets no pick.
- After a run with no PR the pick goes by what ended it (`causeOf` in `last-try.ts`, beside the words for
  each reason) and by what is saved of its work, never by the outcome alone: a plan limit waits for its
  reset, a crash is just tried again, a cloud run past its limits with nothing saved is to be made smaller, a
  secret on its PR is to be seen to first, and a ticket its agent says can't be done is to be answered on
  the ticket. Its `why` also says why no next try started by itself (`yes_again`). A reason not known there still
  gets a pick: a failure of its own when the engine calls it `failed`, else something that cut it short.
- Each ticket is in one list, once (`place`): shipped; else what waits; else `ready` (it passed, and
  iStack merges it next, or by itself once a clash, GitHub still working it out or a refused merge is over); else its last setback since, a failed run (`stuck`) or a `fix` verdict
  (`sent_back`), with where it is now; else `working`. So a ticket that failed and waits for another
  yes is only in `waiting`, one whose next try or last look starts by itself is only in `stuck` or
  `sent_back`, which says so, and one that failed twice is one entry.
- What a last look found is the agent's words too, so it is in `said`, never in `why`.
- A high-risk ticket whose plan is ready is in `waiting`, with words of its own: the yes is to that plan. iStack
  has no pick for it, as the risk is the user's to weigh.
- A question of taste is on its ticket's one entry (`taste`), wherever that is, as its agent's own words, and
  puts it in `waiting` only when an answer the user picked needs their yes or couldn't be made. One the user
  has picked another answer to is left out, also when they do so after the report was made.
- An agent's own reason (`said`) is the first sentences of its final message in the run's log, which
  `SAID_ALL` closes there, so no line the engine writes later is taken for the agent's; or what it said is
  wrong with its ticket. Paths are hidden before either is cut short. The
  board's sentence for the failure stands beside it. What a reviewer said of a PR it sent back or
  blocked is apart too (`reviewer_said`), so neither ever speaks as iStack.
- Dollars are split by what they are (`PaidBy`): a run's by its agent's `cost_kind:` in `agents.yaml`
  (`plan_share` is plan usage, `real_money` a charge, anything else unknown), Claude's reviews as plan
  usage, another reviewer's as unknown. The total is what has been spent in all less what had been at
  the last seen report; the split is each payer's own difference (`Basis.payers`), so a changed
  `cost_kind` or settings that can't be read never count old spending again. After a seen report from
  before the split, that once is all unknown.
- `catchUp(source, reason)` makes and keeps one with no window or server: the engine's `Runner` has all
  a `source` needs but the repo. A night's run is to call it with `night_end`, which HTTP refuses.
- In the window it is "What you missed", behind its own button in the bar. Opening it shows an unread
  report that has news, else asks for a new one; "Make a new one" asks again. After "Show ticket" the
  same report is still there on the way back, for 5 minutes and until the user acts on a ticket. A
  report never changes, so what waited in it is checked against the board: a ticket that has moved on
  says where to. An unread one may be from as the app quit, before all of a night, so opening it asks
  first whether it is `behind` (`GET /catch-up`), and has a new one made if so: something happened, the
  board has a ticket elsewhere or another reason not to merge it (`stands`), it was made without GitHub
  or the settings, or it is over 10 minutes old, as only a new one asks GitHub. A report on show is
  marked as seen, once. The window reads the last one at its start and after the panel's own actions,
  and never polls for it; an unread one with news gives the button a "New" mark and is offered by the
  notice, after any problem.
- As the app quits (`session-end.ts`, on Electron's `before-quit`, so whichever way it came about) with
  merging by itself on, it asks for a `session_end` report once, hides the window and holds the quit
  back until the answer, an error or 6 s. Off, a quit asks for nothing and waits for nothing. It goes
  by what the engine last told the window, since a quit can't wait to ask. A second quit waits with the
  first. From then on no report is marked as seen (`leaving`): one that still reaches the hidden window
  is offered at the next open. A shutdown or logout (`powerMonitor`) is never held up: the engine is
  asked, and nobody waits.
- `POST /catch-up {reason?}` makes one (`CatchUp` in `api.ts`): `requested`, or `session_end` when the
  app quits. No PR ever makes one, and no model is asked. `GET /catch-up` answers the last one, and
  `POST /catch-up/seen {id}` notes that the user has seen it.
- It covers the time since the last report the user has *seen*: an unread one's news is told again. A
  `session_end` or `night_end` report doesn't replace an unread one when nothing has happened since
  that was made (no ticket moved or stands elsewhere, no run ended, reviews didn't pause and nothing was
  spent) and the new one, if GitHub could be read, asks the same of the user. A PR that becomes finished
  is news though its ticket doesn't move.
- What happened comes from `moves` (migration 8: every change of a ticket's state, written by
  `setState`; a ticket from before has one, to the state it was in) and the attempts that ended. A
  merge is iStack's when `merges` has what it went by, kept from the moment it merged. The dollars are
  what the repo's runs and reviews came to in all, less what they had when the last seen one was made.
  It gives today's spend beside the daily money limit, and no limit while that is off.
- Where things stand is the board's, with `readiness` run now on each reviewed PR (one at a time, 30 s
  in all, 5 s at a session's end). A kept report has a `format`; one of another is told again, not
  read. What wasn't read in time is told as of iStack's last look, from the review's notes and the
  `merges` row, and `stale` says so. It is made without `agents.yaml` too.
- While reviews are paused, a PR that needs one waits for the user (`for: "resume"`).
- All its text goes through `scrub`: nothing shaped like a secret, nor this Mac's home folder. What iStack
  or a run said also goes through `told`: no local path, raw gh error, or agent or model id. A failed
  run's reason is the board's sentence (`plainWhy`); only one the engine doesn't write itself, such as
  another adapter's, is told in its own words, and not if it holds a failed command or a denied action. Text from
  GitHub, such as a title, keeps its paths: it is public. The routes' errors are plain too (`plainly`).

## Alfred
- In a terminal he is the `/alfred` skill; in the app, `Alfred` (`engine/src/alfred/alfred.ts`), by
  the same files in `.claude/skills/alfred/`. `prompt.ts` holds only what differs in the app.
- Both let the user finish, reframe each job, then grill until none of the user's choices is open: one
  question at a time in voice mode, a checklist when they type (`SKILL.md`, adapted from two MIT skills
  credited there). Five kinds of job skip the grilling, never the user's go. In the app a checklist is
  one question's text, with 2 to 4 choices. `kind` says how they are answered: `tick_all`, his default,
  when more than one could be true (checkboxes, his `recommended` ones marked and never ticked), or
  `pick_one` when they exclude each other (buttons that answer all of it). The reframe opens the first
  question's text, so it shares that text's cap (`CAPS.question`). A change to drafts or to a filed
  ticket gets no reframe, only the questions it opens.
- In a terminal, unfinished drafts and their open questions (`open.md`) wait in `.alfred/drafts/`, and the
  next session opens by reading them. In the app the request itself waits in the store.
- Each ticket takes its own yes. In a terminal `file-drafts.sh --file --only <NN> --start "<words>"` files the one that has
  it, in the repo of the folder it runs in, and has iStack start it (Calls, "A yes starts the work"). So with another repo in the settings, on or off, its dry run asks
  GitHub which repo that is and who can read it, and it files nothing unless `--to` names that one. In the window
  File it counts a yes per draft (`yesFor` in `alfred-view.ts`) and only the last one sends `POST /alfred/file`, so until then any draft can still be changed, which starts the count again.
- One request at a time per repo: `thinking` to `asking` or `drafted`, to `filing`, to `filed`, or
  `cancelled` or `failed`. Each write is one store transaction that gives the request a new piece of
  work (`work`, an id) and answers at once; the work changes the request only while it still has that
  id. So of two presses, or two engines, one gets it, and a late answer to a cancelled request is
  dropped. While he changes drafts they stay in the answer, with a null `version`.
- A `failed` request can be carried on: `POST /alfred/send` with its id starts a new request (new id,
  so new limits) with its messages and the ticket it changes, which must still be `needs_user`.
  Without an id the words start an unrelated one. It can also be cancelled.
- Cancel while he changes drafts stops only that: the drafts are back, and what was said after them
  (`drafted` counts the messages up to them) is dropped. His stopped run keeps its whole charge
  (Limits, below), so the request may have no dollars left for another change, but can be filed. A
  second cancel ends it. A stopped change is charged all its request had left, so the drafts go on
  under a new id with new limits. The window's Cancel says `changing` when it means only the change,
  so one that arrives after he is done loses no drafts.
- Tables `alfred_requests` (the conversation, drafts and what is filed, as JSON) and `alfred_runs`
  (each run of claude and its dollars) are made when missing as the store opens, and are not numbered
  migrations: they only add, and an engine without Alfred still opens the store.
- He runs as the reviewer does (`askClaude`, `reviewArgs`: Read, Glob and Grep only; same settings
  and denials), with `ANSWER_SCHEMA`, from an empty folder, with a copy of the default branch
  (`copyBranch`) added; the environment is the worker's allowlist (`workerEnv`). The conversation,
  his drafts and an issue's text go on stdin as JSON. Each message is a new claude process with no
  session: resuming one keeps transcripts under `~/.claude` and counts its cost from the start.
- His words show while he writes them (`AlfredState.speaking`, `speaking.ts`): `askClaude` with `heard`
  has claude stream, and the window shows the one line he says before he reads, then his question or
  `say`. Never a draft: the answer is read only from its start up to those. The word being written is
  held back and the secret scan runs over the rest each time, so no part of a token shows. They are
  only in this engine's memory, by the piece of work, so they go with it: cancel, failure, a second
  try, a restart. The window marks the talk `aria-busy` meanwhile, so a screen reader reads the end.
- While his question waits, his temp folder keeps the repo's files (`copy` in the row: their commit),
  so the next answer doesn't fetch them again unless the default branch moved (`tipOf`). They go when
  he drafts, fails or is cancelled, when the engine stops, after half an hour, or at the next
  engine's start.
- Limits (`LIMITS`): 10 minutes of his work over the whole request, questions and changes
  included, and no dollars but the day's. Once half is used (`ASKING_SHARE`) and there are no drafts yet, the brief tells
  him to draft with stated assumptions instead of asking. A question about drafts that leaves under
  `LEAST_MS` to answer it gives the drafts back (`drafted`, with the limit as its error), so they can
  be filed. A run counts as it goes, and at what was last seen when it is killed. At the daily money
  limit, while that is on, a request is refused (409) and his fresh reader (below) isn't asked; an answer
  he is at goes on to its end. He has no ledger row.
- His answer: schema, then `readAnswer` (one question or drafts; choices by voice mode; plain text
  with no invisible characters and none of this Mac's paths; the secret scan; the sections the window
  shows), then a dry run of `file-drafts.sh`, which checks labels and sections. A failure goes back to
  him once. Risk is only what the ticket states: tickets list no files, so the script says it is checked
  against the files the finished change touches.
- One fresh reader (`reader.ts`) reads a request's first drafts: a claude of its own, run as he is, that
  gets only the drafts, the repo and `readiness-checklist.md`, for at most 3 minutes. What it finds goes back to him once: he puts it right, or asks the user while the
  drafts wait in the row. Drafts are never lost to it: when it can't run, or he can't answer it, the user
  gets them as he wrote them, and his words say so. Later changes aren't read again.
- Filing (`filing.ts`) runs only from `POST /alfred/file`, for the version (a hash of the drafts) the
  user saw. New tickets go through `file-drafts.sh`, copied to a private temp folder: `GH_REPO` names
  the repo and `filed.txt` what is filed already. Each body ends with an HTML comment naming the
  request and the draft. After a failure, before each further try and when a request that was filed is
  cancelled, the user's own newest 200 issues are searched for those marks, so one that GitHub made
  without its number coming back is shown and isn't made again (nor its drafts changed: that would
  make a second one). What was filed is routed even when the rest failed.
- The script gets every draft as drafted, never GitHub's text, so what the user made of a filed issue
  can't fail its checks. To link `#T<NN>` references it reads the issue's text just before writing it.
- A change to a `needs_user` ticket is written by `gh issue edit` (title, body, labels) only while the
  issue's title, body and `type:`, `risk:`, `size:` and `complexity:` labels are what he read. A label
  changes only when the draft changes its section or its type, or it is missing, so one the user set by hand
  stays; he is told when a label and the text differ. GitHub has no conditional edit, so an edit in the second
  between that check and the write is kept only in the issue's history on GitHub. Then the ticket is
  requeued.
- What is filed is read back by number, so it doesn't wait for a list to show it, and routed; one
  that is closed or deleted by then is skipped.
- Stops: cancel, the limits and the engine's stop abort one signal, which kills the process group of
  claude, the script or git, and `gh`.
- After an engine is killed: the request keeps its last process's pid and start time (`stopLeft`) and
  its temp folder's path, noted before the folder is made. An engine that finds the owner gone, at its
  start and at each call about Alfred, stops that process and any with the folder's name in its
  arguments (claude, git, the script), removes the folder (`leftovers.ts`) and settles the request:
  `failed`, or `drafted` when it has drafts.
- Errors shown are fixed sentences (`words.ts`), a 500's included; a tool's own output goes only to the engine's log.
- The packaged app: his rules are inside `app.asar`, where only the engine's `node:fs` can read. The
  rules go in the system prompt as text, and the script is written out before bash runs it. A new
  rules file goes in `RULE_FILES` and in electron-builder's `files`.

### Corrections
A mistake the user corrects is kept, and the second of its kind is offered as a check
(`engine/src/alfred/mistakes.ts`). All of it only in a repo whose default branch has `docs/mistakes.md`.
- A correction is what the user says as they send a ticket back or change his drafts, or "log this". He
  answers with `mistakes` beside the drafts: the request's whole list each time, in his own public words,
  which replaces the one before. So the user can have a row reworded or taken out, and the same correction
  twice is one row. There is no other plan to change yet (no plan approval).
- One correction costs the user nothing more: once its request is filed it is kept in the store
  (`corrections`, `correction-rows.ts`) and waits there. Alfred compares later ones with it, and workers on
  its files are told of it, beside the rows of the file. It never goes in the ticket it came with, as every
  PR that added a row at the end of the file would clash with the others. The user drops one by telling him
  (`drop`).
- All that wait go in one low-risk docs ticket when the user says "log this" (`log`; with drafts, right
  after these are filed, the newest first in line), or when ten new ones wait (`MOST_ROWS`, which is also
  the most of one ticket and of one answer). Its draft is the engine's own, made anew from the list, never his text; what the user takes
  out of the list is dropped, and with an empty list the request ends. Cancel leaves them waiting: unasked,
  iStack offers only rows it hasn't offered before (`offered`), once there are ten of those.
- A kind of mistake the final check found on two tickets gets the same ticket (`found-twice.ts`), offered after the user's
  next request is filed and asked about once per kind (`kinds_asked`), whatever they say. Only a serious problem that a fresh agent showed by running the change
  counts, not one the builder disputed (a dispute that is lost has it found again), then or in a later review of the ticket, a dodge, a planted one or iStack's own words. The kind is the finding's `category`: a checker is told those found
  in the repo before, by name only (40 at most, 5 of one review), so that the same kind gets the same name. The user sees both cases and says whether
  they are the same. From then on both are kept like corrections, and go in the log with the check. Known gaps: a dispute doesn't say which finding it is
  over, so none of the kinds in that review count; two names for one kind aren't seen as one, and a kind that comes back after its check is in isn't offered again.
- What the check is to be goes by a ladder, the strongest first (`STOPS`, `work-skills.ts`): the code itself (its design
  and types), a lint rule or a hook, a test. It is a guide, not a strict order. The pull request says why not a higher rung
  than the one it took, and shows the real mistake refused. The same ladder is in every worker's brief, for what must stay true.
- A second of its kind has one ticket, for its check, which also adds those of the two rows that wait, with
  its own number as their check, and puts that in the row that is logged. Either ticket waits for every open
  one of both kinds, so one at a time writes at the end of the file. One closed without merging puts the
  rows it was to add back to waiting (`tickets`); one that only lost its label is still open. A PR merged
  outside iStack looks the same as none, so each time Alfred reads the file, the kept rows that are in it
  are marked (`logged`) and wait no more.
- When the user has him change a check's ticket, the engine writes its rows and the done criteria for the
  log in it again (`withRows`), from the request's `mistakes` as in a log ticket: a row can be reworded or
  dropped there, not lost. An answer that would hide a row from the user goes back to him.
- A request cancelled after a filing that failed keeps its corrections when it had a ticket, or may have:
  GitHub can't say, or the engine died as it asked.
- What a row may hold is checked in `answer.ts`: a secret, a path of a machine or a text too long to be
  shown whole goes back to him; only files the default branch has are named, no link followed; what would
  be markup, a link, a mention or another repo's issue is made harmless (`inert`). No code can tell a
  person's or a company's name: his rules forbid them, and the user's look at each row is the check.
- He gets the file's rows and the kept ones that aren't in it yet, numbered and cut, and may name one as the
  same kind (`like`). A row never says so. A match with a row of the same request, which he isn't shown
  among those, stays as he rewords either. Once the request is filed, the same transaction puts a new one
  after it (`nextOffer`) that asks the user, once a match, with both cases one under the other and the
  check's draft. File it is their yes to the match; Cancel leaves the row waiting. The draft asks for a lint
  rule, hook or test shown to fail on the second case, and puts the words of rules, skills and playbooks, and
  `vendor/pstack`, out of scope.
- The new request replaces the filed one before the window may have seen that, so it carries what was filed
  (`after`): the window opens the user's own ticket, then shows the question.
- `offered` is the one way to open Alfred at drafts the engine made. Whoever calls it makes sure no request
  is under way.
- An edit to a skill, a playbook, `AGENTS.md` or `CLAUDE.md` is a ticket of its own (his rules), and a
  worker lists one it wants in `drafts.md` (the brief). The test-change guard fails a PR that edits
  `AGENTS.md`, `CLAUDE.md` or `.claude/` until the user's label, and `playbooks.test.ts` fails on any
  change in `vendor/pstack`.
- A worker's brief quotes at most three rows, the newest whose paths meet one its ticket (or the review it
  fixes) names, each cut short, and says to search the file for what it changed
  (`conductor/past-mistakes.ts`). They come from the default branch, never a PR's own copy, and from the
  store. A ticket that names no path gets only that line. A run on GitHub's machines gets them in its
  sealed parcel.

### Alfred in the window
- `app/src/window/alfred.ts` holds the bar and the chat, `alfred-view.ts` what they show, and
  `app/src/looks/alfred-parts.ts` the markup the looks share: the field, the "Changing #12" chip and
  the buttons to filed tickets.
- Send back stops the ticket at once, then asks what to change in it. While words in the bar go to a
  ticket (that question, or a request that `revises` one) the chip names it, with the chat open or not.
  Beside it the hint has room for about 20 characters (`besideChip` in `alfred-view.ts`), so it
  leaves the ticket's number to the chip.
- The question ends when the user cancels, closes the chat, presses the chip's x or selects another
  ticket. Send back is then undone by itself, as by Undo (requeue with `undo`); a refusal shows, and the
  ticket stays stopped with its own buttons. Two exceptions: Escape ends the question but leaves the
  ticket stopped with its Undo (`e2e/tickets.spec.ts` holds it to that), and a change whose answer
  was lost isn't undone, as Alfred may be at it.
- A ticket sent back and left isn't marked as a problem, in the list or on its page (`calm`): once the
  Undo time is over it offers "Put it back" (the `tryAgain` action, which undoes the Send back) and
  "Say what to change" (`change`). The ticket says "You sent this back." (`reasonOf` in `core-stand.ts`)
  where the engine's reason has "by the user".
- Ticks (`ticks.ts`) go with the typed words as one answer, in the question's order, and he is told what
  was left `unticked` too; either alone is an answer. The window keeps them by the question's id, so they
  outlive a refresh or a change of look, but not a restart, a new question or a cancel. A question with
  no `kind` (voice mode, or saved by an older version) takes one choice.
- After Send, a choice, File it, Cancel and the chip's x the caret goes back to the field: the pressed
  button is often gone, and the next key would press another.
- When new tickets are filed the chat closes, the bar names them for 10 seconds, and the first is
  selected once the board has it, unless that takes over 30 seconds, the user selected a ticket since
  File it, the chat isn't the panel on show any more, or Alfred asks about one. A and S wait a second
  then. The bar stops naming them at the next press on a ticket, too. A change to a ticket ends the same
  way, on that ticket, but the keyboard goes to its card, as in the bar A and S are letters. The user
  may start typing right then, so J, K, A, S and Z do nothing until no key was pressed for a second. The
  keyboard stays in the bar while that has words in it, while the user dictates (from a press on the
  microphone until the hint, if no words come), or when Alfred asks about another ticket next.
- A and S do nothing under an open chat, so it doesn't stay open once a request is over. A cancel closes
  it as the words go back, and the bar says "Cancelled." for 10 seconds; a pick of a ticket (a card, a
  group's heading, J and K) closes one whose request is filed or cancelled. It stays while it says that
  part of a cancelled request is on GitHub, or while a question about a ticket is about to follow.
- Send back sets aside everything unsent in the bar (`app/src/window/bar-words.ts`), whichever ticket it
  was typed for, so Enter can't send it into that ticket. It is back in the bar, before anything typed
  since, once the change is over: filed, cancelled or left; when another ticket is asked about at once,
  after that one. What is typed while the change is filed is for a new request, as the bar shows no chip
  then, and is set aside too if the filing fails.
- Words are given back: Cancel, the chip's x, Undo and Try again put what the user typed for that
  request (not the choices pressed) in the bar, above what is there; while the bar asks about another
  ticket, they wait with what was set aside. Not when part of the request is filed. Cancel on the
  question keeps what was typed since, as the x does. `app/test/set-aside.test.ts` tries random moves
  and checks that no word is lost, there twice or sent to a ticket it wasn't typed for.
- A send or cancel whose answer is lost, or cut off by a restart, is settled by what the engine says
  next: a message it has leaves the bar (`heard`), and a request it cancelled gives its words back
  (`undone`, both in `app/src/window/alfred-view.ts`).
- What isn't sent is kept in `unsent-words` beside the settings file (`app/src/kept.ts`, mode 0600,
  swapped in whole) and comes back when the app opens; one that can't be read is set aside as
  `unsent-words.unread`. It is plain text, or JSON (`app/src/window/kept-words.ts`) while a change goes on
  with words typed for it, or a send or cancel has no answer yet, so that is settled after a restart.
  Not in `localStorage`, as every build and test of the app shares one Electron profile.
- Drafts open at the first one, under what Alfred says of them. While he changes them the chat goes to
  the change asked for, then to his words as they come. In every look his words and the drafts are one
  scroller, and what he is doing or what went wrong stays in sight under it.
- The field is a `<textarea>` that grows to six lines by `field-sizing`, but only while the bar has the
  keyboard: else it is one line that shows how the words begin (`fitBar` in `core-focus.ts`,
  `data-short-bar`), so it covers no button. The bar doesn't change while the mouse button is down, so
  what the user presses stays under the pointer until its click. A press that begins before the last
  one's release was handled holds it too.
- The core sets `--bar-more`, how much taller the bar is than with one line: the panels over it, and
  Kitchen's and Midnight's ticket, end that much higher. Arcade's ticket and report, which the bar lies
  over, get that much more room at their end. The chip stands on a line of its own over long words
  (`data-over`) in a tall bar.

## Calls
A call with Alfred is a Claude Code session following the `/alfred` skill, by voice or not. The engine
never talks to it and can't tell whether one is on: it reads the drafts folders the call saves
(`.alfred/drafts/<date>-<slug>/`) each time the window asks, every second.
- **Which folder.** The engine works from its own mirrors, and the packaged app has no copy of the repo,
  so it can't know the user's. Every run of the skill's `typed-answers.sh`, the first as a call opens,
  notes the copy it is in: one line in `~/.istack/call-checkout`, beside the settings file, or for another repo
  that is on in its folder for calls (`callFile`). The engine
  only reads that. It uses the copy when a remote of it is the engine's repo, with the worktrees git
  has noted in it (`.git/worktrees/*/gitdir`; it runs no git there), and otherwise the window says why
  not. One copy is noted: calls in two separate clones show the last one's. The script covers the same
  folders, the main copy's and every worktree's (`git worktree list`, so not one whose path has a line
  break), so a call in one worktree gets what was typed for another; `--folders` lists them, for the call
  to look for unfinished work in. It always reads the call's own copy too: one git has lost track of since
  it was moved, or whose `.alfred` is a link, which the engine doesn't follow. An answer is taken once, by
  whichever call does so first, so the skill has a call leave those of another copy unless it picked that
  work up.
- **Who owns which file.** The call owns `open.md`, the drafts, `filed.txt`, `repo.txt` (the repo those went to) and `taken.txt`; the engine
  owns `answers.md` and writes nothing else. It only adds to it, one whole entry in one write at the end
  of the file. An entry is read, by the engine and by the script, once its last line (`End <id>`) is in,
  and the answer's lines are quoted, so no text can pass for an entry. A file caught half written shows
  as far as it got until the next second's look.
- **Never lost, never asked twice.** The skill has the call read what was typed as it opens and before
  each question, put it on the ticket, take the question out of `open.md`, then mark it
  (`typed-answers.sh --taken <id>`, a line in `taken.txt`). Until then the window shows it as waiting, with
  no field, and the next call reads it. A call that drops in between reads it again. An answer to a
  question the call has reworded or settled meanwhile is kept too, with the question as the user saw it,
  and keeps its folder on show until it is taken, with nothing else left open there.
- **What is shown** is plain text (`plain`), cut to 200 characters for a title and 500 for the rest, with
  markdown's links reduced to their words. Links on disk are never followed (`lstat`, then `O_NOFOLLOW`),
  and a file over 256 KB, a file or folder the engine has no permission for, a folder with over 200 files,
  or a draft without a title is passed over with a sentence saying so. The newest 100 folders of each copy
  are read, and 10 shown with the first 30 jobs, drafts and questions of a job; it says when there are more.
- **On screen** it comes by itself, open if something was saved in the last day, and never takes focus.
  Folded, it stays so until a call saves in a new folder. What the user is typing keeps its question on
  show, and the part open, when the call drops it or is done with its whole folder. The last saved folder
  comes first, but while something is typed and not sent each stays in its place and a new one goes last,
  so another folder's save never changes its place in the list; more questions in a folder above it still
  push it down. Once a folder is done with, the engine takes no answer for it, and the part says to say it
  on the call. When the field with focus goes, focus goes to the part as a whole, where
  no key says yes to a ticket.
- **No yes here.** Filing is still one spoken yes per ticket, on the call; the window says so where a
  button would be.
- **A yes starts the work.** The user's yes to the ticket they just heard files it, approves exactly that text and queues
  its start, with the time to undo of an approval in the window (decided 2026-12-27). `file-drafts.sh --start` sends the
  draft as it filed it, with their words, to `POST /conductor/heard`. The engine reads the ticket from GitHub, for 10
  seconds at most, routes it, and approves by the window's own code (`approveHeard`, in `approval.ts`), so what refuses an approval there does
  here. `holdsBack` (`conductor/call-yes.ts`) adds three things, in the same transaction: the ticket's title, text and labels must be the
  draft's (`isDraft`, as for a corrected draft), it must never have been worked on, as a fix, a plan or a picked answer may be what waits
  then, and its risk must be low or medium. High risk waits for Approve, whose press the user
  gives with the ticket on screen. One that can't be undone starts, as it does in the window: what waits there is its merge.
  - Whatever isn't started waits for Approve, and the script says so with why, also when iStack is closed or
    GitHub doesn't show the ticket in time (`notStarted`, which looks where the ticket is now: one that has the user's yes already is said to). A
    started one that waits for another ticket, a limit or its repo is said to. A ticket that names a draft not filed yet waits too, as its text
    changes once that is.
  - **Every end is one true sentence.** "Not started" is said only when iStack couldn't be asked or said so itself. When its answer never came,
    the work may have started, and that is what is said (`ask` in `engine.sh` tells the two apart, for every script). For a ticket filed before
    this run the script alone never says that it waits.
  - Nothing is approved once the script that asked is gone (`asker`, its pid), or once they said "stop" while GitHub was read (`untilStop`).
  - The words have to be a plain yes to starting it, part by part, by a short list like autopilot's (`readYes`). "File it" is a yes to filing alone, "okay"
    beside a goodbye or thanks is none, and words that point ("that one") may be about another ticket. They are kept in the route's reason, which
    the ticket's page shows, until that yes is taken back. Run again, the script files nothing twice, so a yes said after that still starts it.
  - Whose yes it is and who can reach the route is as for autopilot ("Who can reach that"): no worker, checking agent, tried
    pull request or web page can. The skill says that only the user's own words on the call are one.
  - It is about the repo of the call's folder alone, by name (`whose.sh`): a ticket filed in any other isn't started.
  - `stop.sh <number>` takes the yes back (`stopHeard`): as Undo does before the run is claimed, else as Stop does. A ticket whose PR is open by
    then is given to the user (`keepFromMerging`), so that nothing checks, fixes or merges it by itself; that is refused once GitHub was
    asked to merge it. One already merged loses its yes, so that it isn't tried again if it is undone. Of a run in the cloud the end
    comes later: a fix that began and has no yes any more waits for a new one then, also once nothing is left to fix (`#fixWaiting`).
  - A new ticket from an agent's draft (`agent-drafts.sh --yes`) is still filed by the window's own way, and waits for Approve.

## Problems become drafts
A run can report that its ticket is wrong, unclear or impossible, and list other problems it came across
("Runs"). `Problems` looks at the store every second and has Alfred make a draft of each, for the user to
file or drop. Drafts wait for ever, and nothing waits for them. A draft can't be edited: a change goes
through Alfred on its ticket, or on GitHub once it is filed.
- **Which.** What is wrong with a ticket gets a draft while that ticket waits for the user with the text
  its agent read; the draft goes once the ticket moves on without it. A listed problem gets one once its
  run has ended. The first 10 of a run's list are written by themselves; the rest show in the agent's words
  until the user has Alfred write them.
- **Once.** Two runs' problem in the very same words, title and text, is one draft, for no money. Of any
  other Alfred judges (`same_as`), so two problems with one title stay two; words left out for a secret
  match nothing. The draft shows what each agent said. One that he finds an open ticket covers gets no
  draft: it shows as `known`, with the agent's words and the ticket's title, until the user has seen it, as
  he may be wrong. Dropping one silences that problem in the same words, and one he judges the same.
- **Money.** `DRAFT_LIMITS` is 5 minutes a draft, both answers together when the first fails the
  checks; it is an `alfred_runs` row, so it counts toward the daily limit. At the limit nothing starts: the
  agent's own words show as its own, with why. A failure that cost nothing (GitHub away) is tried again
  after 5 minutes; one that cost something waits for the user's "Have Alfred try again". So does a draft
  that iStack closed or died on three times (`MOST_CUTS`), as each of those may have cost.
- **An agent's words are data.** They reach Alfred as JSON, and he has only read tools. His draft passes
  what his chat's drafts pass (schema, secret shapes, the filing script's dry run), hidden comments and
  invisible characters go, and so does any path of this Mac that the ticket didn't already name in public. A
  section that sets a label may stand once and in no code block. What iStack itself will read off the draft
  is computed from its text (`facts`) and shown over it: labels and what they were, what it waits for, what
  can't be undone (`saysOneWay`, as for merging), which existing tests change. For a corrected ticket the
  first fact names every heading, of any level, whose text changed, code blocks and comments included. A yes
  names a hash of the whole draft.
- **A yes.** A new ticket is filed by Alfred's own filing, and waits for its own yes to start. A corrected
  one gets its text only if GitHub still has the text he read; then the yes approves exactly that text and
  starts the ticket as Approve does. That okays no plan: a high-risk ticket is planned again from its new
  text, and one that has such a plan already waits for the okay to it. If GitHub then has other text or labels, the ticket waits for a yes to
  that; if nothing can take it as it now reads, the draft says why (no agent). Until then the
  catch-up's pick for the ticket is that draft, not an answer of the user's own.
- **Once, whatever dies.** Each step is claimed in one transaction by an engine that can be checked for
  life, so two engines never do one step twice. A draft whose engine died is written again (its money may be
  spent again; the draft is one row). Filing carries a mark in the issue, so a yes that
  was cut short finds what it had filed.
- **On screen** they stand in the card of what the calls saved, which is called "From your agents" without
  a call, and the ticket's page has a button there. A draft that changed in the last second takes no yes.
- **On a call.** The engine writes them to its repo's `agent-drafts.md` ("More than one repo"), so the skill's
  `agent-drafts.sh` prints them with iStack closed. What the user says to one goes through the engine's
  routes, so it is done in one place.

## Rough versions
When words can't settle a question, Alfred has a rough version made (a page to look at) or something
measured (`Rough`, `engine/src/rough/rough.ts`). It runs in the engine and never in a call's session, so a
call that ends changes nothing.
- **Asking.** On a call `rough.sh` leaves one small file in `~/.istack/rough-asked/` and is done; the engine
  takes it at its next look, a second apart, or when iStack is next opened. The file says which repos the
  call's copy is of, by its remotes. One for another repo than iStack is on stays, and the script, the window
  and `rough.md` say so until iStack is on that one, by its name only when it isn't in the settings. The script refuses what is too long to keep whole
  (20,000 characters), and more than 20 waiting. The engine reads and removes only plain files there, and
  nothing when the folder is a link. In the window Alfred asks beside
  his question (`rough` in his answer). Either way it is a row in `rough_work`, made one at a time per repo.
- **Making.** One run of claude in a scratch folder, on pstack's own prototype playbook, whole, with what
  differs here said first. It has a worker's sandbox with no network host at all, no web tools, no login but
  Claude's own, and a copy of the default branch beside it that it can't write. It runs only `node`. With
  the sandbox off nothing is made. The user's words reach it on stdin and are kept in no file it leaves.
- **Money and time.** `ROUGH_LIMITS` is 15 minutes each time he is set to one; each is an
  `alfred_runs` row, so it counts toward the daily limit, and waits when that is reached.
- **Nothing left running.** Each of claude's commands is in a process group of its own, so at any end
  `toItsEnd` (`conductor/claude-adapter.ts`, shared with the review's check) ends all it started and what is
  still at work in its folders. A stop keeps the row's pid and folders until that is done: the engine that is
  at it does it, or the next one when that has died, before it takes any new ask.
- **Never lost.** What iStack's closing, its death or this Mac's sleep cut off is made again from the start
  by itself, once; the second time it is `failed`, with why, for the user to try again or let go. A sleep is
  seen by the clock having gone on a minute between two looks. A failure that cost nothing is tried again
  every 5 minutes, 12 times. Whatever ends it, the row says so until the user has heard.
- **Kept.** `~/.istack/rough/<id>/`, on this Mac only: plain files, 40 of them and 2 MB at most. The user
  opens `open.html`, which holds the page in a sandboxed frame under a CSP that allows only what is written
  in it, so it reaches no network, file or other page. It opens only at a press, or at their word on a call.
- **On the ticket.** One line in its Why (`ticketLine`): the id, that it is to learn from and not to copy, and
  what it showed, in words that stand alone and passed the checks for secrets and paths. The engine adds it to
  a draft made in the window. On a call Alfred copies it from `rough.md`, and `file-drafts.sh` says so when a
  draft lacks it. A ticket that names one to look at has a button for it.
- **For the builder.** A run on this Mac gets a copy it can only read, beside its playbooks, and its brief says
  to learn from it, copy nothing and quote nothing (`forRun`). It never leaves the Mac, so a ticket that names
  one isn't sent to the cloud (`macNeed`). A measurement is only its line.
- **Told once.** In the card of what the calls saved, on the next call (`rough.md`, printed with iStack
  closed too), and in the catch-up when it ended unheard. Seen in one, it is gone from the others.

## Invariants and boundaries
- The engine's one write in the user's own copy of the repo is a call's `answers.md` (Calls).
- Every worker adapter's PR (`WorkerRun.pr`, `worker.ts`): only in the run's own repo and on the
  attempt's branch; opened by the engine's login or the vendor's app, never with a token the
  worker can read; never for a stopped or failed run; no labels; its body closes only the run's
  own issue. Before a push the adapter scans every object for secrets and checks the history
  descends from the base. Whatever the adapter did, the Runner scans the PR's diff and body as
  GitHub shows them (`gh pr diff`, `gh pr view`) and fails the run on a hit, so the ticket never
  goes to `in_review`. A PR gh can't show in 3 tries fails the run too.
- What an agent wrote and a killed run left is put back only in a clone of the same ticket, by git from objects that
  passed what a push must, after the last thing the engine runs there outside the sandbox (`put-back.ts`).
- No reviewer gets a PR that wasn't scanned: the review watch scans it again (`secretInPr`) before
  every review, since a fix run's PR is already open and the user can push to it.
- Nothing that holds work which is nowhere else is deleted without the user's yes to it, and nothing outside
  iStack's own folders ever ("Cleaning up"). A new delete of a copy goes through `delete.ts`.
- The engine changes the default branch only by asking GitHub to merge a PR: one a review shipped
  (`Merges`), or its own exact undo of one of those (`Undos`). It never pushes to it, and never by force
  to any branch but a run's own fix, with a lease. A ticket's own branch moves only forward, from where iStack left it.
- Every small pull request passed the same scan as a big one before any of it was pushed, lands only after CI and an
  agent that didn't write it, and only in its ticket's own branch, never in `main` or `build/…`.
- The engine owns state; the app never reads or writes the settings file itself.
- A board shows each ticket as it stood at one moment: `readBoard` reads all the store has of it without
  waiting for anything in between, and its files after that.
- Lint holds who may import what (`overrides` in `biome.json`, proven by `ci/test/import-rules.test.ts`). The app
  imports only `engine/src/api.ts` from the engine; everything else goes over HTTP. The engine imports no package,
  only `node:` built-ins. The window imports neither, and only types from `api.ts`.
- The window has no Node and no network: sandboxed, context-isolated, strict CSP, no navigation
  and no new windows; it reaches the engine only through `window.istack` and the main process.
  The exceptions (`app/src/reach.ts`) open in the user's browser, and only of the repos the window was
  given a board of: a rough version's page on this Mac, whose path the engine
  gives the main process by its id, a link to a GitHub issue
  (`https://github.com/<owner>/<name>/issues/<n>`, exactly, by `isIssueUrl` in
  `app/src/issue-link.ts`), the page of a last board's repo (exactly, by `isRepoPage` in
  `app/src/evidence-links.ts`), and a pull request of the last board or catch-up
  report the main process relayed. It builds those links itself, from the board's repo and their PR
  numbers (`pullLinks` and `reportLinks` in `app/src/evidence-links.ts`, each checked by
  `isRepoLink`), never from a link or text it was given.
- Evidence-page text is untrusted PR text: the engine makes it plain (`plain`: no control or
  bidi-override characters, length capped) and builds every link from the repo and IDs; the window
  sets it only as text. Regexes over PR text stay bounded (no unbounded repeats that can
  backtrack).
- The engine listens on 127.0.0.1 only, refuses requests whose Host isn't 127.0.0.1 or localhost,
  requires `application/json` on writes (a JSON object; anything else answers 400), and sends no
  CORS headers, so web pages can't drive it.
- Settings writes keep the file's other lines (blank ones too) and replace it atomically, with a
  temp file per write. Writes are locked across processes: the engine and `voice-mode.sh` each
  hold a `<settings>.lock` file, created exclusively (O_EXCL: `open(..., "wx")` in the engine,
  noclobber in bash), while they read, change and swap the file in, so neither drops the other's
  line. Never take a lock with the `mkdir` command: uutils coreutils' mkdir (the one on CI's
  Ubuntu image) reports success when the folder appears between its existence check and its
  create, so two writers could both hold it (CI run 50229604676 lost a line that way). An older
  writer's lock folder still counts as held and, once stale, is removed. A lock older than 5 s is a crashed
  writer's and is broken (best-effort: two writers breaking the same stale lock at once could both
  go on); after 10 s of waiting a write fails rather than go ahead unlocked, even on a stale lock
  that can't be removed. Both sides keep these timings in step (`engine/src/settings.ts`, `voice-mode.sh`). Within the engine,
  writes also queue up, so its own writes never wait on each other's lock. Reads take no lock.
- `buildId` hashes the engine folder and its subfolders, since the server runs ledger and
  conductor code.
- The engine finds `.istack/agents.yaml` in the nearest folder above its code that holds a
  `package.json`: the repo, or `app.asar` in the packaged app (electron-builder's `files` list
  carries it).
- Workflows: every action is pinned to a commit SHA, each job gets the least permissions it needs,
  no secrets, and each CI piece has its own workflow file, so parallel work doesn't collide in
  `ci.yml`. A workflow change gets a fresh-eyes review before merge.
- `proof.yml` runs from the default branch on `workflow_run`, with a write token
  (`actions: read`, `pull-requests: write`, nothing else). It never checks out or runs PR code: it
  checks out the default branch for `ci/` and reads the PR's run only through the API. Job, step
  and file names are untrusted, shown only inside sanitised code spans; links are built from IDs,
  never taken from the API. It comments only on runs of `.github/workflows/ci.yml` (`workflow_run`
  matches by name, so a PR's own workflow named "CI" would trigger it too), and only on an open PR
  from this repo (not a fork) whose head is still the run's commit. It updates only a marked
  comment written by `github-actions[bot]`, but that check isn't authentication: a same-repo PR's
  own workflow can post as `github-actions[bot]` too, and a PR can change `ci.yml` itself. The
  real controls are the test-change guard, which also protects `.github/**`, and a
  required check on `main`.
  `workflow_run` fires only for workflow files on the default branch, so a change to `proof.yml`
  can't run from its own PR.
- Tests never touch the real `~/.istack/`: they set `ISTACK_SETTINGS`, `ISTACK_ENGINE_PORT`,
  `ISTACK_LEDGER` and `ISTACK_DB`, or pass the paths in (`ISTACK_REGISTRY` names another
  `agents.yaml`). They fake `gh` (`test-support/github-fake.ts`).
  They never start a real `claude`: run tests put `test-support/fake-claude.ts` first on PATH,
  with `CLAUDE_CONFIG_DIR` in a temp folder and `ISTACK_REMOTE_URL` naming a temp bare repo as
  the repo's origin.
- The engine reads `.istack/prices.yaml` at run time to price runs, `.istack/risk.yaml` to rate
  changes, and `vendor/pstack/` to brief runs, so all three are in electron-builder's `files` list too.
- `vendor/pstack/` is never edited: `playbooks.test.ts` checks every file against its git id and
  `vendored.json` against a hash written in the test. To take a newer pstack, copy the same folders of
  `harness/pstack/claude-code` at the new commit, write their `git ls-tree -r` ids to `vendored.json` and update that hash. Leave out
  the names electron-builder never packs (lockfiles, `.gitignore`), or a packaged run can't start.
  Lint and the duplicate check name their folders, so they skip `vendor/` without an ignore.
