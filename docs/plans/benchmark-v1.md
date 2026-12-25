# Benchmark v1: golden set, control arm, shadow routing

## Ask
Layer 8 in `docs/plans/layer-goals.md`, in the user's words: "Just thinking ahead to benchmarking …
you need like a control … how this task compares to like just like a typical Claude orchestrating
agent … working on the same task." On effort for hard tickets: "it should be up to the task
manager. It shouldn't be deterministic", decided only after a shadow benchmark tests model-judged
routing (`docs/plans/conductor-v1.md`, criterion 2).

So the benchmark answers two questions on the same frozen tickets:
1. Does iStack's pipeline beat a plain Claude Code session given the same ticket? iStack earns its
   complexity only where it does (layer-goals, "Control arm").
2. Does a model choosing effort (and model) beat the conductor's fixed rules?

This plan is written ahead of the build. The build starts after conductor phase 4 (PR #39) merges,
because arm (a) runs through its headless worker, budgets and ledger hook.

## Design

### The golden set
**Picking (10–20 tickets).** From this repo's merged PRs, take tickets that:
- closed an issue with a ticket body (goal, why, acceptance criteria), so the ticket text exists
  as it was filed
- merged with no revert or follow-up rework (ledger outcome `merged`, nothing later in
  `outcome` lines, no fix-up PR naming it)
- added or changed tests that check the ticket's behaviour and run locally (vitest, the alfred
  shell tests, Playwright e2e only if it ran green in CI at merge)
- are size S or M, and don't need GitHub, CI or the packaged app to grade (so #8 packaging and the
  `workflow_run` wiring in #36 are out; their pure logic in `ci/test/` can stay in)
- together cover the ticket types and risks that appear in real work: features, bugfixes, a
  docs or research ticket, at least one high-risk ticket

Today that gives about 8–10 usable tickets (#10, #15, #16, #19, #20, #23, #27, #29, #31, and maybe
#12). Conductor phase 5 adds three more. So the first run waits until there are 12 (open
question 2). Layer-goals' done-when 3 says the golden set starts at ~30 merged tickets; this plan
starts smaller and grows toward it.

**Big tickets (2026-12-25).** A ticket is now one outcome that could ship, built as several changes in one
pull request (`docs/plans/istack-plus-pstack-big-pr.md`), so the set has some of those too. They are
picked by the rules above, but for these:
- the right answer needs three parts or more that build on each other, in more than one area of the code,
  each with tests of its own
- it may be one PR, or several in a row that together were one outcome, and needs no issue: the ticket is
  written for the case, in today's form
- later work on the same code doesn't rule it out, as only the behaviour at its own fix is graded

They are graded like the rest and reported apart (`bench/golden/README.md`, "A big ticket").

**Freezing.** Each case is a folder `bench/golden/<id>/`. It is committed to the repo for
review. No test runner, lint or duplicate check globs it (the build adds the excludes):
- `meta.yaml`:
  - source PR and issue
  - base commit: the merge base the PR was cut from
  - fix commit: the PR's merge commit
  - type, risk, size and complexity labels
  - the hidden test commands
  - the date frozen
- `ticket.md`: the issue body as filed, verbatim. One edit is allowed, logged in `meta.yaml`: add
  an interface name that the hidden tests need but the ticket didn't state. SWE-bench Verified
  found that underspecified issues and tests that insist on unstated details make tasks unfair.
- `hidden-tests.patch`: the tests the real PR added or changed, rewritten where needed as
  standalone files under `test/__golden__/`, so they apply cleanly on top of any arm's result.
  These are the FAIL_TO_PASS set. The whole existing suite at the base commit is PASS_TO_PASS,
  as in SWE-bench's harness.
- Validation runs before every benchmark run and costs no model tokens:
  - the hidden tests fail at the base commit
  - they pass at the fix commit
  - the existing suite passes at the base commit, run twice; a test that flakes there is listed
    in `meta.yaml` and is not used to grade

  A case that fails validation is skipped and reported, never patched quietly.

