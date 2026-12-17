### Type
feature

### Goal
After each PR, one command records the attempt behind it in a local ledger: agent, model, effort,
tokens, dollars, time taken, outcome and the ticket's labels. A report tool then shows, for any time
window, the user's minutes and dollars per correctly shipped ticket and the revert rate against the
5% target, by agent and ticket type, compared with the window before.

### Why
Measurement is how iStack improves itself (`docs/plans/layer-goals.md`, Layer 8): without it the
user can't tell whether a change to routing, prompts or models helped. The agreed form is a plain
log plus a report tool, with no agent keeping it. The conductor and worker adapters will write the
rows once they exist, but they don't yet. So v1 adds a record command that the orchestrator runs
after each PR, and later the conductor calls the same code. The user chose this order
(2026-12-16) so the ledger starts filling from real work now.

### Done criteria
- [ ] `pnpm ledger record --pr <n>` appends one row for that PR's attempt. It finds the worker's
  Claude Code transcripts under `~/.claude/projects/` by matching their `gitBranch` field to the
  PR's head branch, including subagent transcripts in the session's folder. `--transcript <path>`
  overrides the search. The row holds:
  - ticket number, PR number, and the ticket's `type:`, `risk:` and `size:` labels (from `gh`)
  - agent (`claude-code`), model(s) and effort, taken from the transcript
  - tokens split into input, output, cache read and cache write
  - dollar cost
  - wall clock from the first to the last transcript entry
  - outcome (`merged`, `closed`, or `open`)
  - `review_minutes`, from an optional `--review-minutes` flag; empty otherwise
  Check: unit tests on a small fixture transcript. These must include a streamed message that
  appears on several lines with the same message id, and it must count once. `gh` is faked.
- [ ] The ledger is a JSON Lines file at `~/.istack/ledger.jsonl` (override `ISTACK_LEDGER`).
  - It is append-only: a later fact, such as a revert, is a new line, and the report folds the
    lines for an attempt together.
  - Each line carries a schema version.
  - A malformed line makes the reader fail loudly, naming the line number. It never skips the
    line or rewrites the file.
  - The ledger never holds transcript text, only numbers and ids.
  Check: a property test that writing and then reading any valid row round-trips exactly; a unit
  test for the malformed-line error.
- [ ] `pnpm ledger mark --pr <n> --outcome reverted` (also `merged` and `closed`) appends an outcome
  line, and the report uses the latest outcome. Check: unit test.
- [ ] `pnpm ledger report --window <7d|30d|all>` prints a plain-text table:
  - per agent and per ticket type: attempts, correctly shipped tickets, the user's review minutes
    per shipped ticket, dollars per shipped ticket, and the revert rate against 5%
  - each figure compared with the previous window of the same length
  - "correctly shipped" means merged and not reverted
  - an attempt with no review minutes shows as unknown and isn't counted as zero
  Check: unit test with a fixture ledger, comparing the exact output.
- [ ] Dollar costs come from a price table in the repo (`.istack/prices.yaml`), keyed by model id,
  with the source URL and the date it was checked. A model missing from the table makes `record`
  fail and name the model, never guess. Check: unit test.
- [ ] Backfill on this machine: rows recorded for the PRs already shipped (#1, #6, #8). The report
  over `all` is run, and its output goes in `docs/proof/ledger-v1/README.md`. Check: the proof file.
- [ ] `pnpm test`, `pnpm lint`, `pnpm dupes` and CI are green. `CLAUDE.md` Commands lists the
  ledger commands, and `docs/architecture.md` describes the ledger file, its row schema and where
  it lives. Check: the CI run on the PR.

### Scope
In: a ledger module (append, read, fold), the transcript reader, the price table, a `ledger` script
with `record`, `mark` and `report`, tests, docs.
Out:
- wiring into the conductor or the app UI
- an engine endpoint
- the golden set and benchmarks
- timing review minutes from an approval page
- Codex or other agents' transcripts (keep the reader behind a small per-agent interface so a
  Codex reader can be added later)
