# Orchestrators, task routers and state managers for multi-agent software development (as of 2026-12-16)

Scope: the layer that assigns each ticket to the best-fit coding agent, enforces time/token/dollar budgets, tracks state and progress, and recovers from failures. Audience: solo founding engineer, Claude Opus as orchestrator.

Source-quality legend: [P] = primary source fetched and read this session; [S] = secondary coverage, read via search snippets only; [K] = well-known primary source cited from prior knowledge, not re-fetched this session (verify before quoting exact figures).

---

## 1. Anthropic's harness guidance: the "unhobbling" article and its predecessors

### Takeaway
The article the user remembers is real: **"Unhobbling agent harnesses" by Lance Martin, published Dec 8, 2026 on claude.dev/blog (category "Playbooks")**. It argues for stripping scaffolding built for older models (verification rituals, per-step reviewers, mandatory delegation, boosters, fixed process scripts) and for showing the agent its **real** time and token limits, sized to the task, while keeping hard limits and required approvals as backstops. Together with the 2024-2025 posts, the consistent Anthropic line is: start with one agent, add structure only where an eval proves it pays, verify at the end against completion criteria, and use subagents for context isolation/parallelism, not as an org chart.

### Cited Findings
**"Unhobbling agent harnesses" (Dec 8, 2026) [P]** — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Framing: harnesses must balance "adding structure" with "getting out of Claude's way"; structure that helped earlier models over-constrains newer ones. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Eight planted anti-patterns in three categories, measured on a **toy support-desk benchmark** (authors say numbers are illustrative): — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
  - *Patching a gap Claude no longer has*: verification rituals (+23% cost/ticket, 1.59c to 1.95c, no accuracy gain); redundant review of every tool call (+89% cost, 1.81c to 3.42c, no accuracy gain); forced reasoning scaffolds (no figure; Opus 5.5 may decline instructions to write out reasoning).
  - *Telling Claude how to solve problems*: mandatory delegation of fact-finding to a specialist (+55% cost, 1.63c to 2.52c); fixed process guidance and narrow tools (narrow tools become "a ceiling").
  - *Hiding or distorting resource signals*: undersized token budget (6,000 tokens for a 12-ticket shift shown as a countdown: 41% resolution of the last five tickets vs 100% at 40,000 tokens; Claude stopped early and wrote hand-off notes nothing picked up); boosters like "be extra careful" (+11% cost); no sense of time (no clock against a timeout).
  - Running the audits across all eight cut cost/ticket ~23% (2.23c to 1.72c) and raised accuracy 99.1% to 99.9%.
