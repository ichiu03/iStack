# Layer goals (from voice alignment with the user, 2026-12-16)

**Partly replaced.** Tickets have no size, runs have no budget of their own, and a ticket's agent may hand code to
helpers since 2026-12-24 (`istack-plus-pstack.md`). Where that plan or `docs/architecture.md` differs, it wins.

The user's own stated goals, layer by layer. Where this file conflicts with the research report, this file wins.

## Shape and stack (the user, 2026-12-16)

- **A desktop app is the one way in.** The user works through an Electron app (its own window, not a
  browser tab and not a command line): talking to Alfred by text box or voice, the toggles (voice
  mode, agents on/off), approvals. It is lean on purpose so iStack doesn't eat startup time.
- **A background engine does the work.** It runs on the user's laptop, keeps tickets, the ledger and
  agent runs, and serves the app over a localhost port. The app starts it if it isn't running.
  Nothing is hosted. Any command-line entry points are for scripts and agents, not the user.
- **Stack:** TypeScript throughout, on Node. The ledger is a JSON Lines log (`~/.istack/ledger.jsonl`, the
  user's "just a log"); SQLite (built into Node) is for the conductor's state.
- **Order:** the UI moves near the front. Alfred stays a Claude Code skill for now and later moves
  inside the app.

## Layer 1: Alfred

**Goal:** Turn the user's brain dump, spoken or typed, into ready GitHub issues. Alfred decides
whether it needs to ask anything, asks until the readiness checklist passes, flags clashes with the
vision, and files the ticket or tickets. Alfred decides how many tickets a request needs: one task
may become several.

**Why:** The user won't write tickets by hand. Alfred pushes back when the user is wrong. Vague
tickets are where factories break, and agents rarely ask questions unprompted (complete specs merged
89% vs 60% for weak ones). Being grilled keeps the user sharp on what is being built. Most
requests are a brain dump, so Alfred always reframes the request, then grills until nothing is open;
how much he asks follows what is open (the user, 2026-12-22).

**Done when:** the user talks to Alfred about a real iStack feature and Alfred (1) reframes
it, and asks at most one confirming question when it is already clear, (2) pushes back at least once when the user is wrong, (3) files
tickets that pass all 13 readiness checklist items, and (4) an agent can start on those tickets
without asking the user anything.

**Form:** v1 is a Claude Code skill, talked to by voice or text; no app yet. Later the user wants their
own lean UI to see the whole process, watch what each agent is doing, and switch agents on and off.
Existing tools cover parts of this, but the user wants a version fitted to their own tools.

**Voice mode (the user, 2026-12-16):** a visible on/off toggle in the UI decides whether Alfred asks
questions as spoken prose (one at a time, no clickable options) or with on-screen options. Until the
UI exists, the same setting lives in a local file outside the repo, and the user flips it by telling
Alfred "voice on" or "voice off"; the UI toggle will later write that same setting.

## Layer 2: Tickets

**Goal:** Every piece of work is a GitHub issue in one fixed format. It gives the conductor enough to
route the work to the right agent, and gives the agent enough to work without asking, but no more.
Following "Unhobbling", the ticket states outcomes, not methods.

**Lean format (confirmed by the user):**
- Agent reads: goal, why, done criteria (each with how it's checked), in/out of scope, decisions
  already made, and links to context (not pasted dumps). No step-by-step method.
- Conductor reads (labels/fields): type, risk, complexity, size, files likely touched, depends-on.
  Alfred rates complexity at intake with the rubric in `research_notes/risk-complexity-rubric.md`
  (Part 1); the user can correct it at approval.
- Derived, not hand-set: independence (from files touched and dependencies) and uncertainty (from
  type and spread of the change).
- Deferred until measured: budget and agent hints.
- Fields earn their place: the ledger checks which ones predict a clean merge, and the rest get cut.
- Agent capabilities do not live in tickets. They live in the per-project agent registry
  (`agents.yaml`: on/off, strengths by ticket type, cost, limits), which the conductor matches
  against ticket labels. Tickets stay vendor-neutral, so adding or switching off an agent never
  means rewriting tickets.

**Why:** The user won't write tickets by hand. The conductor needs enough to delegate well, but extra
context bogs agents down, so give them the stage.

**Done when:** GitHub has an issue form with these fields and labels, and Alfred files into it. On three
test tickets of different types and risk levels, the conductor picks the right agent from the labels
alone, and an agent starts each ticket without asking the user anything. Expect the format to change
as iStack grows.

## Layer 3: Conductor

**Goal (confirmed):** One simple, reliable controller that tracks every ticket from filed to merged. It
picks an agent from the registry using plain rules, keeps each run within its time and token budget,
calls a model only for judgment calls (such as failure analysis), pauses for the user's plan
approval on medium and high-risk work, and logs every attempt's cost and outcome in the ledger.

**Also (confirmed):** ticket state lives in a database, not in an agent's context; every routing rule
names a fallback; after **two** failed attempts a ticket goes to the user (stricter than the global
three-round rule, by the user's choice); a daily spend cap (the $200/day setting) stops new runs;
agents get a way to report a broken task.

**Why:** Without it, the user is the router, watching every agent and tracking spend by hand. Plain
rules are predictable and cheap; a model running everything costs about 15x the tokens and loses
state when its context fills. Because every routing decision and outcome is logged, the user learns
which model is good at which kind of task, and the routing table improves from that evidence.

**Done when (confirmed):** three real tickets go from filed to merged with no hand-holding. Each goes
to the right agent from the registry; switching an agent off reroutes its ticket to the fallback; a
deliberately broken ticket comes back to the user after two failures; and the ledger shows the cost
and outcome of every attempt.

**Dispatch approval and routing reasons (user's idea):**
- Every routing decision carries a plain reason: the rule that matched and the registry facts behind
  it (e.g. "type migration, low risk → Codex/Astra; fallback Opus; Devin off"). It is shown at approval
  and stored in the ledger. A model writes a sentence only when a rule tie needs a judgment call.
- Confirmed: at first, every ticket waits for the user's one-tap
  approval (ticket, chosen agent, reason, budget; approve or reassign). Once the ledger shows routing
  is reliable, low-risk tickets go straight through and only medium and high-risk ones wait.

**Effort level (the user, 2026-12-16):** every run gets an effort level: low, medium or high, never
higher (above high is usually a waste). Medium is the default. High is chosen either by the user or by
the conductor's rules for hard or high-stakes tickets (e.g. high risk, design-heavy, or a retry after a
failure); low for mechanical work. The effort sits next to the agent in the routing reason, is stored in
the ledger so the benchmarks show whether high paid off, and the app lets the user pick it (low, medium,
high) alongside the agent, at dispatch approval or per ticket.
Replaced 2026-12-23 (`istack-plus-pstack.md`, layer 3): a ticket's complexity sets its effort, and risk no
longer does. A retry still thinks harder than the run before it.

**Risk levels (proposed starting defaults, pending the user's confirmation):** stored in a per-project
config file next to `agents.yaml` (e.g. `.istack/risk.yaml`), owned and edited by the user. Drafted by
Claude from the research: GitHub's guidance on poor fits for agents (auth, PII, incidents), Osmani's
"keep humans on auth, billing, public contracts", and risk-tiered merging at Vercel.
- High: auth and security, payments, migrations or data deletion, public APIs, secrets, infrastructure.
- Medium: other behaviour changes, new dependencies, changes across several areas, any test change.
- Low: docs, copy, config values, small isolated cleanups.
- The highest match wins, and when unsure, go up a level. Risk is estimated at the ticket stage and
  recalculated from the actual diff. A model only breaks ties.
- Open: the user wants more research on how to define risk. File it as a research ticket; until then
  these defaults apply, and the ledger tracks escaped defects by risk level to tune them.
- Benchmark (user's idea): rules vs. the model deciding risk. Run the model in shadow mode next to the
  rules, log both labels per ticket, and compare them against outcomes (escaped defects, reverts) and
  the user's own calls at approval. Whichever predicts better decides.

## Layer 4: Worker agents

**Goal (confirmed):** Every coding agent plugs in through the same thin adapter: ticket, repo, branch
and budget go in; PR, transcript and cost come out, so agents are swappable. One agent writes each
ticket, in its own isolated copy of the code. Agents get the ticket plus the project's rules file,
not extra context. Each brief states a budget, and agents can flag a broken ticket. At launch: Claude
Code (Opus; Fable for hard design) and Codex (Astra; Sol for cheap small tasks). Devin is registered
but off.

**Subagents:** workers may spin up subagents at their own judgment, never because a rule requires it
("Unhobbling": forced delegation added ~55% cost). They're good for reading and searching; the
worker stays the one writer on the ticket. Subagent tokens count toward the ticket's budget and
ledger row.

**Parallelism (clarified with the user):** "one writer" is per ticket, not per system, and applies to
every agent, not only Claude. Parallel work happens across independent tickets: many agents or
instances (e.g. several Devin sessions) can run at once, each on its own ticket in its own sandbox.
That's what the derived independence grade is for. What's avoided is several writers on the same
ticket or files at once; Cognition, Devin's maker, reports that parallel writers on one task still
fail.

**Why (confirmed, to revisit):** top models change monthly, so swapping must be cheap; independent
tickets run in parallel; two agents never edit the same code at once.

**In the user's words:** workers do the actual work, coding or research. Their scope is clean,
straightforward, measured and calculated. A research ticket returns a report instead of a PR, through
the same adapter.

**Done when (confirmed):** the Claude Code and Codex adapters each take the same ticket and return a
PR, transcript and ledger cost row; two independent tickets run at once without colliding; a run that
hits its hard budget stops cleanly; a broken ticket is flagged back rather than guessed at.

## Layer 5: PRs

**Goal (confirmed):** every PR uses one fixed template: what and why (linked to the ticket); each done
criterion with its proof; a proof table linking the CI run; screenshots or video from CI, not the
agent; test changes (every test added, changed or deleted, with a reason); risk and rollback; out of
scope. The test-changes section is the anti-gaming hook.

**Who writes tests (confirmed):** by default the worker writes the tests in the
same PR, and each one must be seen failing before the change (the global rule). CI runs them plus the
base branch's existing tests. Any edit or deletion of an existing test is blocked until the user
approves it. For high-risk tickets, a separate agent first writes the acceptance tests as their own
ticket, which blocks the implementation ticket. QA doesn't write tests; it runs and judges them.
Refinements discussed: refactors are exempt from fail-first (their tests pass before and after); if
the block on existing-test edits pulls the user in mostly for noise, the ledger shows it and the rule
loosens. One check at the end stays the default; if the ledger shows bugs slipping through at a
specific point, add a check there, not everywhere.

**Done when (confirmed):** a real agent PR arrives with all seven template sections filled, CI
attaches the proof itself, and a deliberately weakened test is blocked until the user approves it.

## Layer 6: QA

**Goal (confirmed):** every PR is checked in two steps. First, CI runs the new tests, the base
branch's existing tests, Playwright end-to-end tests and the test-change guard. Then one fresh AI
reviewer reads the code, the proof and the agent's transcript, and judges the work against the
ticket's goal. The user chooses the reviewer: a fresh-context Claude agent by default, or CodeRabbit or Greptile.
Repeat mistakes become permanent fixes, as high on this ladder as fits (the user, 2026-12-25: a
guide, not a strict order): the code itself, whose design and types leave no way to make the mistake; a lint
rule or a hook; a test; a reviewer rule; and a rules-file line only as a last resort.

**Why (confirmed):** agents game tests when they can, so proof must come from CI, not the agent. One
fresh reviewer catches what tests miss without a reviewer on every step. Turning repeat mistakes into
code, types, lint rules and tests stops the same bug from coming back.

**Quality bar (the user's words, 2026-12-16):** high throughput, but no slop. Everything works, and
the code is clean and elegant, without repeated functions or helpers, because sloppy code is hard to
fix once it breaks. Be preventative: spend time and tokens on verification rather than on rework.
Target: about 5% or fewer of merged PRs reverted or reworked. Inspired by Lauren Tan's team
(about 11,000 PRs, about 5% reverted); named people are the user's inspiration, not facts to verify.
What this means for QA:
- The single end check is thorough, not cheap. The reviewer judges correctness and code quality:
  duplication, unnecessary helpers, fit with existing patterns.
- CI adds mechanical quality gates: a duplicate-code detector, lint and complexity limits.
- The cleanup loop opens small refactor PRs against drift.
- The ledger tracks the revert and rework rate against the 5% target.
- Verification spend stays within the daily budget setting. Extra tests or deeper review are fine
  wherever risk or complexity needs them (confirmed by the user); still no per-step reviewers.

**Done when (confirmed):** on three test PRs, a planted bug is caught by CI or the reviewer, a PR that
weakens a test is blocked, and a mistake the reviewer flags twice is stopped by the first of those that works and
doesn't appear a third time.

## Layer 7: Human approval

**Goal (confirmed):** the user reviews proof, not code. Each PR arrives as a short proof packet: what
changed and why, a simple map of where it sits, the proof, and the reviewer's verdict. Low risk
auto-merges once trust is earned (nothing auto-merges for the first four weeks). Medium risk gets a
skim. High risk gets a walkthrough plus a question or two as a learning aid, not a gate. The user
always reads the test changes.

**Proof the user can see (the user's words):** concrete, visual proof. For a button change, show the
behaviour working and the test that passed. The proof packet is an HTML page per PR with:
- a short video and before/after screenshots of the flow, recorded by Playwright in CI (Playwright
  drives a real browser like a user, clicking and typing, and records what happened);
- each done criterion with pass/fail, linked to its test and CI run;
- the test changes, and the cost and agent from the ledger.
For non-UI changes: the command output, or an API request and response, shown the same way.

**Why (confirmed):** the user keeps understanding their own codebase while agents write most of it
(Karpathy: you can't outsource understanding). Visual proof lets them check quickly without reading
every line.

**Done when (confirmed):** across one week of real PRs, every PR has a proof page with CI-recorded
video or output; the user approves or rejects from that page in under five minutes; nothing merges
without the user during the first four weeks; high-risk PRs include a walkthrough the user could
explain back.

## Layer 8: Measurement

**Goal (confirmed):** one ledger row for every attempt, plus a small golden set of past tickets, so
the user can tell whether a change to routing, prompts or models really lowered their minutes and
dollars per correctly shipped ticket, without quality slipping. The user's review minutes are the
primary number and dollars second (their time outweighs the tokens on most tickets). No tool
leaderboards: they go stale with every model release.

**Why (confirmed):** the user wants to improve the system recursively, and that needs evidence.
Without measurement they can't tell whether iStack really saves them time or just feels busy. The
other layers run on the ledger: the conductor uses it to improve routing, QA uses it to check the
5% revert target, and approval uses it to decide when low-risk work can skip the user.

**Form (the user's words, confirmed):** the ledger is just a log that the conductor and adapters write
to as they go; no agent is spun up to keep it. Reporting is a tool, not an agent: run as a daily batch,
or whenever the user asks (later from the UI), over any time window, comparing it with the window
before.

**Done when (confirmed):**
1. Every attempt on a real ticket writes its own ledger row automatically: agent, cost, tokens,
   wall clock, outcome, and the user's review minutes (timed from the approval page).
2. A report tool, run on any time window, shows the user's minutes and dollars per correctly
   shipped ticket and the revert rate against the 5% target, by agent and ticket type, compared
   with the previous window.
3. A golden set of 12 past tickets (growing to 20) runs on demand, flagged when routing, a prompt,
   the model or Claude Code changed since the last run, and shows pass rate and cost against the
   last run (changed 2026-12-17 by the user's acceptance of `benchmark-v1.md`'s defaults).
4. At least one real change (a routing rule or a prompt) is made because of ledger evidence, and
   written down: the recursive-improvement loop closing.

**Benchmarks (the user, 2026-12-16): one per layer, plus one end to end.** Continuous improvement runs
on benchmarks: a fixed set of cases per layer, re-run whenever that layer changes, so a change is
judged against the last run rather than by feel.
- Alfred: recorded brain dumps (the Alfred v1 practice runs are the seed), scored on readiness and
  on whether a fresh agent can start the tickets cold.
- Tickets: which fields predict a clean merge (the predicted-against-actual measurement).
- Conductor: tickets whose right agent is known; does it pick it, and does it fall back correctly.
- Workers: the golden set of past tickets with held-out tests.
- QA: PRs with planted bugs and weakened tests; does CI or the reviewer catch each one.
- Approval: the user's minutes per PR and the rubber-stamp proxy, from live data.
- End to end: a recorded request run through every layer to a PR with proof, scored on outcome,
  cost and the user's minutes.
Alongside the benchmarks, each layer has one or two live health numbers from the ledger (e.g. how often
an agent had to ask mid-work, how often the user reassigned the conductor's pick), and every failed or
reworked ticket is tagged with the layer that caused it (ticket, route, agent run, or QA miss). That tag
says which benchmark to grow next.

**Control arm (the user, 2026-12-17):** the main benchmark is an experiment with a control. The
same ticket goes to iStack's pipeline and, as the control, to a plain Claude Code session acting as
an ordinary orchestrator (same model, given the ticket and nothing else from iStack). Both are
scored the same way: clean merge or rework, defects found later, the user's review minutes,
dollars and wall clock. iStack earns its complexity only where it beats the control. Running both
arms doubles the cost, so it runs on the golden set and on a sample of live tickets, not on every
ticket, and the scorer doesn't know which arm produced which PR where that is practical.

**Keeping benchmarks fresh (the user, 2026-12-16):** benchmarks feed on real work so they don't go stale.
Each failed or reworked ticket becomes a new case in the benchmark of the layer that caused it; a kind of
failure no benchmark catches yet seeds a new one. Cases every setup passes are retired, since they teach
nothing. The golden set rotates in recent merged tickets so it matches the code as it is now. A monthly
check in the upkeep loop does all three.

## Still open
- Risk-level research ticket (Layer 3): the first real ticket Alfred files, at its live trial with the user.
