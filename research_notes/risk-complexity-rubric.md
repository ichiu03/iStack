# Risk and complexity rubric, starting routing defaults, and the benchmark that replaces them

Research for issue #2, as of 2026-12-17. Sources are listed at the end with their publication
dates; `[n]` in the text points to them. Where a source shows no date, the list says so and gives
the date it was read.

**Summary.**
- Part 1 is a rubric for rating each ticket's risk (how bad a mistake would be) and complexity
  (how much the worker has to work out). Part 1 stands on its own, so it can go to a rater as it is.
- Alfred should set complexity at intake, as it does risk. The conductor then recounts the
  mechanical signals in shadow mode.
- Effort follows complexity as well as risk. Agent and model follow risk, ticket type and
  complexity.
- The public evidence is good enough for starting defaults, not for a ranking of agents. Part 6
  designs the shadow-mode benchmark that replaces the defaults with iStack's own outcomes.

---

<!-- rubric:start -->
## Part 1. The rubric (self-contained; give this part to a rater as it is)

You are rating one iStack ticket on two separate scales: **risk** and **complexity**, each low,
medium or high.
- Rate from what the ticket asks for: its Type, Goal, Done criteria, Scope, Decisions and Files
  likely touched.
- If the ticket already states a Risk, Size, Effort or Tier, ignore it and rate the work yourself.
  Those fields may predate this rubric.
- Risk and complexity are independent. A one-line change can be high risk, and a hard change can
  be low risk.

### Risk: how bad is it if the change is wrong?

| Level | One-line definition | iStack examples |
|---|---|---|
| **high** | A mistake could expose secrets or access, lose or corrupt data, break something outside this repo, or change the machinery that judges and ships changes. | Adding or editing any GitHub Actions workflow (it runs with a repo token on a public repo and can weaken a check). Editing `.istack/risk.yaml`. The conductor's allowed-actions list for workers. A schema change or deletion in the ticket store or ledger. |
| **medium** | Changes how iStack behaves, and a mistake would be caught by tests or review and undone by a revert. | Routing code in the conductor. An edit to Alfred's skill prompt. Adding a dependency to the app. Changing or deleting an existing test. Changing the issue form's fields, which the conductor and label sync parse. |
| **low** | Changes nothing that runs or is parsed: text people read, or a value nothing depends on yet. | A research report like this one. A wording fix in `docs/vision.md`. A README section. A copy change in the app. |

**How to rate risk**
1. **Path rules.** Check every file the ticket creates or changes.
   - **High:** any file under `.github/workflows/` (new or changed, however small), and
     `.istack/risk.yaml`.
   - **Medium:** `AGENTS.md`, `.istack/agents.yaml`, agent prompts and skills (`.claude/skills/**`,
     `CLAUDE.md`), and `.github/ISSUE_TEMPLATE/**`.
2. **Area rules.** Check what the change does.
   - **High:**
     - auth and security
     - payments
     - data or schema migrations, or data deletion
     - public APIs
     - secrets and tokens
     - infrastructure, including CI
     - sending, posting or publishing data where others can read it
   - **Medium:**
     - any other behaviour change (code, scripts, prompts)
     - new dependencies
     - changes spread across several areas
     - changing or deleting an existing test

     New tests for new code don't raise risk by themselves.
   - **Low:**
     - docs and copy
     - templates of plain text that nothing executes or parses
     - config values nothing reads yet
     - research reports
     - small isolated cleanups
3. **Take the highest match.** If you are still torn between two levels after steps 1 and 2, take
   the higher one.

Data that stays on the local machine is not "sent" or "published". A file that a mistake could
leave committable is medium, not high, because nothing leaves the machine without a further
action. Opening the worker's own PR is the normal delivery step, not publishing.
A PR template is low: agents fill it in, but it doesn't tell them how to work.

### Complexity: how much does the worker have to work out?

Complexity is not size. Size (S, M, L) is the time and spend budget. Complexity is how much
design, case handling and uncertainty the work carries.

| Level | One-line definition | iStack examples |
|---|---|---|
| **high** | The worker must design a structure and make it handle many cases against outside systems or state, and some of it can't be checked locally. | Conductor phase 4: headless dispatch, budget kills, process supervision and the daily cap. The conductor's ticket store with GitHub sync: schema design, idempotent re-sync and restart recovery. |
| **medium** | The approach is mostly set, but the worker must get several behaviours, files or moving parts right. | Conductor phase 2: routing from `agents.yaml` with first-match rules, fallbacks and effort clamping. A research report with a defined outline and an independent check, like this ticket. |
| **low** | The done criteria fix the output, and what's left is wording or a mechanical edit checked locally. | Changing a budget value in `agents.yaml`. Fixing a stale paragraph in `docs/architecture.md`. Adding a label to the repo's label set. |