**Staying fresh.** A monthly step in the upkeep loop, plus the report's own flags:
- Retire a case that every arm resolved 3/3 in two runs in a row. It teaches nothing. Keep it in
  a cheap regression list that runs once a quarter.
- Retire a case once the code it touches has been rewritten (more than half the lines in its
  files changed since the base commit), so the set matches the code as it is now.
- Each month, add recent merged tickets that pass the picking rules.
- Add every live ticket that failed or was reworked and was tagged "agent run" as a candidate.
- Re-freeze nothing. A case is immutable once frozen; a fix makes a new case id.

### The arms
Held equal across arms:
- the model (`claude-opus-5-5`, pinned), and the Claude Code version (recorded; a version change
  mid-run voids that run)
- the base commit and a fresh checkout
- the total dollar and minute cap per ticket (the size's budget × `hard_multiplier`, across all
  attempts)
- the attempt limit (2)
- the allowed list (the bench list below)
- a clean Claude config: auth only, with no user-global CLAUDE.md, skills, memory or MCP servers.
  The repo's own `CLAUDE.md`/`AGENTS.md` at the base commit are part of the repo, so both arms
  see them.

- **(a) iStack.** The frozen ticket goes into the conductor's ticket store in a bench database.
  The routing rules pick the agent, model and effort, with the reason. The approval is automatic
  in bench mode. The headless worker (`claude-worker.ts`) runs with iStack's brief and
  supervision. A failed attempt retries the way the pipeline does (effort high), and the retry is
  approved automatically too.
- **(b) Control.** `claude -p` in the same kind of checkout. The prompt is the ticket text plus
  one neutral line: commit on the current branch and write a PR description to `<outbox>/pr.md`,
  and the state of its packages, worded as in iStack's brief (a fact about the machine, so both
  arms get it).
  It gets no iStack brief, no route, no `--effort` (Claude Code's default, recorded) and no
  supervisor beyond `--max-budget-usd` and the same wall-clock kill. It may spawn subagents, as
  any orchestrator session would. A failed attempt gets one fresh retry with "the previous
  attempt failed: <reason>", mirroring a user re-prompting.
- **(c) Shadow routing, later.** A routing judge on a small model (`claude-sonnet-5-5`) reads only
  the ticket and the registry. It returns model and effort (low, medium or high, never above high)
  with a one-line reason.
  - In shadow mode on live tickets, its pick is logged beside the rules' pick and the user's
    final pick at approval, and it never acts.
  - On the golden set, arm (c) is arm (a) with the judge's model and effort. It runs only on the
    cases where the judge disagrees with the rules. On the others it is the same configuration,
    so it reuses (a)'s results.
  - The judge's own tokens count toward (c)'s dollars.

**Bench allowed list.** The conductor's worker list, minus:
- `git push`
- every `gh` command
- WebSearch and WebFetch. On a research case only, web tools stay on, with `github.com` denied.

The repo is public and the real fix is on github.com. Cursor found that 57% of agent
trajectories on SWE-bench Pro looked the answer up upstream and 9% mined git history. So every
transcript is also scanned for the source PR number, the fix commit or the repo's URL, and a hit
voids that attempt.

### Metrics
| Metric | Kind | How it's measured |
|---|---|---|
| Correctly shipped (resolved) | quality gate | Three checks must all pass. (1) The hidden tests pass and the base suite passes, on the arm's final commit, in a fresh checkout. (2) The test guard (`ci/test-guard.ts`) finds no change to a protected file but those the case's real fix PR made (the user, 2026-12-20). (3) The reviewer's verdict is "ship". |
| The user's review minutes per correctly shipped ticket | primary | Timed in a bench review view in the app. The user does a blinded subsample: 6 cases × 2 arms, one resolved repeat each, in random order, under neutral labels. The timer runs from open to verdict (ship, fix or reject). Routine re-runs skip it and report proxies instead: lines changed, the test-diff size, and the reviewer's findings. The proxies are checked against the timed minutes once 20 or more pairs exist. |
| Dollars per correctly shipped ticket | secondary | Σ `usd` over all of the arm's attempts, judge calls and retries, ÷ resolved cases. The judge calls are the routing judge's; the reviewer's verdicts are the cost of measuring, not of shipping, so they count toward the run's cap and are reported on their own line, in no arm's dollars. `usd` comes from the transcript through the ledger's reader (`claudeCodeReader`, subagents included), the same for both arms. These are list-price equivalents on the subscription, not charges. |
| Wall clock per ticket | reported | `wall_clock_s` summed over attempts. Arms of the same block run at the same time, so machine load is the same for both. |
| pass@1 and pass^3 | reported | The mean resolved rate over repeats, and the share of cases resolved in all 3 repeats (consistency). pass@k is not reported, because a retry isn't free in the user's time. |

**The reviewer verdict** is an LLM judge, so it gets the known guards:
- one isolated judge with one question: does this diff meet the ticket's acceptance criteria
  without regressions?
- its answer is ship, fix or unknown
- it is graded per arm, never side by side, so position bias doesn't apply
- it sees the ticket, the diff and the code at the attempt's final commit (the user, 2026-12-20):
  no PR body, no branch name, no arm label
- it is run identically for every arm
- it is calibrated against the user's own verdicts on the timed subsample (agreement rate
  reported)

