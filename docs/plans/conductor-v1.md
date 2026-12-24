# Conductor v1

## Ask
"Push through the settings lock and then start working on the conductor." The conductor is Layer 3
in `docs/plans/layer-goals.md`. It is one simple, reliable controller that:
- tracks every ticket from filed to merged
- picks an agent by plain rules and gives a reason
- waits for the user's one-tap approval
- keeps runs inside their budgets
- sends a ticket back to the user after two failures
- logs every attempt in the ledger

Decisions (2026-12-16):
- Claude Code only in v1; Codex waits until the user has a Codex subscription (none as of 2026-12-17).
- Workers run Claude Code headless in the background, with a fixed list of allowed actions and
  never a skip-all-permissions mode. (First planned in a worktree under `.worktrees/`; PR #39's
  review moved each run to a private clone of the engine's mirror, see criterion 4.)
- The user agreed to all three.

## Out of scope
- The Codex adapter, on hold until the user has a Codex subscription. Until it exists, an agent with no adapter counts as
  off, so its tickets go to the rule's fallback.
- Auto-merge, and letting low-risk tickets skip approval. Every ticket waits for approval in v1.
- A model breaking rule ties, and recalculating risk from the diff. v1 uses the first matching rule,
  and the ticket's risk label as filed.
- Automating QA (the fresh reviewer) and timing review minutes on an approval page. The orchestrator
  still reviews and merges PRs.
- Putting Alfred in the app, and the redesign of the app's look (a separate piece of work, with
  design directions first).

## Acceptance criteria
1. [x] Open GitHub issues labelled `status:triage` appear in the conductor's ticket store (SQLite,
   built into Node, under `~/.istack/`) with their type, risk and size.
   - Syncing again changes nothing (idempotent).
   - State survives an engine restart.
   - Proof: PR #16, `docs/proof/conductor-store/README.md`, `engine/test/conductor-store.test.ts`.
2. [x] Each ticket gets a route from `.istack/agents.yaml`: agent, model, effort, budget and a plain
   reason naming the matched rule and its fallback.
   - The first matching rule wins.
   - An agent that is switched off in the app's settings, or has no adapter, sends the ticket to the
     fallback, and the reason says so.
   - Effort is medium by default, high for high-risk tickets and retries, low only when risk is low
     and complexity is low, at any size (the user, 2026-12-17; a missing complexity label is not
     low; a user default of low also applies only there), and never above high. High complexity
     gets no fixed bump: the user wants effort on hard tickets to be a judgment call, which comes
     after the shadow benchmark tests model-judged routing; until then the user raises it on the
     approval screen. The user's default effort from the app applies where no rule sets one.
   - Replaced 2026-12-23 (`istack-plus-pstack.md`, layer 3): a ticket's complexity sets its effort,
     medium when it has none; risk and the default effort no longer do.
3. [x] The app shows tickets waiting for approval: ticket, agent, effort, reason and budget. The user
   can approve, reassign the agent or change the effort. Nothing runs without approval.
4. [x] An approved ticket runs Claude Code headless in a private clone of the engine's mirror
   (`~/.istack/work/<owner>/<repo>/issue-<n>-<attempt>`), never the user's checkout.
   - The worker gets a brief built from the ticket and `AGENTS.md`.
   - It may only do the agreed allowed actions; anything else fails and is reported.
   - Its output streams to a log the app can show.
   - When the run ends, the conductor records a ledger row with the run's real cost.
   - Proof: PR #39. Real run on a private clone: `docs/proof/conductor-dispatch/sandbox/README.md`
     ("The real run on a private clone", `run4.*`: brief, log, transcript, ledger row). Fake
     `claude` with real git: `engine/test/conductor-dispatch.test.ts`,
     `conductor-isolation.test.ts`; the log in the app: `e2e/dispatch.spec.ts`.