**How to rate complexity.** Score these five signals from the ticket text.

| Signal | Points | Present when |
|---|---|---|
| **A. Open design** | 2 | The worker must design a structure the ticket leaves open: a data model, schema, algorithm, module layout, mapping between two formats, state machine, or the outline of a report. These don't count: wording, layout and placeholder choices, choosing between options the ticket names, and how to code one check. |
| **B. Many behaviours** | 1 | The done criteria name four or more distinct behaviours or cases the change must handle, such as accepted and rejected inputs, edge cases, triggers, or who it applies to. Content requirements ("the file has these headings", "the text says X") don't count. |
| **C. Moving parts** | 1 | The change spans three or more files of different kinds (for example a script, its test and a prompt), or changes two or more existing components. |
| **D. Outside systems or persisted state** | 1 | Correctness depends on how a remote service or event system behaves (the GitHub API and events, vendor CLIs and services), on child processes, or on state that must hold across runs (idempotent re-runs, updating in place, no duplicates, concurrency). Local file and git operations on the worker's own machine don't count, including a local file that grows across runs. |
| **E. Hard to verify** | 1 | At least one done criterion can only be checked live, after merge, or by the user, not by the worker from its branch. Checks the worker runs on its own PR before merge count as from its branch. |

Add up the points.
- **High:** 4 or more points, and A is present.
- **Medium:** 2 or more points otherwise. Without A, the most a ticket reaches is medium.
- **Low:** 0 or 1 point.

### Output

For each ticket, give one row:

| Ticket | Risk | Risk rule that decided it | Complexity | Signals present (points) |
|---|---|---|---|---|
| path | low/medium/high | e.g. "path: `.github/workflows/`" or "area: behaviour change" | low/medium/high | e.g. "B, C, E (3)" |
<!-- rubric:end -->

---

## Part 2. Should complexity be set at intake or derived later?

**Recommendation: Alfred sets complexity at intake with the rubric, like risk, and files it as a
`complexity:` label.**
- The ticket records which signals were present.
- The conductor recounts signals B to E from the ticket text with plain code, in shadow mode. It
  logs any disagreement and doesn't override Alfred.

**Reasons**
- **Routing needs complexity before any code exists.** The conductor picks the agent and effort at
  dispatch. A rating derived from the diff arrives after the money is spent.
- **Alfred already does the reading.** At intake it has the goal, the done criteria and a cold
  read. The signal that matters most, open design (A), is judgment about what the ticket leaves
  open. Plain code can't count it, and a conductor model call at every dispatch goes against the
  vision's "calls a model only at decision points".
- **The user sees the rating at approval** and can correct it there. Each correction is a free
  ground-truth label for the benchmark in Part 6.
- **It stays cheap to switch.** Signals B to E are countable from the ticket text, so the derived
  version can run in shadow from day one.

**There is a tension with Layer 2.** `docs/plans/layer-goals.md` says uncertainty is "derived, not
hand-set", and complexity overlaps with uncertainty. The issue leaves this call to the research.
The shadow recount keeps the derived path open.

**What would make it switch to derived**
- The derived score (B to E only, with no Alfred judgment) does as well as Alfred's label on the
  Part 6 benchmark. "As well" means agreement with the user's call at approval, and prediction of
  rework, over about 100 tickets.
- Or the user corrects Alfred's complexity on more than 1 ticket in 5 over 30 tickets, a sign that
  the judgment isn't adding value.

In either case, move complexity to the conductor and drop signal A, or keep A as Alfred's
override only.

## Part 3. Starting routing defaults

The conductor matches ticket labels. Effort and agent are chosen separately, as the phase 2 code
already does.

### Effort (low, medium or high, never higher)