"Unknown" counts as not resolved. Self-preference (Claude judging Claude) hits every arm equally,
but it can still miss problems that both arms share.

### Procedure
- **Unit.** The ticket is the unit of analysis. Its 3 repeats are averaged per arm: repeats are
  clustered by ticket, so treating 72 runs as independent would overstate the precision.
- **Order.** Each (case, repeat) is a block. The blocks run in random order, from a seed recorded
  in the run. Within a block, both arms run at the same time (concurrency 2). Arm order only sets
  which process starts first, and that is randomised too.
- **Repeats.** 3 per case per arm. Agent runs differ even at temperature 0: one run on SWE-bench
  Verified can swing pass@1 by 2–6 points.
- **Cost cap per benchmark run.**
  - The harness stops scheduling new blocks once the run's spend reaches its cap (open
    question 1). It finishes the blocks already running.
  - It also respects the $200/day cap: before each block it checks live and bench spend today
    together, and pauses until midnight when there is no room.
  - Each attempt keeps its own hard cap.
  - Each attempt's review is reserved at its maximum beside the attempt, and spent from the cap
    (at its maximum when its cost is unknown).
- **Comparison.**
  - Quality: the paired difference per case in resolved rate, with a 90% bootstrap interval over
    cases (10,000 resamples).
  - Also, per case, which arm resolves a majority of its repeats. Cases where they differ get an
    exact sign test (the exact McNemar test on discordant pairs). With fewer than 6 discordant
    cases no result can be significant, and the report says so instead of claiming "no
    difference".
  - Cost and minutes: the ratio of dollars (or minutes) per correctly shipped ticket, treatment ÷
    reference, with a 90% bootstrap interval over cases.
- **Decision rule (non-inferiority, then savings).** Adopt the treatment when all of these hold:
  - its resolved count is at least the reference's minus 1, out of the case count
  - no case is a hard regression: always resolved by the reference, never by the treatment
    (each one triggers a transcript read)
  - the cost ratio's point estimate is at least X% cheaper (open question 3; default 20%)
  - the ratio's 90% upper bound is below 1.0

  Otherwise keep the simpler option: the control over iStack, the rules over the judge.

  For (a) against (b), the user's minutes are judged first and dollars second, by the same rule.
  If the control is no worse and cheaper, the report says which iStack piece to cut.
- **What this size can detect** (an estimate, not measured). With 12 cases, a per-case log-cost
  spread of about 0.4 gives a 90% interval of about ±21% on the ratio. So a saving of about 20% is
  the smallest this set can confirm, and quality differences under about 15 points read as "no
  measurable difference". Smaller effects need more cases or live A/B data.