5. [x] Budgets hold.
   - A run past its time or dollar budget × `hard_multiplier` is stopped.
   - The $200 daily cap stops new runs.
   - After two failed attempts, a ticket goes back to the user (`status:needs-user`).
   - Proof: PR #39, `engine/test/conductor-dispatch.test.ts` ("stops a run past its minutes ×
     hard_multiplier", "… past its dollars × hard_multiplier", "starts no run once the day's spend
     has reached daily_cap_usd", "sends a ticket to the user after two failed attempts").
6. [ ] End to end: three real tickets go from filed to merged with no hand-holding beyond the user's
   approvals and the orchestrator's merge.
   - Switching an agent off reroutes its ticket.
   - A deliberately broken ticket comes back after two failures.
   - The ledger shows every attempt.

## Assumptions and slow-down areas
- **Security (slow down).** The worker's allowed-actions list is a security setting.
  - Allowed list as first signed off (narrowed since: see below and `docs/architecture.md`,
    "Runs"; the worktree became a private clone) (signed off by the user 2026-12-17: workers should take on any task,
    research, reading code, implementing, bug fixes and testing):
    - read, edit and write files inside its own worktree
    - run `pnpm`/`node` project scripts
    - `git` on its own branch, including push of that branch
    - `gh pr create`/`view` and `gh issue view`
    - web search and reading web pages (read-only, for research)
  - Nothing that sends data out (no `curl`, no posting), no edits outside the worktree, no
    skip-permissions mode. Web content can carry injected instructions. That is limited, not
    contained: the allowed list matches command text only, so Claude Code's Bash sandbox limits
    what scripts and `node` can write and reach (the worktree, the outbox, the `.git` parts a commit
    needs; the npm registry only), and nothing merges without review. Since PR #39's fifth
    review the worker gets an allowlisted environment (no engine token reaches it) and its own
    temp folder, and can't read Claude Code's shared one. Still open: WebFetch can put data in a
    URL, sandboxed commands can read the user's files outside the denied list, and a process the
    worker leaves running that holds nothing in its folders survives the run. See
    `docs/architecture.md`, "Runs".
  - Narrowed in PR #39's review: the worker no longer pushes or runs `gh pr create`. It commits
    and leaves the PR's title and body in its outbox; the engine pushes and opens the PR. Its
    `pnpm` scripts exclude the ones that start or package the app. After the second review it has
    no gh at all (the brief carries the issue, closing the comments channel), and workers run
    only in the sandbox.
  - Exact flags come from Claude Code's current docs, checked by the builder. Phase 4's PR shows
    the final list, and phase 4 gets a fresh-eyes reviewer.
- **Concurrency and state (slow down).**
  - Ticket state and run supervision (child processes, kills, restarts) live in the engine.
  - One run per ticket. The concurrency limit comes from `agents.yaml`.
  - A restarted engine settles a crashed one's runs as `orphaned`, which doesn't count as a
    failure.
- **External service.** GitHub through `gh` with the user's existing login. The conductor never
  handles tokens itself.
- **Cost.** Claude Code runs on the user's Claude subscription (2026-12-16), so worker runs use plan
  limits, not a per-token bill. Ledger dollars are API list-price equivalents (about $3–6 per ticket
  so far): a measure of usage for comparing agents, not money charged. The daily cap applies to that
  equivalent, and the report labels it as such (phase 4). Phase 5 runs three to five real tickets.
- **Sizes.** `agents.yaml` has budgets for S and M only. A ticket of size L goes back to the user to
  split, with the reason "too big".
- **Effort mapping.** Claude Code's own effort setting maps from low/medium/high. The builder checks
  the current flag name.

## Phases
Each phase is one ticket filed through Alfred and built in its own worktree session, in order.
- [x] Phase 1: Ticket store and GitHub sync. Criterion 1. Review: standard (builder proof plus
  suite). Proof: unit tests including an idempotency property test, and a real sync of the repo's
  open issues.