| Condition (first that applies) | Effort | Basis |
|---|---|---|
| A retry after a failed attempt | one level up from the last attempt, capped at high | User decision (Layer 3). Anthropic: if reasoning looks shallow, "raise effort rather than prompting around it" [2] |
| Risk high, or complexity high | high | Anthropic positions `high` for "complex reasoning, difficult coding problems" [2]. High risk is the user's decision (Layer 3) |
| Complexity low, risk low and size S | low | Anthropic: low is for "simpler tasks that need the best speed and lowest costs" [2]. At low, a model is "more likely to … skip a check" on long agent tasks [2], so keep low for short, locally checked work |
| Everything else | medium | Medium is Opus 5.5's own default [2]. Anthropic's agentic guidance: "start with medium for well-specified tasks and move to high for harder or longer ones" (written for Sonnet 5.5) [2] |
| Size L | no run: back to the user to split, reason "too big" | User decision (conductor v1). Devin's docs size a delegable task at "three hours or less" of human work [6] |

### Agent and model (first match wins; every row names a fallback)

The agents and model ids come only from `.istack/agents.yaml`:
- `claude-code`: `claude-opus-5-5` (default) and `claude-fable-5-2` (hard_design)
- `codex`: `astra` (GPT-6.3 Astra) and `sol` (GPT-6.2 Sol)
- `devin`: `devin` (off)

| # | Match | Agent / model | Fallback | Why, with dated sources |
|---|---|---|---|---|
| 1 | risk high | claude-code / claude-opus-5-5 | codex / astra | High-risk work stays in the local worktree, where the conductor enforces the allowed-actions list and the user walks through the result (conductor v1). Anthropic recommends Opus 5.5 "for most everyday coding" (2026-11-09) [1]. No public source shows either vendor is safer on risky changes (gap) |
| 2 | type migration, risk low | codex / astra | claude-code / claude-opus-5-5 | GPT-6.3 Astra leads Fable 5.2 on Vals Code Migration, 89.6% vs 85.8%. These are vendor-reported figures run by OpenAI (2026-12-12) [4]. This keeps the user's own example rule |
| 3 | type research, complexity high | claude-code / claude-fable-5-2 | codex / astra | Anthropic positions Fable 5.2 for "large, loosely defined problems" (2026-11-09) [1]. It is level with Astra on the Artificial Analysis index but costs about 4x more per task ($26.54 vs $6.13) and takes about 3.6x longer (2026-12-12) [4]. So reserve it for the hardest open work |
| 4 | complexity low, risk low, size S | codex / sol | claude-code / claude-opus-5-5 | OpenAI lists GPT-6.2 Sol for "everyday coding" at lower cost than Astra (undated page, read 2026-12-17) [3]. Sol's API price is about a quarter of Astra's per token [5] (undated page) |
| 5 | default (everything else) | claude-code / claude-opus-5-5 | codex / astra | Anthropic recommends Opus 5.5 for everyday coding (2026-11-09) [1]. Practitioners name Claude Code the default for multi-file work (Dec 2026 roundups, via research notes 05) [7]. One counter-source makes Astra the default for general agentic coding on cost, calling coding "a tie" (2026-12-12) [4]. Sources disagree, so the ledger decides (Part 6) |

**Devin (registered, off).**
- **Docs:** Devin's own docs say it suits tasks with "clear success criteria" such as tests or CI,
  sized at "three hours or less" (undated page, read 2026-12-17) [6]. They say it does worse on
  tasks without a defined endpoint.
- **Practitioners:** reviewers rate it the most autonomous agent, but expensive and unpredictable
  on vague tickets. A bug fix cost $4.50 to $6.75, against $0.20 to $1 on Codex (Techsy, updated
  2026-12-09) [8].
- **If switched on:** it fits as a fallback for rows 2 and 4, and for low-risk bugfix tickets with
  test-checkable criteria. It doesn't fit high-complexity or research work.

**Until the Codex adapter ships (conductor v1),** rows 2 and 4 fall back to Claude Code, and the
routing reason says so.

## Part 4. Where this agrees and disagrees with phase 2's defaults