- Budget guidance: "Show Claude the real time and token limits it should plan around"; "Avoid resource limits that are too small for the task, but keep hard limits as backstops"; "Say whether to finish quickly or use the resources available." Opus 5.5 is "highly responsive to elapsed time" when shown it, and with a time budget can pace work and run more subagents in parallel. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Subagent guidance: "Tell Claude when sub-agent delegation is worthwhile"; "Avoid mandatory delegation"; "Let Claude divide work by the context each part needs"; "Avoid fixed sub-agent roles (e.g., roles that mirror your org chart)." Across enterprise deployments a single agent using skills to manage context often outperformed a predefined team of specialists. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Verification: run checks on finished work against clear completion criteria (e.g., `/goal` in Claude Code); "Send specific verification failures back to Claude, and limit retries"; avoid intermediate quality-review steps. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Approvals/limits: "If Claude stops early, name the kinds of stops to avoid, but keep required approvals." — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Unattended runs: give Claude a **problem-reporting tool** (missing file, broken credential, silently failing tool); `/claude-api harness-audit` suggests adding one and uses stored reports as evidence. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Prompting: give "the goal, the reasons behind it, and completion criteria"; avoid prescribing steps unless order/completeness matters; avoid IMPORTANT/MUST/CRITICAL; if work looks shallow, raise the `effort` parameter before adding instructions. Claude Code removed >80% of its system prompt for Opus 5 / Fable 5 with no measurable loss on coding evals. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Tools: general tools with simple interfaces (shell, SQL); avoid overlapping single-purpose tools; keep narrow tools that enforce a boundary. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Audit commands ship in the `claude-api` skill: `/doctor prompt-audit` (Claude Code), `/claude-api prompt-audit`, `/claude-api harness-audit`; run evals before/after and compare score and cost. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/); secondary coverage [InfoQ, Dec 10 2026](https://www.infoq.com/news/2026/12/anthropic-agent-harnesses/)
- Note: some secondary coverage says "9 anti-patterns"; the primary post's table has 8. — [Medium (S)](https://homayounsrp.medium.com/9-harness-habits-anthropic-says-to-delete-9a488c73569a) vs [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)

**"Effective harnesses for long-running agents" (Nov 26, 2025, Justin Young) [P]** — [anthropic.com](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Compaction alone wasn't enough; Opus 4.5 in a loop on the Agent SDK couldn't build a production web app from a high-level prompt.
- Two-prompt pattern: an *initializer* session writes `init.sh`, `claude-progress.txt`, an initial git commit, and a JSON feature list (200+ features for a claude.ai clone, all initially failing; agents may only flip `passes`; JSON chosen because models overwrite it less than Markdown). Every later *coding* session does one feature, commits, updates progress.
- Startup routine per session: `pwd`, read progress + git log + feature list, start dev server, run a basic e2e check before new work.
- Failure modes: one-shotting and running out of context; declaring victory early; marking features done without e2e testing (fixed with Puppeteer browser testing); undocumented partial work; wasting time figuring out how to run the app.
- Initializer and coder differ only in user prompt (same system prompt, tools, harness). Authors say it is unclear whether specialized QA/testing/cleanup agents would beat one general agent. No budget guidance.

**"How we built our multi-agent research system" (Jun 13, 2025) [P]** — [anthropic.com](https://www.anthropic.com/engineering/multi-agent-research-system)
- Opus 4 lead + Sonnet 4 subagents beat single-agent Opus 4 by 90.2% on an internal research eval; token usage alone explained ~80% of BrowseComp variance (95% with tool calls and model choice).
- Agents use ~4x chat tokens; multi-agent ~15x. Multi-agent is a poor fit when agents must share the same context, when there are many inter-agent dependencies ("coding usually has fewer parallelizable parts than research"), or for low-value tasks.
- Effort scaling in the prompt: 1 agent / 3-10 tool calls for simple lookups; 2-4 subagents for comparisons; 10+ for complex research. Early version spawned 50 subagents for a simple query.
- Durable execution: resume from point of failure rather than restart; combine model adaptability (tell the agent a tool is failing) with retries and checkpoints; rainbow deployments so in-flight agents aren't broken by updates. Lead waits synchronously for subagent batches (simple but bottlenecked).

**Older foundations [K]**
- "Building effective agents" (Dec 19, 2024): distinguishes *workflows* (LLMs orchestrated through predefined code paths) from *agents* (LLMs directing their own process); recommends the simplest solution first, adding complexity only when it demonstrably helps; names orchestrator-workers, evaluator-optimizer, routing, parallelization, prompt chaining patterns. — [anthropic.com (K)](https://www.anthropic.com/engineering/building-effective-agents)
- "Effective context engineering for AI agents" (Sep 29, 2025): context is a finite resource with diminishing returns; techniques include compaction, structured note-taking (external memory), and subagents with clean contexts returning condensed summaries. — [anthropic.com (K)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)

**Claude Agent SDK budgets [P/S]**
- `maxTurns`/`max_turns` and `maxBudgetUsd`/`max_budget_usd` cap a session; both off when unset; hitting a cap ends the run with result subtype `error_max_turns` / `error_max_budget_usd`; budget 0 is rejected; budget accumulates across messages in a streaming conversation until `/clear`. Docs reference subagent spend under "Turns and budget" (not read). — [Claude Agent SDK configuration docs](https://code.claude.com/docs/en/agent-sdk/configuration)
- A third-party Rust port describes `max_budget_usd` as a soft cap checked between turns (can overshoot slightly); not confirmed for official SDKs. — [claude-agent-sdk-rust (S)](https://docs.rs/crate/claude-agent-sdk-rust/latest/source/README.md)

### Inferences
- The unhobbling post's most actionable lesson for an orchestrator: **budgets are a signal to the agent, not just a kill switch**. Tell each worker its real token/time allowance and whether to be fast or thorough; enforce a separate, larger hard cap in deterministic code.
- "Mandatory delegation" costing +55% and enterprise single-agent-with-skills beating specialist teams argues against an orchestrator that always fans a ticket out to role agents (planner/coder/tester/reviewer). Fan out only on genuinely separable tickets.
- The long-running-harness post is effectively a blueprint for the state layer: a machine-readable task list with a narrow mutable field, a progress log, git as checkpoint, and an e2e check at session start.

### Gaps
- The unhobbling numbers come from a toy support-desk benchmark, not coding; I found no Anthropic coding-specific budget-vs-outcome study besides the Claude Code system-prompt reduction claim.
- Did not read the Agent SDK's "Turns and budget" section on how subagent spend rolls up, or whether the Claude API now offers a native per-task token budget parameter. Check `docs.claude.com` / the `claude-api` skill.
- Current Opus pricing per MTok was not verified this session; do not quote dollar figures from memory.

---

## 2. OpenAI and Cognition on orchestration, and where they disagree with Anthropic

### Takeaway
OpenAI's "harness engineering" (Feb 11, 2026) is about the *environment*: worktree-per-change, agent-legible docs, mechanical lint/structure enforcement, agent-to-agent review loops, and background "garbage collection" agents, with runs over 6 hours. Cognition went from "Don't build multi-agents" (Jun 2025) to "Multi-Agents: What's Actually Working" (Apr 22, 2026): **single writer, extra agents add intelligence not actions** (reviewers, a "smart friend" model, planners). All three labs now converge on one writing agent per unit of work plus verification; the disagreements are about how much agent-to-agent review to add and whether cross-model mixing pays.

### Cited Findings
**OpenAI, "Harness engineering: leveraging Codex in an agent-first world" (Feb 11, 2026, Ryan Lopopolo) [P]** — [openai.com](https://openai.com/index/harness-engineering/)
- 3 engineers, later 7; ~1,500 PRs merged in five months (~3.5 PRs/engineer/day); ~1M LOC with no hand-written code; estimated ~1/10 the time.
- Each change gets its own git worktree with a bootable app instance; agents can query isolated logs/metrics.
- Single Codex runs often exceed six hours (overnight).
- AGENTS.md ~100 lines as a table of contents; a structured `docs/` is the system of record (design docs, execution plans, quality grades). One big instruction file failed.
- Custom linters/structural tests enforce layered architecture; lint errors include remediation text for the agent.
- "Garbage collection": recurring agent tasks find drift and open small refactor PRs, most reviewable in under a minute and auto-merged; replaced a manual ~20% (Fridays) cleanup.
- Human review optional; Codex self-reviews, requests additional agent reviews locally and in the cloud, loops until reviewers are satisfied. Flaky tests are usually re-run rather than blocking. No statements on budgets or token costs.

**Cognition [P/S]**
- "Don't Build Multi-Agents" (Jun 12, 2025, Walden Yan): share full context; actions carry implicit decisions, and conflicting decisions produce bad results. — [cognition.com](https://cognition.com/blog/dont-build-multi-agents) (S summary: [note.com](https://note.com/masa_wunder/n/n495e03a4cf7d?hl=en))
- "Multi-Agents: What's Actually Working" (Apr 22, 2026, Walden Yan) [P] — [cognition.com](https://cognition.com/blog/multi-agents-working):
  - Works: generator-verifier loop (Devin Review catches ~2 bugs/PR on average, ~58% severe; reviewer works best with clean context); "Smart Friend" escalation from a cheaper primary to a stronger model, "when both models are strong" (Claude + GPT together gave gains on hardest tasks); manager Devin spawning child Devins via internal MCP ("still needs more work").
  - Doesn't work: parallel-writer swarms (still no "meaningful adoption"); weak primary + smart friend (SWE-1.5 too weak, "a training problem"); unstructured agent networks ("mostly a distraction"). Manager pitfalls: overly prescriptive, assume shared state with children, don't reliably get messages back.
  - Shape: "map-reduce-and-manage"; delegation becomes a "capability router" sending subtasks to whichever model is best (debugging, visual reasoning, tests). Enterprise Devin usage grew ~8x in six months.

### Inferences (disagreements)
- **Agent-to-agent review**: OpenAI loops multiple agent reviewers until satisfied; Cognition endorses one clean-context reviewer; Anthropic says intermediate per-step review is waste (+89%) but end-of-task checks against criteria are good. Reconciliation: one review at the end, with fresh context, against explicit criteria. Not a reviewer on every step.
- **Cross-model routing**: Cognition is the most bullish on mixing vendors (Claude + GPT "smart friend", capability router). Anthropic's posts don't discuss cross-vendor routing. OpenAI's harness post uses Codex only.
- **Multi-agent for coding**: Anthropic (2025) says coding has fewer parallelizable parts; Cognition (2026) says parallel writers still fail; OpenAI parallelizes across *independent changes* (worktree per change), not within a change. All consistent with "parallelize across tickets, single writer within a ticket."
- **Flaky tests**: OpenAI re-runs flaky tests to keep throughput; this conflicts with the user's global rule (fix the cause, never re-run until green). Worth a deliberate decision.

### Gaps
- Did not read OpenAI Agents SDK docs or any OpenAI post specifically on multi-agent orchestration (handoffs, agents-as-tools) this session.
- OpenAI's post gives no cost/budget data, so its throughput can't be costed.

---

## 3. Orchestration frameworks and runtimes: durable state, retries, budgets, HITL

### Takeaway
No single framework covers everything. **Durable execution engines** (Temporal, Inngest, DBOS, Restate) handle crashes, retries, long waits and human approvals; **agent frameworks** (Claude Agent SDK, OpenAI Agents SDK, LangGraph, Mastra, CrewAI) handle the inner loop. For a coding-ticket orchestrator where the "agent" is an external CLI/cloud agent (Claude Code, Codex), the inner loop is already bought, so what you need is the durable outer workflow plus budget caps.

### Cited Findings
- Durable-execution comparison (secondary, vendor-adjacent; directional only): Temporal provides signal-based HITL waits that use no resources and survive worker restarts, strongest for long waits; LangGraph `interrupt` gives durable pause/resume, but code before an interrupt can re-run on resume; Inngest uses step memoization (not full deterministic replay) with `waitForEvent`-style HITL; DBOS, Restate, Vercel Workflow, AWS Bedrock AgentCore are alternatives; a HITL wait with no timeout can leak resources. — [Cadenya (S)](https://cadenya.com/other-content/durable-execution-for-ai-agents); [HackerNoon (S)](https://hackernoon.com/durable-execution-for-ai-agents-langgraph-dbos-inngest-and-temporal-compared); [agdex (S)](https://agdex.ai/blog/durable-execution-ai-agents-2026)
- One view: LangGraph checkpointing guards application-level failures (bad reasoning, review pauses), Temporal guards infrastructure failures (crashes, preemption); production may need both. — [agdex (S)](https://agdex.ai/blog/durable-execution-ai-agents-2026)
- Temporal + OpenAI Agents SDK integration: sources disagree on dates (one says GA March 2026, another dates first integration to Sept 2025). — [agentpedia (S)](https://agentpedia.codes/blog/temporal-vs-inngest-vs-trigger-dev-vs-restate-agents-2026); [Zylos (S)](https://zylos.ai/research/2026-04-24-durable-execution-agent-runtimes/)
- Claude Agent SDK: per-session turn and USD caps with typed termination subtypes (see section 1). — [Claude docs](https://code.claude.com/docs/en/agent-sdk/configuration)
- Stripe "Minions" (2026): "blueprints" are code-defined workflows interleaving deterministic routines with agent loops; >1,300 PRs/week, all human-reviewed, no human-written code. Secondary explainer: deterministic nodes run parsing/tests, the agent fills the gaps, bounded retries before human escalation. — [InfoQ, Mar 2026](https://www.infoq.com/news/2026/03/stripe-autonomous-coding-agents); [MindStudio (S)](https://www.mindstudio.ai/blog/stripe-minions-blueprint-architecture-deterministic-agentic-nodes)

### Inferences
- Capability matrix (inferred from the above plus prior knowledge; verify against current docs):
  - **Temporal**: durable state, retries with backoff, timers/timeouts (wall-clock budgets), signals for HITL; heavier to operate (Temporal Cloud is the buy option). Best fit if workflows span hours/days.
  - **Inngest / DBOS / Restate**: lighter durable steps; DBOS is Postgres-only, attractive for a solo dev already on Postgres.
  - **LangGraph**: checkpointed graph state + interrupts; useful if you want the orchestrator itself to be a graph; less useful when workers are external CLIs.
  - **Claude Agent SDK / OpenAI Agents SDK**: inner agent loop, tools, subagents, session caps; not a durable outer workflow by themselves.
  - **Mastra, CrewAI, OpenHands**: not researched in depth this session (see gaps).
- None of these enforce a *cross-vendor dollar* budget out of the box; that is a small piece of custom code (a ledger) you write.

### Gaps
- Did not fetch primary docs for Temporal, Inngest, LangGraph, Mastra, CrewAI, OpenHands, or Claude Managed Agents this session; no verified 2026 feature list for those, and no verified "2026 entrants" list.
- No primary source on 12-factor agents ("own your control flow") retrieved; it is relevant (HumanLayer's github.com/humanlayer/12-factor-agents [K]) but unverified this session.

---

## 4. Routing tickets across heterogeneous agents and vendors

### Takeaway
Shipped products mostly let a **human pick** the agent (GitHub Agent HQ, Vibe Kanban) or run several in parallel and compare; automatic outcome-learned routing across coding agents is still mainly research and DIY rule-based setups. Cognition describes a "capability router" internally, but no product I found publishes how capability profiles are learned from outcomes.

### Cited Findings
- GitHub Agent HQ (Claude and Codex added Feb 4, 2026, public preview): assign an issue to Copilot, Claude or Codex, or to several at once to compare results; agents must be enabled in repo settings/policies; each agent session consumed one premium request during preview; available to Copilot Pro+ and Enterprise. No confirmed chaining (one agent's output feeding another). — [GitHub blog](https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/); [GitHub docs](https://docs.github.com/en/copilot/concepts/agents/about-third-party-coding-agents); [Help Net Security (S)](https://helpnetsecurity.com/2026/02/05/github-enables-coding-agents/)
- Vibe Kanban (Bloop, YC): kanban that switches between and orchestrates multiple coding agents (Claude Code, Codex, others) in parallel or sequence, each in its own git worktree; **its README now says the project is sunsetting**. — [GitHub README](https://github.com/BloopAI/vibe-kanban); [YC launch](https://www.ycombinator.com/launches/Nwy-vibe-kanban-10x-your-claude-code-usage)
- DIY rule-based routing example: one model orchestrates, the cheapest capable model executes, a different model reviews; Claude gets work needing session tools/heavy context, Codex gets self-contained repo work. — [rwspatin/agent-orchestration (S)](https://github.com/rwspatin/agent-orchestration)
- Other orchestrators: Claude Squad (multiple CLIs in terminal sessions); ticket-driven pipelines pulling from GitHub Issues/Linear and running agents in isolated Kubernetes pods to PR. — [agentastic comparison (S)](https://www.agentastic.dev/compare/ai-coding-agent-orchestration-tools); [agentusecases (S)](https://agentusecases.ai/use-case/orchestrate-a-swarm-of-coding-agents-across-claude-code-and-)
- Research on learned routing for coding (2026 arXiv preprints, not products): Agent-as-a-Router (orchestrator + verifier + memory, evaluated on CodeRouterBench); ORACLE (routing via verifier calibration feedback); Uno-Orchestra (selective delegation). — [arXiv 2606.22902](https://arxiv.org/pdf/2606.22902); [arXiv 2607.22465](https://arxiv.org/pdf/2607.22465); [arXiv 2605.05007](https://arxiv.org/pdf/2605.05007)
- Cognition: delegation becomes a "capability router" sending subtasks to the best model per skill; cross-vendor "smart friend" works only when both models are strong. — [cognition.com](https://cognition.com/blog/multi-agents-working)

### Inferences
- For a solo engineer, a learned router is premature: there won't be enough outcome data per (ticket type, agent) cell for months. Start with a **static capability table** (YAML: agent, strengths, cost tier, concurrency limit, max budget) plus a simple rule/LLM classifier, log every outcome (merged? CI pass? review findings? cost? wall time?), and revisit after ~100+ tickets.
- The Agent HQ "assign several, compare" pattern is a cheap way to *generate* routing data: occasionally run two agents on the same ticket and record which wins.

### Gaps
- No data found on Factory's routing, Devin's internal router, Jules or Cursor background agents as routing targets.
- Search returned nothing on model routers (OpenRouter, Martian, NotDiamond) for *agent-level* routing; these route LLM API calls, not whole coding agents, so they likely sit below this layer. Unverified this session.
- No source found on how anyone updates capability profiles from outcomes in production.

---

## 5. Budget enforcement across vendors, and whether stated budgets change behaviour

### Takeaway
Hard caps are vendor-specific and coarse: Claude Agent SDK has per-session USD and turn caps; Codex in ChatGPT plans is metered by opaque 5-hour usage windows; Devin moved to subscription tiers in April 2026. The best evidence that **stated** budgets change behaviour is Anthropic's Dec 2026 post: a too-small visible countdown made Claude quit early (41% vs 100%), and a visible clock lets Opus 5.5 pace work. So budgets must be both shown to the agent (sized to the task) and enforced externally (as a backstop).

### Cited Findings
- Claude Agent SDK `max_budget_usd`, `max_turns`, typed termination subtypes. — [Claude docs](https://code.claude.com/docs/en/agent-sdk/configuration)
- Visible token countdown too small: 41% resolution vs 100% at an adequate budget; Claude stopped early and wrote hand-off notes nobody picked up; Opus 5.5 "highly responsive to elapsed time." — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- Token spend explained ~80% of research-eval variance; multi-agent uses ~15x chat tokens. — [anthropic.com](https://www.anthropic.com/engineering/multi-agent-research-system)
- Codex: usage included in ChatGPT plans; local messages and cloud tasks share a limit that depends on model, size and complexity; third-party figures: Plus ~5-40 cloud tasks per 5 hours, Pro ~50-400 (verify on OpenAI's page). — [OpenAI Codex pricing](https://developers.openai.com/codex/pricing); [developersdigest (S)](https://www.developersdigest.tech/coding-agent-plans)
- Devin: moved to subscription tiers in April 2026 (Free, Pro $20/mo, Max $200/mo, Teams, Enterprise) with extra usage at API pricing after the allowance; older ~$2/ACU top-up figure may be stale; sources disagree. — [Lindy (S)](https://www.lindy.ai/blog/devin-pricing); [Devin billing docs](https://docs.devin.ai/admin/billing); [usagebar (S)](https://usagebar.com/blog/devin-pricing-and-rate-limits)
- GitHub Agent HQ: one premium request per agent session in preview. — [Help Net Security (S)](https://helpnetsecurity.com/2026/02/05/github-enables-coding-agents/)

### Inferences
- Normalise every vendor into one internal ledger keyed by ticket: `{tokens_in, tokens_out, usd_estimate, wall_clock, vendor_units}`. Subscription agents (Codex in ChatGPT, Devin tiers, Copilot premium requests) can't be capped per task in dollars; cap them by **wall-clock timeout + concurrency + count per window**, and attribute an amortised cost.
- Two-level budget: a *soft* budget stated in the worker's prompt ("you have ~N tokens / M minutes; finish thoroughly within that") and a *hard* cap at 1.5-2x enforced by the orchestrator (SDK `max_budget_usd`, process kill on timeout). The soft one should be generous: under-budgeting caused early quitting.
- Because spend correlates strongly with quality, budgets should be set per ticket class (trivial / standard / hard), not globally.

### Gaps
- No vendor-independent study on whether stated budgets change *coding* agent behaviour; the 41%/100% data is from a toy support-desk task.
- Jules per-task pricing not found. Cursor background agent pricing not researched.
- Whether the Anthropic API exposes a native "task budget" that the model sees (beyond prompting) was not verified.

---

## 6. Should the human-facing assistant also be the orchestrator?

### Takeaway
Practitioners who run agents at scale (Stripe, OpenAI's Codex team, Anthropic's research system, Cognition) put a **deterministic skeleton** around model-driven work: code owns the workflow, state, retries, budgets and gates; the model owns judgment inside a step. The human-facing assistant is best kept as a *client* of that state machine (it files, inspects, re-prioritises and approves tickets through tools), not the process that holds the queue in its context.

### Cited Findings
- Stripe blueprints: code-defined workflows mixing deterministic routines with agent loops; deterministic nodes run tests/parsing; bounded retries then human escalation. — [InfoQ](https://www.infoq.com/news/2026/03/stripe-autonomous-coding-agents); [MindStudio (S)](https://www.mindstudio.ai/blog/stripe-minions-blueprint-architecture-deterministic-agentic-nodes)
- Anthropic's research system resumes from failure points with checkpoints and retries in code, and uses rainbow deployments for in-flight agents; its synchronous lead agent is a known bottleneck. — [anthropic.com](https://www.anthropic.com/engineering/multi-agent-research-system)
- Cognition: managers are overly prescriptive, assume shared state with children, and don't reliably receive child messages. — [cognition.com](https://cognition.com/blog/multi-agents-working)
- OpenAI: mechanical enforcement (linters, structural tests, CI doc checks) rather than relying on agent judgment for invariants. — [openai.com](https://openai.com/index/harness-engineering/)
- Anthropic: keep required approvals and hard limits; put completion checks at the end. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- "Workflows" (predefined code paths) vs "agents" (model-directed); prefer the simpler one when it suffices. — [anthropic.com (K)](https://www.anthropic.com/engineering/building-effective-agents)

### Inferences
- Cognition's manager pitfalls (lost child messages, assumed shared state) are exactly what a deterministic store fixes: children write results to a DB/queue, not back into a manager's context.
- A chat assistant's context is a poor database: compaction loses ticket state, and a long-lived thread gets costlier every turn. Keep state in Postgres/files; let the assistant read it on demand.
- Model judgment is still valuable for: classifying/sizing a ticket, choosing an agent when rules don't decide, writing the worker's brief (goal, reasons, completion criteria), and triaging failures. Those are single, bounded LLM calls the state machine makes, not an always-on orchestrator agent.

### Gaps
- No controlled comparison found of LLM-as-orchestrator vs deterministic orchestrator on coding throughput or cost.

---

## Pushback (on the user's layer design)

- **"Orchestrator assigns each ticket to the best-fit agent" may be over-built at launch.** Evidence: Agent HQ and Vibe Kanban, the main shipped multi-vendor products, let humans pick or run agents side by side; learned routing is still arXiv-stage; Cognition only endorses cross-model mixing "when both models are strong." A static table plus logging gets 80% of the value. Build the router as a pure function you can replace later, not as an Opus agent. — [GitHub blog](https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/); [cognition.com](https://cognition.com/blog/multi-agents-working)
- **Don't split a ticket across role agents (planner, coder, tester, reviewer) by default.** Mandatory delegation cost +55% and per-step review +89% with no accuracy gain; enterprise single agents with skills often beat specialist teams; parallel writers still fail. Use one writer per ticket plus one clean-context end-of-task reviewer. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/); [cognition.com](https://cognition.com/blog/multi-agents-working)
- **Using Opus as an always-on orchestrator is the expensive path.** Multi-agent runs ~15x chat tokens; an orchestrator agent that re-reads the queue every step pays that repeatedly. Make the orchestrator deterministic and call Opus only at decision points (triage/brief/failure analysis). — [anthropic.com](https://www.anthropic.com/engineering/multi-agent-research-system)
- **"Budgets" should be two things, not one.** A hard cap alone doesn't change behaviour well; a too-small visible budget makes agents quit early. Merge "budget enforcement" with "brief writing": the brief states the soft budget; the state machine enforces the hard one. — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- **"State manager" and "orchestrator" should probably be one component** (a durable workflow engine over a tickets table), not two layers; the durable engines already combine state, retries, timers and HITL waits. — [Cadenya (S)](https://cadenya.com/other-content/durable-execution-for-ai-agents)
- **Much of "failure recovery" is buyable.** Retries, timeouts, resume-from-checkpoint and approval waits are commodity features of Temporal/Inngest/DBOS; the custom part is only *semantic* recovery (feed the specific failure back, limit retries, escalate). — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/); [anthropic.com](https://www.anthropic.com/engineering/multi-agent-research-system)

---

## Recommended architecture for this layer

### Takeaway
A **deterministic, durable ticket state machine** (bought engine + small custom code) that calls **bounded model steps** for triage, brief-writing and failure analysis, dispatches each ticket to **one writing agent** (mostly bought: Claude Code via Agent SDK, Codex, etc.) in an isolated worktree with a **stated soft budget and enforced hard cap**, then runs **deterministic checks + one fresh-context reviewer** at the end. The human-facing assistant talks to this system through tools.

### Cited Findings (basis)
- Single writer, extra agents add intelligence — [cognition.com](https://cognition.com/blog/multi-agents-working)
- Worktree per change, mechanical enforcement, garbage-collection agents — [openai.com](https://openai.com/index/harness-engineering/)
- Code-defined blueprints mixing deterministic nodes and agent loops — [InfoQ](https://www.infoq.com/news/2026/03/stripe-autonomous-coding-agents)
- Feature list JSON + progress file + git as checkpoints; e2e check at session start — [anthropic.com](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Show real budgets, keep hard limits, end-of-task checks, limited retries, problem-reporting tool — [claude.dev](https://claude.dev/blog/unhobbling-agent-harnesses/)
- SDK USD/turn caps — [Claude docs](https://code.claude.com/docs/en/agent-sdk/configuration)

### Inferences (components)
| Component | Deterministic or model | Buy vs build | Notes |
|---|---|---|---|
| Ticket store + state machine (`queued, triaged, running, verifying, review, needs_human, done, failed`) | Deterministic | Build schema; **buy** durable engine (Temporal Cloud, Inngest, or DBOS-on-Postgres for least ops) | One component, not separate "orchestrator" and "state manager". |
| Triage/sizing (class: trivial/standard/hard; risk; separable?) | Model (one Opus or Sonnet call, structured output) | Build prompt | Writes acceptance criteria if missing. |
| Router | Deterministic rules over a YAML capability table; model only to break ties | Build (tiny) | Log outcomes; revisit learned routing after ~100+ tickets. |
| Brief writer | Model | Build prompt | Goal, reasons, completion criteria, soft budget ("~N tokens / M min; be thorough"). No step scripts, no boosters. |
| Worker runtime | Model-driven (the coding agent) | **Buy**: Claude Agent SDK / Claude Code headless, Codex cloud/CLI, optionally Devin/Copilot via GitHub | One writer per ticket in its own worktree/sandbox. Provide a problem-reporting tool. |
| Budget ledger + enforcement | Deterministic | Build (small) | Hard cap = SDK `max_budget_usd`/`max_turns` + wall-clock timeout in the workflow; per-window counters for subscription agents. |
| Verification gate | Deterministic first (CI, lint, structural tests, e2e), then one fresh-context reviewer agent | Build gate; buy reviewer (e.g. Claude/Codex/Devin Review) | Send specific failures back; cap at ~3 rounds then `needs_human`. |
| Failure recovery | Deterministic retries/resume; model for semantic triage | Buy retries; build triage prompt | Distinguish infra failure (retry) from task failure (re-brief or escalate). |
| Human gates | Deterministic waits (signals/events) | Buy | Required approvals for merge, migrations, secrets. |
| Human-facing assistant | Model | Use Claude Code / chat | Client of the state machine via MCP tools: create ticket, status, approve, re-prioritise. Not the queue owner. |
| Background "garbage collection" | Model on a schedule | Build cheap | Drift/cleanup PRs, as OpenAI does. |

- **Cost posture**: Opus at decision points (triage, brief, failure analysis, final review on risky tickets); cheaper models or subscription agents for routine execution; avoid an Opus loop that watches the queue. Use prompt caching for the static parts of briefs. (Current per-token prices not verified this session.)
- **Why deterministic outside, model inside**: durable state survives crashes/compaction; budgets and approvals must hold regardless of model judgment; Cognition's manager failure modes vanish when results go to a store; Anthropic's evidence says model judgment *inside* a step beats scripted process.

### Gaps / open questions for the user
- Which vendors are actually in scope at launch (Claude Code only vs Claude + Codex + Devin/Copilot)? Multi-vendor adds routing and ledger complexity; single-vendor could defer the router entirely.
- Are workers local CLIs on the founder's machine, cloud sandboxes, or GitHub-hosted agents? This decides whether Temporal-class durability is needed or a Postgres job queue suffices.
- Auto-merge policy: OpenAI allows agent-only review and auto-merge; the user's global rules require proof + review. Which gates are mandatory per risk class?
- Flaky-test policy conflicts: OpenAI re-runs flaky tests; the user's rules forbid that. Needs an explicit rule in the verification gate.
- Budget units for subscription-metered agents (Codex windows, Devin tiers, Copilot premium requests): accept amortised-cost estimates, or restrict to API-metered agents for clean per-ticket accounting?
- Unverified this session: Mastra, CrewAI, OpenHands, Factory, Jules, Cursor background agents, Claude Managed Agents, OpenAI Agents SDK primary docs, and current model pricing.