- [x] Phase 2: Routing with reasons. Criterion 2. Review: standard. Proof: a table-driven test per
  rule, the off-agent and no-adapter fallbacks, and effort clamping.
- [x] Phase 3: Approval in the app. Criterion 3. Review: standard. Proof: e2e approve, reassign and
  change effort, plus a screenshot. Kept plain: the redesign comes later.
- [x] Phase 4: Headless dispatch, budgets and the ledger hook. Criteria 4 and 5. Review: strong (a
  fresh-eyes reviewer; security and process supervision). Proof:
  - e2e against a fake `claude` binary for success, failure, budget kill, the daily cap and two
    failures leading to the user
  - one real headless run on a tiny docs ticket
  - Done in PR #39 (criteria 4 and 5 above), after its fresh-eyes review rounds; pre-install
    added in PR #85 (`docs/proof/worker-preinstall/`).
- [ ] Phase 5: End-to-end proof. Criterion 6. Review: the orchestrator checks the proof and the
  ledger. Proof: three real tickets merged, a reroute and a failure return, with the ledger report
  in `docs/proof/conductor-v1/`.

## Carried from the phase 1 review (2026-12-17)
- Phase 2 (all done in phases 2 and 3, except the last item, which waits for an auto-approve):
  - Pass a configured repo slug as `-R owner/repo` on every `gh` call, and make the engine find
    `gh` when launched from Finder (absolute or configured path, or an augmented PATH). The
    packaged app can't sync until this lands. Fix the architecture doc's "runs gh in the project
    folder" line.
  - Route only `state = new` and `github = open`. Decide what happens to a ticket in
    `awaiting_approval`, `approved` or `running` whose issue closes, loses its label or is `gone`.
  - Decide who moves `needs_user → new`. When the user relabels `status:triage`, the row flips to
    `github = open` but sync never touches `state`.
  - A later "low risk goes straight through" needs `new → approved` in `TRANSITIONS`.
- Phase 4:
  - An atomic `setState` (`UPDATE … WHERE state=?` and check the number of rows changed), so two
    paths can't double-dispatch. Met another way: `claimRun` re-reads and moves the ticket in one
    `BEGIN IMMEDIATE` transaction (`engine/test/conductor-dispatch-race.test.ts`).
  - Decide whether retries (`running → awaiting_approval`) get their own attempt rows. Done: one
    `attempts` row per run, keyed by attempt number.

## Queued after phase 4: agents as plug-ins (the user, 2026-12-17)

**Why:** the user wants to connect Claude Code, Codex (Astra), Devin or any agent they choose, and have
the conductor route each ticket to the best one with a reason. Codex stays registered and in the
routing rules while it's off; turning it on is one switch. Claude Code is the only adapter today.

Done in PR #80.
1. [x] A worker port: one interface every agent adapter implements (start a run in its isolation, stream
   its log, report cost and the PR it opened, stop it). `claude-worker.ts` becomes the first adapter;
   a fake second adapter in the tests proves another agent plugs in without touching the conductor.
   Proof: `engine/test/conductor-worker-port.test.ts` (Claude Code's adapter is
   `claude-adapter.ts`).
2. [x] Adding an agent or model is refused until it says why it should get work: an entry in
   `.istack/agents.yaml` with its strengths, and at least one routing rule (or an explicit "fallback
   only") naming it, so every route the conductor shows has a reason that names the rule and the
   agent's strengths. A check (`pnpm conductor check` or the registry loader) fails on an enabled
   agent with no rule, a rule naming an unknown agent or model, or an agent with no adapter.
   Proof: `engine/test/conductor-check.test.ts` (an agent with no adapter is a warning, a failure
   only when its fallback can't run either).
3. [x] The approval reason says, in plain words, why this agent and model and not the others
   (for example "small mechanical docs change → Astra (cheap); Claude Code is the fallback").
   Proof: `engine/test/conductor-explain.test.ts`.