### Isolation and safety
- **Checkouts.**
  - Each attempt gets a fresh repo built from only the base commit and its ancestors
    (`git init`, then fetch `<base>` from the local checkout), with no remote. No future commit,
    branch or reflog is reachable.
  - It lives under `~/.istack/bench/<run-id>/work/`. Nothing goes in the real checkout's
    `.worktrees/`.
  - Each attempt's final diff and commits are kept as a `git bundle`, and the checkout is deleted
    once it has been scored.
- **No GitHub writes.**
  - No push, no PR, no issue edit: these aren't on the bench list.
  - Bench tickets use golden ids, not issue numbers, so the conductor's `status:needs-user`
    labelling has nothing to label. Bench mode also turns it off, to be sure.
  - Nothing merges.
- **Separate state.**
  - Each run has its own `ISTACK_DB` and `ISTACK_LEDGER` (`~/.istack/bench/<run-id>/`).
  - Bench-only facts go in `results.jsonl` beside them: arm, case, repeat, the hidden-test
    result, the guard result, the verdict, review minutes and session ids. So the v1 ledger
    schema doesn't change.
  - The live report never reads bench rows.
  - Shadow picks go to `~/.istack/bench/shadow.jsonl`.
- **Tests never touch the real `~/.istack/`.**
  - The harness's own tests use a temp `HOME` and env paths, plus a fake `claude` binary (the
    conductor's test pattern).
  - One test checksums a decoy `~/.istack/` before and after a run.
- **A clean Claude config** per arm (`CLAUDE_CONFIG_DIR` holding auth only), so the user's memory
  and global instructions can neither leak solutions nor give one arm extra scaffolding. The
  builder checks how auth carries over against Claude Code's current docs.

## Out of scope
- Building anything now. This plan is docs only; the build follows conductor phase 4.
- Running both arms on a sample of live tickets (layer-goals mentions it). Revisit after the first
  golden run: it doubles the user's review time on real work.
- Alfred: both arms get the same frozen ticket. Alfred has its own benchmark (recorded brain
  dumps), and so do the per-layer benchmarks for QA, approval and end to end.
- Codex or other agents in either arm. They wait for an adapter.
- Re-running automatically on every routing, prompt or model change (open question 4).
- Learned routing (a non-goal before ~100 logged outcomes).

## Acceptance criteria
1. [ ] At least 12 golden cases are frozen, and each passes validation: the hidden tests fail at
   the base commit and pass at the fix commit, and the base suite is green twice. Partial: 7 of
   12 frozen and validated (PR #70: its body's validation table and broken-case run,
   `engine/test/bench-validate.test.ts`); the rest wait for conductor phase 5's tickets. The two big
   tickets come on top: they are decided on apart, so they don't count toward the 12.
2. [x] A bench run executes arms (a) and (b) on every case × 3 repeats in randomised paired
   blocks. Every attempt has a ledger row in the run's own ledger and a `results.jsonl` line.
   Proof (fake `claude`): PR #81, `engine/test/bench-harness.test.ts`,
   `docs/proof/benchmark-v1/harness/`. The real smoke run is still open (phase 4).
3. [x] Isolation holds:
   - no future commit is reachable from any checkout
   - nothing is pushed or posted to GitHub
   - the real `~/.istack/` is unchanged
   - the run stops scheduling at its cost cap
   - a planted transcript naming the fix commit voids that attempt
   - Proof: PR #81, `engine/test/bench-harness.test.ts`; every guard mutated in turn and caught
     (`docs/proof/benchmark-v1/harness/mutate.out`).