| Phase 2 default | Finding |
|---|---|
| Effort medium by default | **Agrees.** It is Opus 5.5's own API default [2] |
| High for high risk | **Agrees, with a caveat.** Effort buys reasoning depth, not safety [2]. For high-risk tickets, protection comes from plan approval, a strong review and a walkthrough. Keep the user's rule; the ledger can test whether high paid off on high-risk, low-complexity work |
| High for retries | **Agrees** [2]. No public data on retry effort specifically (gap) |
| (no complexity input) | **Differs.** Phase 2 has no complexity label. Complexity high should also raise effort to high, and it is the main reason to pick a stronger model (row 3) |
| Low for small chores | **Differs in its condition.** Use "S, complexity low, risk low", whatever the type. An S chore that touches a workflow is high risk and should not run at low. An S docs ticket with low complexity can run at low |
| One effort scale for every agent | **Differs.** Effort levels aren't comparable across vendors. Opus 5.5 defaults to medium [2]. OpenAI's Codex model page suggests starting Astra at its lightest level and raising it for "deeper planning" [3]. Mapping iStack's medium to the same word on both vendors may overspend on Codex. Suggest a per-agent effort map (Part 7) |
| Size L goes back to the user | **Agrees.** Devin's "three hours or less" [6]. Only about 9% of SWE-bench Verified tasks were rated over an hour for an engineer (2024-08-13) [9] |
| First match wins, with a fallback when an agent is off or has no adapter | **Agrees.** Two rule-order notes: keep risk high first; the cheap row must require risk low so it can't catch a high-risk S chore |

## Part 5. The five practice tickets, rated with Part 1

These are the files under `docs/proof/alfred-v1/drafts/` rated, the `01-` and `02-` tickets only.
No `notes.md` was read.

| # | Ticket | Risk | Rule | Complexity | Signals (points) |
|---|---|---|---|---|---|
| 1 | `runA/2026-12-16-pr-template/01-pr-template.md` | low | area: a plain-text template nothing executes | low | none (0) |
| 2 | `runB/2026-12-16-triage-log/01-triage-log.md` | medium | path: `.claude/skills/**`; area: behaviour change (new script) | medium | B, C, E (3) |
| 3 | `runC/2026-12-16-readiness-action/01-readiness-label-sync.md` | high | path: `.github/workflows/` | high | A, B, C, D, E (6) |
| 4 | `runC/2026-12-16-readiness-action/02-retro-comment-on-close.md` | high | path: `.github/workflows/` | medium | B, D, E (3) |
| 5 | `runD/2026-12-16-pr-template/01-pr-template.md` | low | area: a plain-text template nothing executes | low | none (0) |

**One-line reasons**
1. **runA:** one Markdown template, every section fixed by the criteria, all checks local.
2. **runB:**
   - **Risk:** it changes Alfred's prompt and adds a script. The log stays local, so it isn't high.
   - **Complexity:** a script, its test and a prompt edit; six or more cases; the user does the
     real run. The design is decided, so A is absent.
3. **runC 01:**
   - **Risk:** a new issue-triggered workflow that writes labels on a public repo.
   - **Complexity:** the worker designs the scoring and label mapping; GitHub events and
     update-in-place; live checks only after merge.
4. **runC 02:**
   - **Risk:** still a workflow, so high by the path rule, even though it only posts a fixed
     comment.
   - **Complexity:** six cases and no duplicate on re-close, live-only checks, one file and no
     open design.
5. **runD:** same as runA.

**Where these differ from the levels Alfred wrote in the tickets**
- runB: Alfred said low; the rubric says medium. Alfred's ticket counted "a local file and a
  prompt edit" as low, but a skill-prompt edit plus a new script is a behaviour change.
- runC 01: Alfred said medium; the rubric says high, because `.istack/risk.yaml` already lists
  `.github/workflows/**` as high.
- runC 02: Alfred said low; the rubric says high, for the same reason.

So Alfred's intake ratings did not apply the path rules in `risk.yaml`. **Fix in progress** in a
separate PR to Alfred's skill.

### Independent check by a fresh agent

The fresh agent was given only Part 1 (between the `rubric:start` and `rubric:end` markers) and
the five ticket files, with no `notes.md`. Agreement counts exact matches on the three levels. The
target is at least 4 of 5 on each scale.

**Setup.** The orchestrator ran a fresh agent on the rubric as committed in 25edf62 (89 lines).
- The agent saw the five tickets renamed ticket-1 to ticket-5, in the order above.
- It got no `notes.md` and no other part of this report.
- It was told to ignore the risk each ticket states.

| # | Ticket | Fresh risk | Fresh complexity | Fresh signals | Risk match | Complexity match |
|---|---|---|---|---|---|---|
| 1 | runA 01 | low | low | none (0) | yes | yes |
| 2 | runB 01 | medium | medium | B, C, E (3) | yes | yes |
| 3 | runC 01 | high | high | A, B, C, D, E (6) | yes | yes |
| 4 | runC 02 | high | medium | B, D, E (3) | yes | yes |
| 5 | runD 01 | low | low | none (0) | yes | yes |