- a daily scheduled batch
- charts
Don't touch `.claude/skills/alfred/`, `docs/vision.md` or `docs/plans/`.

### Decisions already made
- The ledger is a plain log written by tools, not an agent. The report is a tool run on demand or
  as a batch. (The user, Layer 8 "Form".)
- The user's review minutes are the primary number and dollars come second. There's no tool
  leaderboard. (The user, Layer 8 "Goal".)
- The ledger lives on the user's machine, never in this public repo (`AGENTS.md` privacy rule).
  The proof may show the report's figures, but no file paths, usernames or transcript text.
- Plain code over agents, and the lean path when quality is equal (`docs/vision.md`, "No wasted
  tokens").
- TypeScript on Node, in the existing style. JSON Lines rather than SQLite for now, because the
  agreed form is "just a log". The conductor's SQLite state is a separate thing.
- Code ownership: new files under `engine/src/` (or a new `ledger/` folder if that reads more
  cleanly) plus a script entry in `package.json`. Don't restructure the existing app or engine.

### Context
- `docs/plans/layer-goals.md` (Layer 8 Measurement, done criteria 1 and 2)
- `docs/vision.md`, `docs/architecture.md`, `CLAUDE.md`, `AGENTS.md`
- Transcript format: each assistant line has `message.id`, `message.model`, `message.usage`
  (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` and
  `cache_creation.ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`), `timestamp`,
  `gitBranch` and `effort`. Streaming writes the same `message.id` on several lines, so dedupe by
  it. Subagent transcripts sit in a folder named after the session.

### Files likely touched
New ledger source and test files, `.istack/prices.yaml`, `package.json`, `CLAUDE.md`,
`docs/architecture.md`, `docs/proof/ledger-v1/README.md`.

### Depends on
none.

### Risk
low

### Risk reason
`.istack/risk.yaml` low: new, self-contained code and a local file outside the repo. No new
dependency is expected, and nothing existing changes behaviour.

### Size
M. A few hours of human work.

### Blockers and approvals
Stop and report if:
- transcripts don't hold enough to attribute tokens to a PR's branch
- the published prices for a model in the backfill can't be found
Push through: a backfill PR whose transcripts are partly missing. Record what's there and note it
in the proof.
Needs the user's approval before: adding a dependency.

### Working setup
None; `AGENTS.md` defaults apply.

### Readiness
Score: 13/13 against Alfred's readiness checklist. Cold read: skipped. The user approved the shape
in conversation, and this is low risk.
<details><summary>Item by item</summary>

| # | Item | Met | Where |
|---|---|---|---|
| 1 | Goal as an outcome, with the reason | yes | Goal, Why |
| 2 | Testable completion criteria | yes | Done criteria |
| 3 | Verification named, no double-check steps | yes | each criterion's Check |
| 4 | Scope and out-of-scope, files not to touch | yes | Scope |
| 5 | Code ownership | yes | Decisions already made |
| 6 | Effort level | yes | `AGENTS.md` Effort (medium) |
| 7 | Time and spend limits, which way to lean | yes | `AGENTS.md` Time and spend (M) |
| 8 | Blockers vs obstacles, approvals | yes | Blockers and approvals |
| 9 | Context linked, no step scripts | yes | Context |
| 10 | Subagent guidance | yes | `AGENTS.md` Subagents |
| 11 | Verification tools available | yes | all checks run locally; transcripts are on this Mac |
| 12 | Rules carry when and why | yes | Decisions already made |
| 13 | Report format | yes | `AGENTS.md` Report format |
</details>

### Interfaces
The tests that check this ticket use these names:
- `engine/src/ledger/ledger.ts`: `appendLine`, `readLedger`, `foldAttempts`, `ledgerPath`
- `engine/src/ledger/record.ts`: `recordAttempt`, `markOutcome`
- `engine/src/ledger/claude-code.ts`: `claudeCodeReader`
- `engine/src/ledger/prices.ts`: `parsePrices`, `loadPrices`, `costUsd`
- `engine/src/ledger/report.ts`: `renderReport`
- `engine/src/ledger/cli.ts`: the entry point behind `pnpm ledger`