4. [x] Scoring:
   - the hidden tests, the guard and the blinded reviewer verdict give each attempt a resolved
     flag
   - the bench review view times the user's minutes on the subsample
   - the report shows each metric with its interval and the decision rule's outcome
   - Proof: PR #68, `docs/proof/benchmark-v1/README.md` (dry-run reports, the review view's
     screenshot), `engine/test/bench-{grade,results,stats,report,review}.test.ts`. On synthetic
     results only: the reviewer judge isn't wired in, so every real verdict is `unknown` until
     #71's reviewer is.
5. [ ] The first real iStack-vs-control run is reported in `docs/proof/benchmark-v1/`, with its
   cost within the cap. Its conclusion is written in this plan's Log.
6. [ ] The shadow judge logs its pick beside the rules' and the user's pick on at least 15 live
   tickets. Arm (c) runs on the cases where the judge disagrees, and the effort decision (adopt
   or keep the rules) is recorded with the evidence.

## Assumptions and slow-down areas
- **Security (slow down).** The bench allowed list and the history-free checkouts are security and
  integrity settings. Phase 2 gets a fresh-eyes reviewer.
- **Concurrency and state (slow down).** The harness drives the conductor in bench mode, which
  means a second ticket store, automatic approval and paired concurrent runs. It must never touch
  the live store. Phase 2 again.
- **Flaky tests (slow down).** Grading depends on the suite being stable at old commits. A flaky
  test is listed and excluded per case, never retried until it passes. PR #35's work on slow tests
  matters here.
- **Cost.** One full run is estimated (not measured) at about $480 in list-price equivalents.
  - 12 cases × 3 repeats × 2 arms = 72 attempts, at about $6 each: the ledger's 9 real attempts
    so far ran $2.8–8.7, median $5.2. That's about $430.
  - The reviewer verdicts add about $50.
  - It runs on the subscription, so it costs plan usage rather than money. That usage could still
    hit the plan's weekly limits.
  - The shadow arm (c) adds about $75 for roughly 4 discordant cases.
  - The user's time is about 1 hour of blinded reviews per iStack-vs-control run.
- **Review minutes need a timer.** Conductor v1 leaves review timing out, so phase 3 adds a
  minimal bench review view. It reuses Layer 7's timer once that exists. UX is a slow-down area,
  kept deliberately plain.
- **Contamination.** Cases come from after the model's training data, because the repo is newer.
  For a future model, prefer cases merged after its release.

