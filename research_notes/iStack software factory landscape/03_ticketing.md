# Ticketing systems and ticket design for AI coding agents (as of 2026-12-16)

Scope note: about 17 searches and fetches. Primary sources (vendor docs, changelogs, arXiv abstracts) were preferred; secondary blogs are labeled. Several search summaries carried dates or claims that could not be checked against a primary page; those are flagged in place.

## 1. Which trackers integrate best with coding agents (assign an issue to Devin, Codex, Claude Code, Cursor, Copilot, Factory)?

### Takeaway
Linear, GitHub Issues and Jira all let you assign a ticket straight to a coding agent, which then opens a PR. Linear has the widest, most mature agent platform: third-party agents appear in the assignee menu, agents don't cost a seat, and since mid-2026 it runs its own cloud coding sessions on Claude or OpenAI models. GitHub Issues is the cheapest way to get Claude, Codex and Copilot all assignable from one dropdown. Jira has caught up on assignment, but it is heavier and priced per seat.

### Cited Findings
**Linear**
- In Linear, assigning an issue to an agent is how you delegate it. You can also @mention agents in comments. Admins install agents per team. Agents "are not billable seats". Workspace and team "Additional guidance" (markdown, versioned, team guidance overrides workspace) is passed to agents. The MCP server is at mcp.linear.app/mcp. Linear Agent "works by default in every workspace". — [Linear docs: Agents in Linear](https://linear.app/docs/agents-in-linear)
- Pricing: Free $0 (2 teams, 250 issues); Basic $10/user/mo; Business $16/user/mo (billed yearly); Enterprise custom. The agent platform, Linear Agent and MCP access come with every plan. The cloud coding agent, BYOK and Automations are usage-based on all plans. Code Intelligence and Triage Intelligence are Business and up only. — [Linear pricing](https://linear.app/pricing)
- 2026 changelog entries: usage-based coding sessions with configurable environments and browser testing (Aug 20). Adaptive model routing, environment secrets and open-weight models such as GLM (Sep 24). Linear Agent drafts project briefs (Sep 3). Live diffs and stacked PRs (Oct 8). Loops triggered from Slack and GitHub (Oct 22). Bring-your-own-key billing for coding sessions (Nov 12). Team-scoped MCP access (Dec 3). — [Linear changelog](https://linear.app/changelog)
- Coding sessions reportedly launched on 2026-06-11. Delegating to Linear Agent runs Claude Code or Codex in a Linear-hosted sandbox and opens a GitHub PR. This comes from a secondary blog summary only; I could not see that date on the changelog page I fetched, which starts at Aug 13. — [sinatra.dev comparison (secondary)](https://www.sinatra.dev/blog/best-coding-agents-for-linear)
- Codex: you can @Codex or assign the issue, and a cloud agent posts progress back to the issue. It needs a paid ChatGPT/Codex plan and a connected GitHub. Triage rules can auto-assign issues to it. — [Linear: Codex integration](https://linear.app/integrations/codex), [OpenAI: Use Codex in Linear](https://developers.openai.com/codex/integrations/linear)
- Cursor: assign the issue or @Cursor, and a cloud agent opens a PR. Triage rules can route issues to it automatically. — [Cursor: Linear](https://cursor.com/product/linear)
- GitHub Copilot and Factory can both take a delegated Linear issue. Copilot starts work in a draft PR; Factory spins up a remote workspace with a droid. These are older changelog entries (about 2025; the page date wasn't checked). — [Linear changelog p4](https://linear.app/changelog/page/4)
- Devin has a Linear integration listing ("issue to tested PR"), but I found no setup details. — [Linear integrations](https://linear.app/integrations), [Linear agents directory](https://linear.app/integrations/agents)
- Claude Code: secondary sources say no first-party Claude Code agent was assignable in Linear's directory as of mid/late 2026. Claude is reached through Linear Agent coding sessions, through the Linear MCP from Claude Code, or through the open-source bridge Cyrus. — [sinatra.dev (secondary)](https://www.sinatra.dev/blog/best-coding-agents-for-linear). The changelog does list Claude models (Fable 5.2, Sonnet 5.5) as coding-session models. — [Linear changelog](https://linear.app/changelog)
- Startup deal: up to 6 months free on Basic/Business for startups under 50 employees. It needs a partner link or code from an accelerator, investor or bank. Ramp ("100% off the first six months of any Linear paid plan"), Mercury and Brex all list it. — [Linear startups](https://linear.app/startups), [Ramp rewards](https://ramp.com/rewards/linear), [Mercury perks](https://mercury.com/perks/linear). I could not verify a YC-specific Linear deal.

**GitHub Issues + Agent HQ**
- As of 2026-02-04, Claude and Codex (public preview) are on GitHub alongside Copilot. You can assign an issue to Claude, Codex, Copilot "or all three" from the Assignees dropdown, and each opens a draft PR. You can also assign PRs, or address the agents with @copilot, @claude or @codex in review comments. In preview, each session costs one premium request. Pro+ users enable it in Copilot coding agent settings, and Enterprise or org admins enable "Partner Agents". — [GitHub changelog 2026-02-04](https://blog.github.com/changelog/2026-02-04-claude-and-codex-are-now-available-in-public-preview-on-github/)
- I did not check whether these agents are GA as of December 2026.

**Jira / Atlassian**
- Atlassian's Jira page (modified 2026-12-10) says: "Assign any work item to Claude, Cursor, Codex, GitHub Copilot, or the native Jira Coding Agent." It gives no GA or beta labels, and some features show "Join the waitlist". — [Atlassian: Jira for AI-native software development](https://www.atlassian.com/software/jira/dev)
- Cursor in Jira launched around May 2026: assign the work item or @mention Cursor, and it is included with paid Jira plans. — [Atlassian blog: Cursor in Jira](https://www.atlassian.com/blog/company-news/cursor-in-jira). Secondary sources from July 2026 listed Codex as "coming soon", which conflicts with Atlassian's current page. — [search summary of pondero.ai / ustechautomations (secondary)](https://pondero.ai/coding/guides/cursor-jira-cloud-agent-setup-may-2026/)
- Pricing: Free up to 10 users, with no Rovo. Paid plans include Rovo with pooled credits (25/user Standard, 70 Premium, 150 Enterprise). The official snippet shows Standard about $8.48 and Premium about $15.56 per user per month, and figures vary by source and seat count. — [Atlassian Jira pricing](https://www.atlassian.com/software/jira/pricing), [eesel guide (secondary)](https://www.eesel.ai/blog/jira-pricing-guide)

### Inferences
- "Assign to agent" is now table stakes across the big three, so it shouldn't decide the choice. What separates them: (a) how the ticket's context reaches the agent (Linear's team guidance, GitHub's repo instruction files), (b) cost model (Linear agents need no seat, GitHub charges premium requests, Jira charges seats plus Rovo credits), and (c) whether the tracker exposes a clean API/MCP for your own router.
- For a solo engineer in a GitHub repo, GitHub Issues gives Claude, Codex and Copilot assignment with nothing new to adopt. Linear adds better triage, projects and routing (triage rules, auto-assign), and keeps those once there are teammates.

### Gaps
- Plane, Shortcut and Height were not researched within budget. I believe, unverified, that Height announced a shutdown in 2025; confirm before citing. I also did not identify an "AI-native tracker popular with YC 2025-2026".
- I could not verify whether Devin and Factory can be assigned in Jira or GitHub, or whether Claude Code can be assigned first-party in Linear as of December 2026.
- I did not check GitHub Copilot plan prices or whether partner agents are GA.
- I could not verify any YC-specific tracker deal.

## 2. How should a ticket be structured so an agent executes it reliably?

### Takeaway
The vendors agree. A ticket should read like a prompt: a clear goal, context with pointers to files and docs, decisions already made by a human, explicit verifiable acceptance criteria (ideally runnable tests or commands), and a small scope of about an hour of human work. Durable rules belong in AGENTS.md, CLAUDE.md or skills, not in each ticket.

### Cited Findings
- GitHub: an issue for Copilot should have a clear problem statement, "complete acceptance criteria on what a good solution looks like" (e.g. whether unit tests are expected), and directions on which files to change. "Treat the issue as a prompt." Good fits: bugs, UI changes, test coverage, docs, a11y and tech debt. Poor fits: broad refactors, heavy business logic, security/auth/PII, incidents, ambiguous or exploratory tasks. Repo instructions go in `.github/copilot-instructions.md`, path-scoped `*.instructions.md` with `applyTo`, or AGENTS.md/CLAUDE.md. `copilot-setup-steps.yml` pre-installs dependencies. — [GitHub Docs: best results with Copilot coding agent](https://docs.github.com/en/copilot/tutorials/coding-agent/get-the-best-results)
- OpenAI Codex: works best on well-scoped tasks of about an hour of teammate work or a few hundred lines. Write prompts the way you'd describe a change in a PR or issue. Say what "good" looks like, in the prompt or AGENTS.md. Have it create tests and run checks. Keep required work separate from optional polish. Plan in Ask mode before Code mode on large changes. Keep AGENTS.md short and add rules only after repeated mistakes. Common mistake: "Overloading the prompt with durable rules". — [OpenAI Codex best practices](https://developers.openai.com/codex/learn/best-practices), [Codex prompting](https://developers.openai.com/codex/prompting)
- Cognition (Devin): be specific, with repo, goal, step-by-step tasks and references to code, files and designs. Make the key decisions yourself, because Devin "can get stuck". Split complex work into verifiable sub-tasks, one session each, with checkpoints. Define evaluation before assigning (tests, builds, linters), not "Make sure it works". Reusable Skills (formerly playbooks), invoked with `@skills:<name>`. — [Devin docs: instructing Devin effectively](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively)
- Anthropic (2025-11-26): for long-running work, keep features in a JSON list where each entry has `category`, `description`, `steps` (end-to-end verification) and `passes:false`. Agents may only flip `passes`, and "It is unacceptable to remove or edit tests". Work one feature per session, keep a progress file plus git commits, run `init.sh` and a smoke test first, and verify end to end in a browser, because unit tests and curl missed broken features. — [Anthropic Engineering: effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) (2025; older than one year but foundational)
- Linear: workspace and team "Additional guidance" is passed to every agent, which is the tracker-side equivalent of AGENTS.md. — [Linear docs](https://linear.app/docs/agents-in-linear)

### Inferences
- Fields that every source asks for: goal or problem, context and pointers, acceptance criteria that can be checked by command or test, scope and non-goals, and human-made decisions. Rationale ("why") isn't stressed by the vendors, but it helps an agent handle cases the acceptance criteria don't cover, and it costs one line.
- Putting tests in the ticket is supported by the Anthropic harness (verification `steps` plus `passes`) and by Spec Kit (tests written first so they fail, see section 3). For the same reason, agents must not edit the acceptance tests; the vendors frame this as a guardrail, not as a measured result.

### Gaps
- I found no controlled study comparing agent success with and without acceptance criteria or tests in the ticket. The evidence is vendor guidance plus the observation, in section 3, that prompt features matter mostly for mid-difficulty tasks.
- Factory's published task guidance wasn't fetched.

## 3. Task decomposition, independence and uncertainty grading, and predicting agent success

### Takeaway
The only widely published decomposition format with an independence flag is GitHub Spec Kit: phased tasks, a `[P]` marker for "different files, no unfinished dependencies", explicit "depends on" links and exact file paths. Research in 2026 shows task difficulty for agents can be predicted fairly well from static features: patch fragmentation (how many files and places a change touches) and repository scale matter most. Prompt wording matters mainly for mid-difficulty tasks. METR's time-horizon work gives an outside reference for sizing tasks.

### Cited Findings
- Spec Kit's task format is `[ID] [P?] [Story] Description`. `[P]` means the task can run in parallel because it touches different files and has no unfinished dependencies. Descriptions include exact file paths, and dependencies are written inline ("depends on T012, T013"). Phases are Setup, Foundational (blocks all stories), one phase per user story with a checkpoint, then Polish. Tests are optional; when used, they are written first and must fail. — [github/spec-kit tasks-template.md](https://github.com/github/spec-kit/blob/main/templates/tasks-template.md)
- Al-Haque and Johnson (arXiv 2608.18280, Aug 2026, ESEM 2026) predict agent task difficulty from static pre-run features with AUC 0.863. Difficulty is "largely driven by patch fragmentation and repository scale". Linguistic features of the issue text are top contributors only in the mid-difficulty band. Data: CoderForge-Preview trajectories. — [arXiv 2608.18280](https://arxiv.org/abs/2608.18280)
- Other 2026 preprints I did not open, listed from search results only: "Hard Issue, Weak Model, or Bad Run? Rethinking Failure Prediction for Coding Agents" ([arXiv 2611.08285](https://arxiv.org/pdf/2611.08285)); "Continue or Restart? The Limits of Early Failure Prediction in Coding Agents" ([arXiv 2610.35971](https://arxiv.org/pdf/2610.35971)); "Code Understanding is a Bottleneck for Coding Agents", which argues that the tool calls spent understanding code predict difficulty better than lines edited ([arXiv 2610.10610](https://arxiv.org/html/2610.10610v1)). A secondary blog reports a psychometric (IRT-style) model with AUC 0.842 on SWE-bench Verified, dropping to 0.677 on SWE-bench Pro out of distribution. — [danielvaughan.com (secondary)](https://codex.danielvaughan.com/2026/04/29/agent-psychometrics-predicting-task-difficulty-codex-cli-llm-scaffold-decomposition/)
- One secondary summary reports that of SWE-bench Verified's 500 tasks, 29 are always solved, 55 are never solved and 416 are contested. — [agentpatterns.ai (secondary)](https://agentpatterns.ai/patterns/agent-design/behavioral-drivers-agent-success/)
- METR time horizons: Time Horizon 1.1 (Jan 2026). The post-2023 doubling time is about 131 days (~4.3 months), against about 7 months over 2019-2025 in Kwa et al. 2025. — [Wikipedia: METR](https://en.wikipedia.org/wiki/METR) (secondary; check against metr.org). Statistical critique: [arXiv 2610.12466](https://arxiv.org/pdf/2610.12466). A blog claims a "Q4 2026" figure of 3.61 months, which I could not verify on METR's site. — [pebblous.ai (unverified)](https://blog.pebblous.ai/report/metr-time-horizon-eval-cost-2026-11/en/)
- Vendor sizing guidance matches: Codex suggests about one hour or a few hundred LOC, and Devin suggests one verifiable sub-task per session. — [OpenAI](https://developers.openai.com/codex/learn/best-practices), [Devin](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively)

### Inferences
- A router can grade **independence** from things that are easy to compute: the declared file or area footprint (overlap with other open tickets is a conflict risk), the explicit `blocked_by` edges, and whether the task touches shared foundations such as the schema or the auth layer. The Spec Kit `[P]` rule (different files, no open dependencies) is a sound default.
- A router can grade **uncertainty** from the ticket type (research or spike > feature > bugfix with repro > mechanical chore), whether acceptance criteria can be run, and the expected patch fragmentation (number of files or modules). Following the ESEM paper, fragmentation and repo-area size should outweigh "how vague is the text", and clearer wording pays off mostly for mid-difficulty tickets.
- METR horizons are measured at 50% success on benchmark tasks. For a production router, size tickets well below the published horizon (the Codex "~1 hour" rule) and let measured pass rates on your own repo set the thresholds over time.

### Gaps
- I found no published framework that gives tickets numeric independence or uncertainty grades for routing; that is still practitioner territory. Predicting success from task features is still at the preprint stage, and I read only one abstract in full.
- I did not check the current METR headline numbers on metr.org.

## 4. Should tickets carry hints (skill or playbook, time or token budget, suggested agent)? Who does this today? Proposed schema and recommendation

### Takeaway
Skill hints already exist in practice: Devin `@skills:<name>`, Codex skills, and Linear team guidance. Agent routing is done with assignees and triage rules (Linear triage rules auto-assign to Codex or Cursor, and GitHub lets you assign "all three"), and Linear now offers adaptive model routing and BYOK. Per-ticket time or token budgets are not a standard field anywhere I found; budgets live at the platform level (Devin ACUs, GitHub premium requests, Linear usage-based sessions).

### Cited Findings
- Devin skills are invoked by name in the task. — [Devin docs](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively)
- Codex: "turn that workflow into a skill", and put durable rules in AGENTS.md or skills rather than the prompt. — [OpenAI Codex best practices](https://developers.openai.com/codex/learn/best-practices)
- Routing: Linear triage rules can auto-assign issues to Codex or Cursor. — [OpenAI Codex in Linear](https://developers.openai.com/codex/integrations/linear), [Cursor Linear](https://cursor.com/product/linear). GitHub lets you assign multiple agents to one issue. — [GitHub changelog](https://blog.github.com/changelog/2026-02-04-claude-and-codex-are-now-available-in-public-preview-on-github/). Linear added adaptive model routing (Sep 24, 2026) and BYOK (Nov 12, 2026). — [Linear changelog](https://linear.app/changelog)
- Budgets as cost units: each GitHub agent session costs one premium request in preview ([GitHub changelog](https://blog.github.com/changelog/2026-02-04-claude-and-codex-are-now-available-in-public-preview-on-github/)); Linear cloud coding is usage-based ([Linear pricing](https://linear.app/pricing)).

### Inferences: proposed ticket schema (grounded in the sources above)
Put the schema in the ticket body as a fixed markdown template, with a small YAML or front-matter block or tracker labels/custom fields for the fields a router reads. Durable conventions stay in AGENTS.md or CLAUDE.md and skills.

| Field | One-line description |
|---|---|
| `id` / `title` | Imperative title naming the outcome ("Add rate limit to /login"). |
| `type` | One of `bugfix`, `feature`, `refactor`, `chore`, `test`, `docs`, `spike/research`; this drives default routing and uncertainty. |
| `goal` | One or two sentences on the end state the user or system sees. |
| `rationale` | Why this matters and what it is for, so the agent can resolve cases the acceptance criteria don't cover. |
| `context` | Pointers rather than prose: files, symbols, docs, designs, related PRs or tickets, a repro for bugs. |
| `decisions` | Choices a human has already made (library, API shape, data model) so the agent doesn't re-decide them (Devin guidance). |
| `scope` / `non_goals` | What is in, what is explicitly out, and required work kept separate from optional polish (Codex guidance). |
| `acceptance_criteria` | A checklist of observable outcomes, each tied to a verification step. |
| `verification` | Exact commands or tests, ideally a failing test written first, plus an e2e or browser step for UI. Agents must not edit these (Anthropic). |
| `footprint` | Expected files, dirs or modules touched; used for conflict detection and fragmentation. |
| `blocked_by` / `blocks` | Explicit dependency edges (Spec Kit style). |
| `independence` | `parallel-safe` / `serial` / `foundational`, derived from footprint overlap and dependencies (Spec Kit `[P]` rule). |
| `uncertainty` | `low` (mechanical, runnable criteria) / `medium` (clear goal, some design) / `high` (exploration or spike; a human or plan-first agent should own it). |
| `size` | Estimated human time (aim for about 1h or a few hundred LOC per Codex; split anything larger). |
| `risk_area` | Flags auth, payments, PII, migrations or prod-critical work; GitHub lists these as unsuitable for unattended agents, so force human review. |
| `skill_hint` | Optional named skill or playbook (e.g. `@skills:add-endpoint`). |
| `agent_hint` | Optional suggested executor or model; the router may override it. |
| `budget` | Optional cap (wall time, sessions or spend) at which the agent stops and reports. Not a standard field anywhere; a home-grown addition. |
| `review_tier` | `light` / `standard` / `strong`, the review gate to apply to the resulting PR. |
| `status_log` | Agent-written progress notes and links to PRs (the Anthropic progress-file pattern). |

### Inferences: recommendation
- **Tracker: Linear (recommended), with GitHub Issues as the zero-cost fallback.** Linear agents cost no seat; Codex, Cursor, Copilot, Devin and Factory integrations exist; triage rules can auto-route; team "Additional guidance" carries context; MCP and API are clean for a custom router; and the startup program gives up to 6 months free through a partner (Ramp, Mercury or Brex if YC doesn't offer one). Linear's own coding sessions run Claude or OpenAI models, though first-party Claude Code assignment wasn't confirmed. If you want no new tool and only GitHub-hosted agents, GitHub Issues plus Agent HQ (Claude, Codex, Copilot from Assignees, about 1 premium request per session in preview) is enough for one person. Jira gives no advantage here and adds per-seat cost and Rovo credit accounting.
- **Schema:** use the table above as an issue template. The router reads `type`, `independence`, `uncertainty`, `size`, `risk_area`, `footprint` and `agent_hint`; everything else is prompt content. Make `verification` mandatory for anything routed to an unattended agent.

### Gaps
- Agent support for reading custom fields varies, so I could not determine whether Linear and GitHub agents read custom fields and labels or only title and body. The safe bet is to put everything in the body.
- I found no public data on whether per-ticket budget hints change agent outcomes.

## Pushback

- **Don't build a tracker or ticket store; buy one.** All three major trackers already handle assigning a ticket to an agent and getting a PR back ([GitHub](https://blog.github.com/changelog/2026-02-04-claude-and-codex-are-now-available-in-public-preview-on-github/), [Atlassian](https://www.atlassian.com/software/jira/dev), [Linear](https://linear.app/docs/agents-in-linear)). Linear even ships triage routing, adaptive model routing and usage-based cloud sessions ([changelog](https://linear.app/changelog)). If iStack has a "ticketing layer", it should be a template plus a thin router on top of Linear or GitHub, not a new system.
- **Routing grades should be derived as much as declared.** The best evidence (AUC 0.863) says difficulty comes mostly from patch fragmentation and repo scale, not ticket wording ([arXiv 2608.18280](https://arxiv.org/abs/2608.18280)). A hand-set "uncertainty" grade is a weak signal next to a computed footprint and fragmentation estimate plus your own measured pass rates. Keep the human grade coarse (3 levels) and let data calibrate it.
- **Per-ticket token or time budgets and agent hints are unproven.** No vendor exposes them as ticket fields; budgets are enforced at the platform level. Make them optional, or leave them out until the router can act on them.
- **Rules that repeat across tickets should not live in tickets.** OpenAI names "Overloading the prompt with durable rules" as a common mistake ([OpenAI](https://developers.openai.com/codex/learn/best-practices)). Keep conventions in AGENTS.md or CLAUDE.md, skills and Linear team guidance, and keep tickets thin.
- **Some ticket classes shouldn't go to unattended agents at all** (auth, PII, incidents, ambiguous exploration) according to GitHub's own guidance ([GitHub Docs](https://docs.github.com/en/copilot/tutorials/coding-agent/get-the-best-results)). The schema's `risk_area` and `uncertainty: high` should send these to plan-first or human-led flows, not just change the grade.

### Open questions
- Does YC currently offer a tracker deal (Linear, or an AI-native tracker) through its perks portal? This couldn't be verified publicly.
- Is first-party Claude Code assignment in Linear available yet, or only via Linear Agent coding sessions or Cyrus? And are GitHub partner agents (Claude, Codex) GA, and at what per-session cost?
- Will the founder's router need to read structured fields? That decides between YAML front matter in the body and tracker custom fields.
