# Vision

Owned by me and the orchestrator. Agents read it; only the orchestrator edits it, with my approval.

## Why this exists
I'm a solo founding engineer with access to several strong coding agents. Writing code is no longer
the slow part. The slow parts are knowing what I actually want, telling whether the work really
meets it, and keeping my own understanding of the codebase. iStack turns intent into shipped,
proven work while keeping me a hands-on engineer rather than a rubber stamp.

## What success looks like
- My minutes and dollars per correctly shipped ticket go down month over month, measured by the ledger.
- I can explain how any area of the codebase works without opening an agent.
- Low-risk PRs merge without me; high-risk ones reach me with a plan I approved and proof I trust, or,
  while autopilot is on, merge once a group of fresh agents has passed them.
- Daily spend stays under a configurable cap (target: under $200/day).
- No PR ever merges with a weakened or deleted test that wasn't explained and approved.
- No slop: 5% or fewer of merged PRs are reverted or reworked, and the code stays clean and
  elegant (no duplicated functions or needless helpers).

## Goals
- **Alfred:** a voice call that reframes a request, grills until no decision is open, checks it against
  this vision, and emits a ticket. Five kinds of small job skip the grilling but still need my go:
  wording and typos, clear bugs, tweaks to what I'm viewing, research questions, repeats of past jobs.
- **Tickets:** one short, vendor-neutral format: goal and why, what done means with one check each, risk
  and its reason, what it waits for, size, complexity.
- **Conductor:** one durable state machine that routes by rules over a per-project agent registry
  (agents switch on and off), enforces soft and hard budgets, and calls a model only at decision points.
- **Workers:** bought agents behind a thin adapter. One writer per ticket in its own worktree or sandbox.
- **Proof:** CI produces the evidence: e2e video and traces, a proof table, and a test-changes section
  that I always read.
- **Review and merge:** one fresh agent runs the finished change, and a group does for high-risk or
  contested work. Then risk-tiered merge. I approve the plan for high risk, and walk through high-risk
  results, unless autopilot is on.
- **Measurement:** a ledger row for every attempt (cost, outcome, my minutes), plus a golden set that
  is re-run on every router, prompt or model change.
- **Upkeep:** a scheduled loop for cleanup PRs, docs freshness, and turning repeat failures into
  lint rules, then hooks, then reviewer rules, and prose last.
- **Pluggable:** every layer is tool-agnostic. Narrow ports for tracker (GitHub Issues, Jira,
  Linear), code host and CI, worker, reviewer and usage; the rest of iStack only speaks the port's
  common format. Build one adapter per port, and add more when a tool is actually chosen. Where a
  tool is configured per workplace (Jira fields and statuses), the mapping is a setting on that
  machine, never in this repo, so iStack runs the same on any laptop.

## Non-goals
- A product for outside users. It's personal first, and teammates may install it.
- Building our own voice. Alfred's call is Claude Code's own.
- Building our own agents, sandboxes, AI reviewer or ticket tracker.
- A live dashboard of every agent's terminal. The UI is a review inbox, registry toggles and cost views.
- Learned routing before there are about 100 logged outcomes, or a knowledge graph in v1.

## Anti-goals
- Vibe coding: shipping code I don't understand.
- iStack becoming the product, spending more of my time building the factory than the startup.
- Trusting proof produced by the same agent that did the work.
- Scaffolding that costs more than it saves: per-step reviewers, forced delegation, role-agent chains.
- Lock-in to one vendor's agent, tracker or reviewer.

## Taste and principles
- Understanding beats throughput when they conflict.
- Review proof, not code, but always read the test diff.
- Agents push back. I'm describing intent, not handing down truth.
- Less scaffolding: state the goal, why it matters and what done means, then check thoroughly at the
  end. No per-step reviews, but spend extra verification (more tests, deeper review) wherever
  risk or complexity calls for it. Prevention is cheaper than rework.
- No wasted tokens. Quality comes first, so never trade good code for savings; but when two paths
  give the same quality, take the leaner one: plain code before an agent, one agent before several,
  a smaller model or lower effort when it does the job just as well. Spend extra on verification
  where risk or complexity earns it, and let the ledger show where it paid off.
- Measure before adding. A feature earns its place by saving me minutes or dollars.
- Buy the factory floor, build the judgment.
- Brief output. Detail lives in pages and files, not chat.

## Decisions
- 2026-12-16: Personal tool first. Teammates may adopt it; probably never a product.
- 2026-12-16: Third-party agents and reviewers may see the code iStack works on.
- 2026-12-16: When a spec conflicts with this vision, Alfred flags it and talks it through with me.
  I can hand the decision back to the agent.
- 2026-12-16: Budget is a setting, not a constant. Target under $200/day across all tools.
- 2026-12-16: iStack gets a small, fixed share of my time.
- 2026-12-16: Quality bar is 5% or fewer of merged PRs reverted or reworked. Spend tokens on verification
  where it's needed rather than on rework.
- 2026-12-16: The repo is public, so no employer names, product details or project data live in it.
- 2026-12-16: Launch with Anthropic (Claude Code) and OpenAI (Codex). Devin is registered but off.
- 2026-12-17: Every layer is agnostic: trackers, code hosts, agents and reviewers sit behind
  adapters (GitHub first, Jira when needed), so iStack can run on another machine against other tools.
- 2026-12-17: Where someone else owns the stories (a business analyst in Jira), iStack only reads
  them. Alfred splits a story into iStack's own work tickets linked back to it: tracker issues where
  the team allows them, otherwise a local store. At most iStack posts a status comment on the story.
- 2026-12-17: Codex waits until I have a Codex subscription; Claude Code is the only worker for now.
- 2026-12-21: The app is one page with three looks the user can switch between (Arcade, Kitchen,
  Midnight), and Alfred is in its bar. This replaces the stations layout.
- 2026-12-22: Alfred always reframes a request first, then grills until nothing is open, because most
  requests are a brain dump. A small, clear one gets one confirming question at most.
- 2026-12-22: Every layer works by the right skill. Published ones, credited, before our own.
- 2026-12-22: iStack may merge by itself what passed every check and the review, when that is
  switched on, up to medium risk. A report then says what was missed, on request or at the end.
- 2026-12-22: Talking to Alfred is a voice call with a `/alfred` session; the app's bar is for typing.
- 2026-12-23: pstack is the brain, working within iStack's ticket system. This replaces the lines above
  about reframing every request and stopping at medium risk, where they differ
  (`docs/plans/istack-plus-pstack.md`).
- Research behind these: `reports/iStack software factory landscape.md`.