**Agreement: risk 5/5, complexity 5/5 (target 4/5 each). The check passes.** The signals matched
too.

**Ambiguities the fresh rater raised**
1. **PR template.** Is it text that steers agents (a prompt, so medium) or plain text nothing
   parses (low)?
2. **The worker's own PR.** Does opening it count as "posting where others can read it"? The
   rater treated it as the normal delivery step.
3. **Signal A, partly decided.** Does a design that is partly decided still count as open design?
4. **Signal E, the worker's own PR.** Do checks run on it before merge count as local?
5. **Signal D, a growing local file.** Does a local file that keeps growing across runs count as
   persisted state?
6. **Signal B, templates.** How do content requirements count for templates that handle several
   states?
7. **Private data.** Private data one commit away from public isn't covered by the "secrets" area
   rule.

**Fixes made after the check.** These are one-line fixes to Part 1, made after the check ran. The
check ran on the earlier text in 25edf62.
- **For 1:** a PR template is low.
- **For 2:** opening the worker's own PR is delivery, not publishing.
- **For 4:** checks on the worker's own PR before merge count as from its branch.
- **For 5:** a local file growing across runs doesn't count for D.

All four state how both raters had already read the rubric, so they shouldn't change any rating.

**Open rubric gaps**
- **3 and 6** need more than a line. Record them, and let disagreements at approval show whether
  they matter.
- **7** is partly covered by the existing note: a file that a mistake could leave committable is
  medium. A dedicated "private data" area rule could go into `risk.yaml` if the ledger shows
  escapes.

## Part 6. The benchmark that replaces the starting defaults

**Two questions.**
1. Which ratings predict outcomes better: plain rules, or model judgment? (The user's shadow-mode
   decision, Layer 3.)
2. For each rating, which agent, model and effort gives clean merges at the lowest cost and time?

### Shadow mode: every ticket is rated three or four ways, side by side

| Rater | Risk | Complexity | When |
|---|---|---|---|
| **Rules** (plain code, no model) | Path and area rules from `risk.yaml` applied to Type and Files likely touched | Signals B to E counted from the ticket text; A treated as absent | at filing |
| **Model** (Alfred, using Part 1) | yes | yes | at filing; this is the label that routes |
| **User** | their level if they change it at approval, otherwise "accepted" | same | at approval |
| **Diff** (plain code) | the path rules re-run on the files actually changed | files changed and the number of review rounds | at merge |

Only the model's label routes. The others are logged.

### What each ledger row records (one row per attempt)

- **Ticket:** ticket id, attempt number, type, size.
- **Ratings:** each rater's risk and complexity, and the signals present.
- **Route:**
  - the matched rule name, agent, model and effort
  - whether the fallback was used, and why
  - whether the user reassigned the agent or changed the effort at approval
- **Cost and time:**
  - tokens in, out and cached
  - dollar cost (API list-price equivalent for plan-share agents)
  - wall-clock minutes
  - the user's review minutes
- **Outcome:** merged, failed or abandoned.
- **Filled in later:**
  - clean merge: first attempt, no changes requested, not reopened, and no fix to the same files
    within 14 days (the retro definition)
  - rework count: change requests plus follow-up fix PRs
  - escaped defect: a revert or hotfix touching the PR's files within 14 days, or a bug traced
    back to it
  - the failure-layer tag: ticket, route, agent run or QA miss

### Outcomes compared