## Phases
- [ ] Phase 1: Golden set v0 (partial: 7 of 12 cases, PR #70). Criterion 1. Review: standard.
  Proof: the validation script's table (each case: fails at the base commit, passes at the fix commit, suite green ×2), and a case
  deliberately broken to show validation fails it.
- [x] Phase 2: Harness and isolation (PR #81; proof in `docs/proof/benchmark-v1/harness/`).
  Criteria 2 and 3. Review: strong (fresh eyes; security, concurrency). Proof: e2e against a fake `claude` for both arms, the run cap, the decoy
  `~/.istack/` checksum, an unreachable fix commit, a denied `git push`/`gh` and a planted leak.
- [x] Phase 3: Scoring and report (PR #68; proof in `docs/proof/benchmark-v1/`; agreement shown
  on synthetic verdicts only, the real one comes with phase 4). Criterion 4. Review: standard.
  Proof:
  - unit tests for the grader
  - property tests for the statistics: swapping the arms inverts the ratio; identical arms give
    an interval that contains 1
  - a dry-run report on synthetic results
  - a screenshot of the review view
  - reviewer-vs-user agreement on the first subsample
- [ ] Phase 4: First iStack-vs-control run. Criterion 5. Review: the orchestrator checks the report
  and reads the transcripts of any hard regression. Proof: the report and ledger in
  `docs/proof/benchmark-v1/`. First, the smoke run (`docs/proof/benchmark-v1/smoke/README.md`):
  the first one, on macOS, was inconclusive (see the log); run it again in the container.
- [ ] Phase 5: Shadow routing. Criterion 6. Review: standard. Proof: `shadow.jsonl` agreement
  table (judge, rules, user), the arm (c) report, and the decision with its numbers.

## Decisions (the user, 2026-12-17: "yes to all defaults")
All six defaults below are accepted as written: a $600 cap per run, 12 cases growing to 20, X = 20%
(the second rule stays off), on-demand runs with a change flag, vanilla Claude Code as the control, 3
repeats.

1. **Budget for one full run:** default a $600 list-price-equivalent cap (estimate about $480),
   spread over days by the $200/day cap.
2. **Golden-set size:** default to start at 12, grow to 20, and trend toward layer-goals' ~30.
   Fewer than 12 can't tell anything but huge differences apart.
3. **X% for adopting model-judged routing (and for iStack against the control):** default 20%,
   about the smallest saving 12 cases can confirm. A second rule, adopting the judge if it
   resolves at least 2 more cases at up to +20% cost, is offered but not on by default.
4. **When to run:** default on demand. The report flags when routing, a prompt, the model or
   Claude Code has changed since the last run. Layer-goals' done-when 3 says re-run automatically
   on every change; at about $480 a run, this plan proposes the flag instead.
5. **The control's setup:** default vanilla Claude Code (clean config, repo files only), per
   layer-goals' "nothing else from iStack". A later arm could test the user's usual setup (global
   CLAUDE.md and skills), which is their real alternative to iStack.
6. **Repeats:** default 3. Two cut the cost by a third but halve what pass^k can show.

## Sources
- SWE-bench harness: FAIL_TO_PASS and PASS_TO_PASS grading in containers.
  https://www.swebench.com/SWE-bench/reference/harness/
- OpenAI, "Introducing SWE-bench Verified" (2024-08-13): underspecified issues, and tests that
  reject valid fixes. https://openai.com/index/introducing-swe-bench-verified/
- Chen et al., "Evaluating Large Language Models Trained on Code" (2021): the pass@k estimator.
  https://arxiv.org/abs/2107.03374
- Anthropic, "Demystifying evals for AI agents": pass@k against pass^k; outcome over path; one
  isolated judge per dimension with an "unknown" option.
  https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- Miller, "Adding Error Bars to Evals" (2024): paired differences, clustered standard errors,
  power analysis. https://arxiv.org/abs/2411.00640
- Bjarnason et al., "On Randomness in Agentic Evals" (2026): single-run noise and run counts.
  https://arxiv.org/html/2602.07150v2
- Kapoor et al., "AI Agents That Matter" (2024): cost-controlled evaluation, simple baselines.
  https://arxiv.org/abs/2407.01502. HAL (ICLR 2026): https://arxiv.org/abs/2510.11977
- Zheng et al., "Judging LLM-as-a-Judge" (NeurIPS 2023): position, verbosity and
  self-enhancement bias. https://arxiv.org/abs/2306.05685
- Fagerland et al. (2013), on the McNemar test for small paired samples (exact against mid-p).
  https://bmcmedresmethodol.biomedcentral.com/articles/10.1186/1471-2288-13-91
- Cursor, "Reward hacking in coding benchmarks" (2026-06-25): upstream lookup and git-history
  leaks, and a strict harness. https://cursor.com/blog/reward-hacking-coding-benchmarks
- LangChain, Open SWE router A/B: a live cost A/B, where "not significant" is not equivalence.
  https://www.langchain.com/blog/how-to-build-a-model-router-in-the-harness
- `research_notes/iStack software factory landscape/08_measurement_benchmarks.md`

## Log
- 2026-12-25: Two big tickets (`tickets-to-approval`, `evidence-page`), graded part by part and reported
  apart. Their caps are size M's, as no larger size has a budget, so the most a full run may spend rises by
  two M tickets × 3 repeats × 2 arms: name them with `--cases` to run them alone. Two others were built and
  dropped (PRs #125 and #131). Until 99837d44, Alfred's `file-drafts.sh` now and then called a match missing,
  and about 14 test files of their base suites run it, so some one suite run in ten failed whatever the
  attempt did. For newer cases: take a base with that fix, and expect a few base tests that can't pass in
  grading's sandbox (one installs from the registry, one looks for the word "control" in all paths, so it
  fails that arm only); only a whole run in the container shows them. The secret scan no longer voids an
  attempt for what a file held at the base commit already (`_authToken=` in `docs/architecture.md`).
- 2026-12-22: Four cases replaced (`conductor-approval-2`, `conductor-routing-2`,
  `conductor-store-2`, `port-flake-2`; the old ones are in `bench/golden/retired/`). Their suites
  held a known flaky test, "switching a fresh store to WAL > waits out another process's write lock
  instead of failing", which could fail correct work. It is now in their `flaky_tests`. It is the
  likely cause of the unexplained `conductor-routing` failure of 2026-12-19 below.
- 2026-12-21: The reviewer is wired in (#96): a run's attempts that pass every other check get the
  verdict of the reviewer that judges real PRs, given the ticket, the diff and the code, blind to
  the arm (`engine/src/bench/judge.ts`; architecture, "Benchmark runs"). The smoke run's cap now
  covers its reviews ($21).
- 2026-12-19: One unexplained suite failure while proving the container: `conductor-routing`'s suite
  failed on its untouched base commit in the 4 GB trial of run 50575226451 (arm64), 1 of about 160
  golden gradings. The log was filtered, so the test isn't known. The lead is its first error,
  `expected 1 to be +0`: at that commit only `conductor-concurrency.test.ts` checks that a process
  exited 0. 300 local tries of that race and 30 more gradings didn't repeat it. Grading logs now
  keep the test's name.
- 2026-12-19: Runs moved into a Linux container (#92): `bench/container/run.sh run`. The first
  smoke run couldn't mean anything: nothing was preinstalled, graded suites had no 127.0.0.1,
  and one arm alone was refused its retry by the run cap. Now both arms get the conductor's
  preinstall, loopback works for agents and graded tests, grading keeps its output, skipped
  retries are recorded, and the report says "Inconclusive" instead of deciding from such a run.
  `cli.ts run` refuses outside the container. Grading also no longer runs a git filter that graded
  code planted in its checkout, which ran outside the sandbox.
- 2026-12-18: PR #81's review fixed: grading runs install and tests in a macOS `sandbox-exec`
  profile (no reads under the home folders but its own folder, writes only there, network only
  to registry.npmjs.org for install, via a local proxy) and refuses to run without it; the secret
  scan runs on an attempt's commits before grading; leftover processes are swept before grading;
  Ctrl-C stops a run cleanly; launch failures leave an `error` line; `--repo`, `--golden` and
  `--root` must be inside the home folder. The run cap can overspend by about one message per
  running attempt.
- 2026-12-18: PR #81's re-check fixed: the grading profile starts from `deny default` (with
  `allow default`, `open -a` launched apps outside the sandbox), with Launch Services, Apple
  events, the pasteboard and nsurlsessiond denied by name; installs ignore lifecycle scripts;
  grading's commands run in their own process groups, swept afterwards and stopped with the run;
  a second Ctrl-C is handled. Known gaps: a daemon that leaves its folders and closes its files
  survives, and tests get no network, so a suite that serves on 127.0.0.1 fails.
- 2026-12-18: Phase 2 harness built (#77): `node engine/src/bench/cli.ts run`. The isolation proofs
  run e2e against a fake `claude` (`engine/test/bench-harness.test.ts`). Not yet: the reviewer
  judge (every verdict is `unknown`), the $200/day check, and driving arm (a) through the
  conductor's ticket store and Runner (it reuses their routing, brief, flags, sandbox and clone
  checks instead, since the Runner pushes and opens PRs on GitHub).
- 2026-12-17: Plan drafted. The repo has 17 merged PRs, about 8–10 of them usable as golden
  cases, so the first run waits for conductor phase 5's tickets. The ledger's review minutes are
  null on every row so far, so the primary metric needs the bench review timer (phase 3).