These are per rating level and per rater: clean merge rate, rework, escaped defects, cost per
merged ticket, and time (wall clock plus the user's minutes).

**A good risk rater shows a clear gradient:**
- Bad outcomes (rework or escaped defects) rise from low to high.
- Few bad outcomes land in tickets the rater called low.

**A good complexity rater shows the same gradient for:**
- attempts
- rework
- cost

**How the raters are compared**
- **Only tickets where two raters disagree are informative.**
- On those, the rater whose level matches the user's final call scores a point.
- Later, as outcomes arrive, the rater that put a bad-outcome ticket at the higher level scores a
  point. A sign test on the discordant tickets settles it.

Agent and effort defaults are compared within each (risk, complexity) cell: clean merge rate,
cost and time per agent and effort.

### How many tickets before a switch is justified (a reasoned estimate)

**Assumptions**
- The rules and the model disagree on about 1 ticket in 4. This is a guess: the five practice
  tickets disagreed with Alfred on 3 of 5 risk labels, but the rubric should narrow that.
- About 10% of tickets end in rework or an escaped defect, early on. The vision's target is 5%.

**Stage 1: switch on agreement with the user's calls, after about 100 tickets.**
- Every discordant ticket has a ground truth at once: the user's call at approval.
- A sign test needs about 25 discordant tickets to tell a 70/30 split from chance. 18 of 25 gives
  p ≈ 0.04, two-sided.
- At a 25% disagreement rate, that is about 100 tickets.
- This matches the vision's "about 100 logged outcomes" before learned routing.

**Stage 2: confirm on outcomes before removing the rules backstop for high risk, after roughly
400 to 600 tickets.**
- Only discordant tickets with a bad outcome count: about 25% × 10% = 2.5% of tickets.
- 10 to 15 such events give a usable sign test.
- At iStack's volume, that likely takes many months.
- Until then, keep the path rules as a floor: the model may raise a rule's risk level, never lower
  it.

**Agent and effort defaults**
- **Cost and time differences** are large and continuous. They show up after about 30 merged
  tickets per arm in a cell. On those, switch when one arm is at least 30% cheaper or faster and
  its clean-merge rate is not visibly worse.
- **Quality differences** need far more. With 30 tasks, only gaps of about 15 to 20 points are
  real [10][11].
- So quality-driven switches go through the golden set: 30 past tickets, 3 paired runs each, on
  every routing or model change [11][12].
- To generate paired data cheaply, randomize effort (medium against high) on medium-complexity
  tickets, as LangChain did for routing tiers [13].

## Part 7. Proposed edits (suggestions only; none applied)

### `.istack/risk.yaml`
- **Medium paths:** add `.claude/skills/**`, `CLAUDE.md` and `.github/ISSUE_TEMPLATE/**`. These
  change agent behaviour, or the fields the conductor parses.
- **"any test change":** reword it to "changing or deleting an existing test". New tests for new
  code shouldn't raise risk, and the test-diff rule already watches weakened tests.
- **"migrations":** reword it to "data or schema migrations", so a `type: migration` code upgrade
  isn't automatically high.
- **Data exposure:** add to high "sending, posting or publishing data where others can read it",
  with the note that local-only data is not sent.
- **Workflows:** keep `.github/workflows/**` high, knowingly. It makes even a 30-line
  comment-posting workflow a plan-approval and walkthrough ticket. That costs little, and the
  workflow holds a write token on a public repo [14].
- **Complexity:** add a `complexity:` block holding the five signals, their points and the
  thresholds, so the conductor's shadow recount and Alfred read the same rules.

### `.istack/agents.yaml`
- **Effort:** add an `effort` rule block as in Part 3. Low applies only for S, complexity low and
  risk low; high applies for risk high, complexity high or a retry.
- **Per-agent effort map:** add one, starting as identity, with a note that Codex's own guidance
  starts Astra lighter [3]. The ledger tunes it.
- **Rule changes:**
  - Add a `match: {type: research, complexity: high}` rule routing to `claude-code` /
    `hard_design`, ahead of `research-to-claude`.
  - Change `small-mechanical-to-cheap` to match `{size: S, complexity: low, risk: low}` instead of
    a list of types.
  - Add a size-L rule: route to no agent, with the reason "too big".
- **Devin:** add a note under `strengths`: verifiable criteria, three hours or less [6].

### The ticket form (`.github/ISSUE_TEMPLATE/`)
- Add a **Complexity** dropdown (low, medium or high) and a **Complexity reason** field listing the
  signals present, next to Risk and Risk reason.
- Add the `complexity:` label prefix to the label set. The label-sync Action (runC 01's ticket)
  would then sync six prefixes, not five.
- Alfred's skill should apply Part 1, including the `risk.yaml` path rules it missed on the
  practice tickets. The fix for the missed workflow paths is in progress, in a separate PR.

## Gaps and sources not reached

- **Vercel's risk-tiered merge post.** It returned HTTP 404 again on 2026-12-17. The figures from
  the earlier research (58% merged without human review, and 671 low-risk PRs with zero reverts)
  are from a search snippet and are self-reported [15].
- **Safety by vendor.** No public source compares agents on security-sensitive or high-risk
  changes. Row 1's choice rests on local isolation and harness control, not on evidence that one
  model is safer.
- **Retry effort.** No public data on whether raising effort on a retry helps more than changing
  agent.
- **Undated pages.** The Codex models page [3], Anthropic's effort page [2], Devin's docs [6] and
  GitHub's agent guidance [16] carry no publication date. They were read on 2026-12-17 and reflect
  that day.
- **Benchmark independence.** There is no independent (non-vendor) migration or architecture
  benchmark for GPT-6.3 Astra yet [4]. The Vals figures are OpenAI's.
- **Opus 5.5 on migrations.** The earlier research quotes 80.5% from a third-party page of unknown
  date. It is not used here.
- **The disagreement rate is a guess.** The sample-size estimate in Part 6 depends on it. Measure
  it in the first 30 tickets and redo the arithmetic.
- **Cost.** No paid trials were run.

## Sources

1. Anthropic, "Claude Fable" model page. Fable 5.2 was announced **2026-11-09**. Read 2026-12-17. https://anthropic.com/claude/fable
2. Anthropic, "Effort" (Claude Platform docs). **No date on the page**; read 2026-12-17. https://platform.claude.com/docs/en/build-with-claude/effort
3. OpenAI, Codex models page. **No publication date**; its latest change note is dated 2026-12-02. Read 2026-12-17. https://learn.chatgpt.com/docs/models.md
4. DataCamp, "GPT-6.3 Astra vs Claude Fable 5.2", published **2026-12-12**. Read 2026-12-17. Its benchmark rows are vendor-reported. https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2
5. OpenAI, Codex pricing. **No date on the page**; cited via `research_notes/iStack software factory landscape/05_worker_agents.md` (read 2026-12-16). https://learn.chatgpt.com/docs/pricing
6. Cognition, "When to use Devin" (Devin docs). **No date on the page**; read 2026-12-17. https://docs.devin.ai/essential-guidelines/when-to-use-devin
7. AIToolsReview and Firecrawl roundups, **December 2026**, exact days not given. Cited via research notes 05. https://aitoolsreview.co.uk/insights/best-ai-coding-agents ; https://www.firecrawl.dev/blog/best-ai-coding-agents
8. Techsy, "Background coding agents compared", updated **2026-12-09**. The pricing data dates from April 2026. Cited via research notes 05. https://techsy.io/en/blog/background-coding-agents-compared
9. OpenAI, "Introducing SWE-bench Verified", **2024-08-13**. The difficulty buckets are under 15 minutes, 15 minutes to 1 hour, 1 to 4 hours, and over 4 hours. Shares (39% / 52% / 8% / under 1%) are from search summaries of the post and Epoch AI. https://openai.com/index/introducing-swe-bench-verified/
10. Bjarnason, Silva and Monperrus, "On Randomness in Agentic Evals", arXiv 2602.07150 v2, **2026-03-23**. Cited via research notes 08. https://arxiv.org/html/2602.07150v2
11. `research_notes/iStack software factory landscape/08_measurement_benchmarks.md`, sections 3 and 6, **2026-12-16**. Gives the sample-size rules of thumb for 30-task sets (its own extrapolation).
12. Anthropic, "Demystifying evals for AI agents", **2026-01-09**. Cited via research notes 08. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
13. LangChain, "How to build a model router in the harness". The date shows only "Sep", with no year. Cited via research notes 08. https://www.langchain.com/blog/how-to-build-a-model-router-in-the-harness
14. GitHub blog, "Four tips to keep your GitHub Actions workflows secure", **2023-08-09**. On untrusted event input and token permissions. https://github.blog/2023-08-09-four-tips-to-keep-your-github-actions-workflows-secure/
15. Vercel, "58% of PRs in our largest monorepo merge without human review". **Date unknown**: the page returned 404 on 2026-12-16 and 2026-12-17. https://vercel.com/blog/58-percent-of-prs-in-our-largest-monorepo-merge-without-human-review
16. GitHub Docs, "Get the best results from Copilot cloud agent". **No date on the page**; read 2026-12-17. It lists "tasks involving security, personally identifiable information, authentication repercussions" and "incident response" as work to keep for humans. https://docs.github.com/en/copilot/tutorials/cloud-agent/get-the-best-results
17. Addy Osmani, "Software factories", **2026-07-20**. It says keep humans where "a wrong answer is expensive", naming auth, billing and public API contracts. https://addyosmani.com/blog/software-factories/
