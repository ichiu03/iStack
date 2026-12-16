# Control plane / dashboard UI for many coding agents (state as of 2026-12-16)

Scope: tools that show multiple coding agents at once, what each is doing, orchestrator-to-agent conversations, and usage/cost, for a solo founding engineer running Claude Code/Opus, OpenAI Codex, Devin and others, plus review bots (CodeRabbit, Greptile).

Source-quality caveat that applies throughout: most comparison pages in this space are written by vendors of competing tools (Nimbalyst, crystl, AgentsRoom, Langfuse, Arize). Their tables were used for facts that more than one source agrees on, and conflicts are flagged. Research budget was about 16 tool calls, so several products (Zed, Warp details, Devin/Factory session UIs) were covered thinly; those are listed under Gaps.

## Q1. Multi-agent workspaces and orchestration UIs: who supports what, local vs cloud, isolation, licence, price

### Takeaway
The local "many agents in worktrees" category is crowded but very unstable: in 2026 Vibe Kanban's company shut down, Crystal was deprecated, Terragon shut down, Omnara pivoted, Opcode stopped development, and Conductor announced a Meta acquisition with contradictory shutdown messaging. The stable options are the vendors' own panels (Claude Code agent view, GitHub Agent HQ, Codex cloud, Cursor cloud agents, Devin) plus small open-source wrappers (Claude Squad, Vibe Kanban as a community fork, Parallel Code, Paneflow). None of them covers Claude Code, Codex and Devin together in one view with cost.

### Cited findings

**Local desktop / TUI orchestrators (wrap CLI agents in git worktrees)**
- Nearly all local tools isolate each agent in a git worktree (Conductor, Crystal, Claude Squad and Vibe Kanban all do this) — [autonomous.ai comparison](https://www.autonomous.ai/en-MT/ourblog/conductor-alternatives); [crystl.dev, Aug 2026, prices checked 16 Nov 2026](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Conductor (Melty Labs, conductor.build):** a closed-source macOS app for Claude Code and Codex (crystl also lists Cursor and OpenCode, as a fixed list). The local app has been free, with cloud workspaces and Teams on paid or invite-only plans — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/); [nimbalyst.com, updated 7 Dec 2026](https://nimbalyst.com/blog/best-agent-management-tools-2026/). A third-party source lists a Pro tier at $50/month — [autonomous.ai](https://www.autonomous.ai/en-MT/ourblog/conductor-alternatives) (unverified).
- **Conductor status conflicts:** "joining Meta" was announced 4 Nov 2026. Conductor Cloud shut down on 20 Nov 2026 and its cloud data was deleted, and the local app is said to work "until early 2027". A 13 Nov post then said it is *not* shutting down — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/); [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/). Both sources call the status contradictory.
- **Vibe Kanban (BloopAI):** Apache-2.0, about 29k stars, 3.1k forks, 339 open issues. Backend is Rust (sqlx), frontend is Node/pnpm. It supports Claude Code, Codex, Gemini CLI, Copilot, Amp, Cursor, OpenCode, Droid, CCR and Qwen Code. Features: a kanban board, a workspace per agent (branch, terminal and dev server), diff review with inline comments sent back to the agent, built-in app preview with devtools, PR creation and merge, MCP settings, and self-hosting via Docker or SSH. The README carries a "Vibe Kanban is sunsetting" banner — [GitHub repo](https://github.com/BloopAI/vibe-kanban)
- Bloop (the company) shut down on 10 Apr 2026. The repo had no commits from 24 Apr to mid-Sep 2026, then activity resumed, with a release on 15 Nov 2026 — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/); [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/) ("community maintained"). It reportedly runs agents with `--dangerously-skip-permissions`/`--yolo` by default — [autonomous.ai](https://www.autonomous.ai/en-MT/ourblog/conductor-alternatives)
- **Claude Squad:** a tmux TUI, AGPL-3.0, free. Supports Claude Code, Codex, Gemini, OpenCode, Amp and Aider, uses worktrees, and works over SSH. Described as actively developed, but review and merge stay manual — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/); [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Crystal:** deprecated in Feb 2026, pointing users to Nimbalyst — [autonomous.ai](https://www.autonomous.ai/en-MT/ourblog/conductor-alternatives)
- **Nimbalyst:** Claude Code and Codex, with OpenCode and Copilot in alpha. Local-first, optional worktree per session, desktop and iOS apps MIT-licensed. Free for individuals; Teams is $20/user/month (free during beta). Runs on macOS, Windows, Linux and iOS — [nimbalyst.com (vendor-authored)](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Paradev (formerly Superset):** Claude Code, Codex, Cursor Agent, OpenCode, Gemini, Amp and Copilot in worktrees, with remote hosts. Free; Pro $20/user/month and Team $60/user/month as of Nov 2026. macOS, with Linux experimental — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Paneflow:** MIT, free, macOS and Linux, for any shell-launched agent — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Sculptor (Imbue):** an early research preview for macOS (Apple Silicon) and Linux. One source says agents run in Docker containers; another says worktrees, with an experimental container backend. Licence is "not stated" in one source and "MIT, a few hundred stars" in another — conflict between [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/) and [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Opcode (formerly Claudia):** AGPL-3.0, Claude Code-first, "no longer actively developed" — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Mux:** AGPL-3.0, its own multi-model agent loop, local, worktree or SSH workspaces — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **crystl:** macOS only, any CLI agent. Free tier; "Guild" is $170/year for orchestration and phone access (vendor's own tool) — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Other 2026 entrants found, all with self-described claims and none verified:**
  - Parallel Code (open source, macOS and Linux): Claude Code, Codex, Copilot, OpenCode and Antigravity in worktrees, on a board "sorted by what they need from you" — [GitHub](https://github.com/johannesjo/parallel-code)
  - Agents Dashboard (open source, Windows): terminal panes that flag which agent needs you — [GitHub](https://github.com/andrei-cicortas/agents-dashboard)
  - amux: tmux plus a phone dashboard; claims about 200–400 MB RAM per Claude Code session (vendor estimate) — [amux](https://amux.io/guides/running-10-plus-agents/)
  - Flex Hydra — [flexhydra.dev](https://flexhydra.dev/parallel-agents); Jaade — [jaade.app](https://jaade.app/parallel-agents); AgentsRoom — [agentsroom.dev](https://agentsroom.dev/features/multi-project-multi-agent)

**Mobile/remote control and cloud orchestrators that died or pivoted**
- **Terragon:** a cloud background orchestrator for Claude Code, Codex and others. It shut down; the open-source snapshot repo is dated 16 Jan 2026 and offered "as-is, no maintenance" — [terragon-oss README](https://raw.githubusercontent.com/terragon-labs/terragon-oss/main/README.md)
- **Omnara (YC):** originally a web/mobile "command center" for local Claude Code and other agents. Its README now says the team migrated to a voice-first agent platform built on the Claude Agent SDK, and a 28 Jan 2026 post reportedly labels the remote-coding product historical — [Omnara GitHub](https://github.com/omnara-ai/omnara); [RuntimeWire (low-quality source)](https://runtimewire.com/article/startup-spotlight-omnara-agent-control-plane)

**Vendor-native multi-session views**
- **Claude Code agent view** (beta, changelog dated 11 May 2026): `claude agents` lists every background session (running, waiting on you, done). `claude --bg [task]` or `/bg` sends work to the background, and you get notifications when a session needs input, finishes or fails. Sessions are local only; Anthropic points to "Projects" for cloud parallel sessions. It needs Claude Code v2.1.139 or later and is a research preview — [Claude Code docs: agent view](https://code.claude.com/docs/en/agent-view); [changelog](https://claude.com/changelog/claude-code-agent-view)
- **Claude Code agent teams:** experimental and off by default. By default you see the lead's summary, not each worker's transcript — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **GitHub Agent HQ / Mission Control** (announced at Universe, late Oct 2025, so the launch details may be stale): one "mission control" across github.com, VS Code, mobile and the CLI to assign work to several agents at once. Agents: Copilot, Claude (Anthropic) and Codex (OpenAI), in public preview at launch, with Google Jules, Cognition and xAI announced. Agents can only commit to designated branches; admins control which agents and models are allowed and get usage metrics. Third-party agents require paid Copilot subscriptions, and each repo must enable Claude/Codex — [GitHub blog: Agent HQ](https://github.blog/news-insights/company-news/welcome-home-agents/); [GitHub blog: Claude and Codex on Agent HQ](https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/); [The New Stack](https://thenewstack.io/github-embraces-the-coding-agent-competition-with-agent-hq/)
- **OpenAI Codex cloud:** one VM per task from a published environment. Included with ChatGPT Plus ($20) and up, not Free or Go. Plus gets a 2 vCPU/8 GiB VM, Pro (from $100) and higher get 4 vCPU/16 GiB. Usage draws from a plan allowance, and you can buy credits past it — [opencomputer.dev / roundup](https://opencomputer.dev/blog/codex-alternatives/); [boxes.dev](https://boxes.dev/guides/best-cloud-coding-agents) (third-party; verify against the OpenAI pricing page)
- **Cursor cloud agents:** Cursor's own agent only (not Claude Code or Codex), an isolated VM with a desktop, and it returns a PR with test evidence. The cloud tier is Premium at $30/month; reported plans are Free, Plus $8, Premium $30, Super $100, Ultra $200, Teams from $30/user — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/); [ssojet roundup](https://ssojet.com/blog/best-cloud-coding-agents) (sources disagree; Cursor reprices often)
- **Devin:** a Linux VM per session. Reported pricing is Free $0, Pro $20/month, Max $200/month, Teams $80/month base plus $40 per seat, with overage at API rates — [techsy.io](https://techsy.io/en/blog/background-coding-agents-compared); [rework.com](https://resources.rework.com/tools/ai-coding/best-devin-alternatives) (third-party; this pricing differs from Devin's older ACU-only model, so verify)
- **Factory (Droids):** long-lived cloud machines shared across sessions. Reported tiers: Pro $20, Plus $100 (managed Droid Computers), Max $200, Teams $60 plus $40/seat, with rolling 5-hour, 7-day and 30-day limits; possibly a free BYO-inference plan — [agentpedia.codes](https://agentpedia.codes/blog/best-cloud-background-coding-agents-2026) / [ssojet](https://ssojet.com/blog/best-cloud-coding-agents) (third-party)
- **Warp:** documents running Claude Code and Codex side by side in tabs and panes, as a DIY multi-agent surface — [Warp docs](https://docs.warp.dev/guides/agent-workflows/how-to-run-multiple-ai-coding-agents/)
- **Northflank:** cloud "Harnesses" give each agent its own branch, compute, filesystem and credentials — [Northflank blog](https://northflank.com/blog/how-to-run-multiple-coding-agents-in-parallel)

### Inferences
- GitHub Agent HQ is the only surveyed surface that natively puts Claude, Codex, Copilot and (announced) Cognition agents in one panel with branch-level governance. If iStack's agents work through GitHub issues and PRs, it is the strongest "buy" candidate for the cloud-agent half. It does not cover local Claude Code sessions or Devin's own web app, and it shows Copilot usage, not cross-vendor cost.
- For local agents, Claude Code's own agent view now covers "which session needs me" for Claude. Third-party wrappers mainly add multi-vendor support (Codex, Gemini) and diff review.
- Everything with a company behind it and a closed licence in this category (Conductor, Crystal, Terragon, Omnara) was disrupted within about 12 months. Treat any third-party orchestrator as replaceable.

### Gaps
- Zed agent panel: no source retrieved in this pass on multi-agent views or supported external agents (ACP). Not assessed.
- Session UI details for Devin, Factory, Codex cloud and Cursor (how they show live progress, plans, diffs, handoffs): the searches returned only pricing and architecture. Needs direct vendor docs or hands-on trials.
- Current GitHub Agent HQ pricing and tier requirements as of Dec 2026, and whether Cognition/Devin actually shipped in Agent HQ, were not verified (sources date from Oct–Nov 2025).
- Conductor's real status as of mid-Dec 2026 is unresolved (sources conflict).
- Vibe Kanban's exact maintainer and governance after the shutdown, and whether the "sunsetting" banner reflects the current fork, are unclear.

## Q2. Observability and usage/cost tracking: what exists, and what can aggregate across Anthropic, OpenAI and Devin?

### Takeaway
Every vendor exposes an admin-key usage or cost API (Anthropic Admin API, OpenAI `/organization/costs` and usage, Devin consumption), but none aggregates the others. Devin's consumption API is Enterprise-only, and subscription-billed usage (Claude Max, ChatGPT plans) does not appear in API cost reports. Cross-vendor aggregation therefore means building a small collector yourself, or using ccusage locally (Claude Code plus Codex logs) and Langfuse (MIT, self-hostable) with OpenTelemetry `gen_ai.*` attributes or its gateway.

### Cited findings

**Anthropic**
- **Legacy Usage and Cost API:** `GET /v1/organizations/usage_report/messages` (buckets of 1m, 1h or 1d; filter and group by API key, workspace, model, service tier, context window, inference_geo, speed) and `GET /v1/organizations/cost_report` (daily only, USD, group by workspace or description). Requires an Admin API key (`sk-ant-admin01-…`). Usage data lands about 30 minutes after a request; polling once a minute is supported — [Anthropic docs](https://platform.claude.com/docs/en/build-with-claude/usage-cost-api)
- Anthropic now steers new integrations to the **Usage and Cost Analytics API (beta)**. Per-user Claude Code cost comes from `products[]=claude_code&group_by[]=actor`; a separate **Claude Code Analytics API** gives per-user estimated cost and productivity metrics — [Anthropic docs](https://platform.claude.com/docs/en/build-with-claude/usage-cost-api)
- **Constraints for a solo founder:** the Admin API is not available on the claude.ai Team plan, and an individual Console account cannot create an Admin key until it sets up an organization — [Anthropic docs](https://platform.claude.com/docs/en/build-with-claude/usage-cost-api). Native reports come up empty for Claude Code run via Bedrock or other cloud providers — [Langfuse guide](https://langfuse.com/resources/engineering/claude-code-usage-cost-tracking)
- **Claude Code OpenTelemetry:** Claude Code emits OTLP metrics and events (tokens, cost) to your own collector, with resource attributes such as team or cost center — [Langfuse guide](https://langfuse.com/resources/engineering/claude-code-usage-cost-tracking); [freeCodeCamp](https://freecodecamp.org/news/claude-code-observability-with-opentelemetry). OpenAI and Anthropic SDK instrumentation both emit the `gen_ai.*` semantic attributes, so one backend can serve both vendors — [Uptrace](https://uptrace.dev/blog/llm-cost-monitoring)

**OpenAI**
- The Usage API (by minute, hour or day; filter by API key, project, user, model) and the Costs endpoint (daily spend, `GET /organization/costs`) both need an **admin key** — [OpenAI community announcement](https://community.openai.com/t/introducing-the-usage-api-track-api-usage-and-costs-programmatically/1043058) (Dec 2024, older than mid-2025 but still referenced); [OpenAI API reference](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage); [OpenAI cookbook](https://developers.openai.com/cookbook/examples/completions_usage_api)
- Open feature request: API key *name* is not returned in usage/cost responses — [OpenAI community](https://community.openai.com/t/feature-request-include-api-key-name-or-group-by-api-key-name-in-the-usage-costs-api-responses/1385288)
- No source found describing a Codex-specific usage dashboard or API. Codex on ChatGPT plans draws from a plan allowance — [opencomputer.dev](https://opencomputer.dev/blog/codex-alternatives/)

**Devin (Cognition)**
- `GET /v3/enterprise/consumption/daily` (ACUs by date), `GET /v2/enterprise/consumption/daily` (by date and org), and `/v2/enterprise/consumption/daily/{user_id}`. The billing-day boundary is midnight PST. **Only available on the Enterprise plan with an enterprise admin key.** A beta per-user usage-analysis endpoint and PR/session metrics endpoints also exist. The Desktop Analytics consumption endpoint is limited to 10 requests per hour — [Devin docs: daily consumption](https://docs.devin.ai/api-reference/v2/consumption/daily-consumption); [v3](https://docs.devin.ai/api-reference/v3/consumption/consumption-daily); [Enterprise API overview](https://docs.devin.ai/enterprise/api-reference/overview)

**Local and cross-tool aggregators**
- **ccusage:** a local CLI that reads the usage files coding CLIs already write. It covers several tools, including Claude Code and Codex, and with no source argument it aggregates all detected sources into daily, weekly, monthly or session reports — [ccusage guide](https://raw.githubusercontent.com/ryoppippi/ccusage/main/docs/guide/index.md)
- **Langfuse:** an AI Gateway between agents and providers records real API-call cost per developer, team and agent across Claude Code, Codex, Copilot, OpenCode and Pi, in one project dashboard. Limits: the gateway needs API billing (Claude Code API billing only, Codex API key only, Copilot BYOK only), so subscription users must use the hooks or OTel route, which only *estimates* cost from tokens — [Langfuse: coding-agent cost tracking](https://langfuse.com/resources/engineering/coding-agent-cost-tracking). Devin and Cursor are not covered there.
- **Langfuse licence:** MIT except the `ee` folders. Self-host is unlimited; the cloud free tier is 50k observations/month. Acquired by ClickHouse (announced Jan 2026) — [pydantic.dev roundup](https://pydantic.dev/articles/best-langfuse-alternatives); [morphllm roundup](https://www.morphllm.com/ai-agent-observability-tools)
- **Arize Phoenix:** Elastic License 2.0 (source-available, not OSI), self-hosts on SQLite or Postgres. The paid Arize AX cloud has a 25k spans/month free tier. Arize was being acquired by Dynatrace (completion status conflicts between sources) — [pydantic.dev](https://pydantic.dev/articles/best-langfuse-alternatives); [morphllm](https://www.morphllm.com/ai-agent-observability-tools)
- **LangSmith:** closed source; self-hosting is Enterprise-only; free tier 5k traces/month — [pydantic.dev](https://pydantic.dev/articles/best-langfuse-alternatives)
- **Braintrust:** free tier of 1M spans plus 10k eval runs/month with unlimited users. Self-host claims conflict (cloud-only vs Apache-2.0 Docker), so verify — [pydantic.dev](https://pydantic.dev/articles/best-langfuse-alternatives); [dev.to comparison](https://dev.to/gabrielanhaia/langfuse-vs-langsmith-vs-phoenix-vs-braintrust-the-honest-2026-comparison-253p)
- **Helicone:** active development stopped after the Mintlify acquisition — [morphllm](https://www.morphllm.com/ai-agent-observability-tools)
- **AgentOps:** listed as MIT by one roundup, unconfirmed; no pricing found — [rework.com](https://resources.rework.com/tools/ai-data-infra/best-langfuse-alternatives)
- Anthropic lists partner integrations for its usage and cost data: Datadog, Grafana Cloud, Honeycomb, Vantage, CloudZero, Harness, and Tempo (which attributes cost to Jira work items) — [Anthropic docs](https://platform.claude.com/docs/en/build-with-claude/usage-cost-api)

### Inferences
- **No single product aggregates Anthropic, OpenAI and Devin ACUs.** FinOps tools (Vantage, CloudZero) may cover Anthropic and OpenAI, but Devin is a gap. Unless iStack is on Devin Enterprise, Devin cost must be read from its web dashboard or estimated from plan price.
- **Per-ticket cost** is not offered by any tool found, except Tempo's Jira attribution for Anthropic. It requires iStack to tag every session with a ticket ID (OTel resource attribute, Langfuse metadata, or worktree/branch naming) and join that against vendor usage.
- If agents run on subscriptions (Claude Max, ChatGPT Pro), "cost" is an imputed number from token logs (ccusage, OTel), not billed dollars. The dashboard should label it that way.
- Langfuse self-hosted is the best-licensed (MIT) and best-documented trace and cost store for coding agents, but its ClickHouse ownership and the gateway's API-billing requirement are tradeoffs.

### Gaps
- Whether ccusage now parses Gemini CLI, OpenCode or Devin data: only "Claude Code and Codex, among others" was confirmed.
- Field names in Claude Code's OTel metrics, and whether OTel carries session or subagent IDs suitable for handoff graphs: not fetched.
- CodeRabbit and Greptile usage/cost APIs: not researched (out of budget).
- AgentOps' current licence and pricing are unverified.

## Q3. What do these UIs show well, and what do users say is missing?

### Takeaway
Current tools are good at "which agent needs me" status, worktree isolation, and diff/PR review per agent. The persistent complaint is that the **human review bandwidth** is the bottleneck, not agent visibility. Missing pieces: orchestrator-to-worker transcript visibility, dependency awareness between parallel tasks, per-ticket cost, and proof/evidence surfaced in the review queue.

### Cited findings
- **Shown well:**
  - Status-at-a-glance: Parallel Code's board "sorted by what they need from you"; Flex Hydra's amber/green/gray states; Claude Code agent view's running/waiting/done list with notifications — [Parallel Code](https://github.com/johannesjo/parallel-code); [Flex Hydra](https://flexhydra.dev/parallel-agents); [Claude Code docs](https://code.claude.com/docs/en/agent-view)
  - Diff review with inline comments back to the agent, plus a live app preview per workspace (Vibe Kanban) — [GitHub](https://github.com/BloopAI/vibe-kanban)
  - PR with test evidence (Cursor cloud agents) — [ssojet](https://ssojet.com/blog/best-cloud-coding-agents)
- **Review is the bottleneck:**
  - Simon Willison (Oct 2025): the natural bottleneck is "how fast I can review the results" — [simonwillison.net](https://simonwillison.net/2025/Oct/5/parallel-coding-agents/)
  - An HN poster running an orchestrator agent that reads the backlog, splits work and spawns agents (peak about 16 in parallel on one repo) reports mostly just reviewing PRs — [HN thread](https://news.ycombinator.com/item?id=47219229)
  - Further on the same theme — [Addy Osmani: "Your AI coding agents need a manager"](https://addyosmani.com/blog/coding-agents-manager/); [dev.to: agents opening PRs faster than teams can review](https://dev.to/code-board/ai-agents-are-opening-prs-faster-than-teams-can-review-them-37m6)
- **Isolation leaks:** in one 10-agent run, 3 agents wrote into the main working tree despite each having a worktree — [Bernstein blog](https://bernstein.readthedocs.io/en/latest/blog/ten-agents-one-release/). Another practitioner puts the practical limit at 3–5 parallel agents per codebase because of merging — [dev.to](https://dev.to/switchmandev/i-tried-running-multiple-ai-coding-agents-on-one-repo-it-got-messy-fast-56d1)
- **Hidden dependencies:** working out which tasks are truly independent is hard, and ordering dependencies surface late. Manual coordination across terminals becomes "a full-time coordination job" — [dev.to (battyterm)](https://dev.to/battyterm/how-to-supervise-ai-coding-agents-without-losing-your-mind-53m4); [Mergify blog](https://mergify.com/blog/how-agents-work-with-parallel-agents)
- **Agent-to-agent handoff visibility:** Claude Code agent teams show the lead's summary by default, not each worker's transcript — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Mitigations practitioners suggest:** smaller reviews, automated reviewers before the human, and merge gates on tests — [dev.to (battyterm)](https://dev.to/battyterm/how-to-supervise-ai-coding-agents-without-losing-your-mind-53m4)

### Inferences
- For iStack, the highest-value UI is a **review inbox**: per ticket, show the diff, proof artifacts (test output, screenshots, e2e traces), review-bot verdicts (CodeRabbit/Greptile), cost so far, and the orchestrator's brief and the agent's report. A live wall of terminals matters less.
- Handoff graphs (orchestrator → worker → reviewer) are not shown by any surveyed tool. That is the genuinely missing piece, and it only works if iStack's own orchestrator logs briefs and reports as structured events.

### Gaps
- Few direct HN/Reddit threads were retrieved (one HN thread); most complaint evidence comes from blogs. User complaints specific to Conductor, Agent HQ or Codex cloud UIs were not found.
- No user research found on per-ticket cost views specifically; that need is inferred.

## Q4. Open-source bases to fork for a custom multi-vendor dashboard

### Takeaway
The most complete permissively-licensed base is Vibe Kanban (Apache-2.0, Rust plus TypeScript, about 29k stars, broad agent support, diff review and preview), but it has no company behind it and carries a sunsetting banner. Claude Squad is solid but AGPL. Langfuse (MIT core) is the obvious fork-free base for the trace/cost data layer. Smaller MIT options (Paneflow, Nimbalyst desktop) exist but are less proven.

### Cited findings
- **Vibe Kanban:** Apache-2.0; Rust/sqlx backend with a pnpm web app; 10 supported agent CLIs; Docker and SSH self-host; about 29k stars and 339 open issues — [GitHub](https://github.com/BloopAI/vibe-kanban). No backing company; releases resumed Nov 2026 — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Claude Squad:** AGPL-3.0, tmux-based. The AGPL licence "is worth checking for internal builds" — [crystl.dev](https://crystl.dev/blog/best-ai-agent-orchestration-tools/)
- **Nimbalyst** desktop and iOS apps are MIT (vendor claim); **Paneflow** is MIT — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Terragon OSS:** a full cloud-orchestrator snapshot, unmaintained since Jan 2026 — [README](https://raw.githubusercontent.com/terragon-labs/terragon-oss/main/README.md)
- **Opcode and Mux:** AGPL; Opcode is unmaintained — [nimbalyst.com](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- **Langfuse:** MIT core, self-hostable — [pydantic.dev](https://pydantic.dev/articles/best-langfuse-alternatives)
- **Parallel Code and Agents Dashboard:** open source, small — [Parallel Code](https://github.com/johannesjo/parallel-code); [Agents Dashboard](https://github.com/andrei-cicortas/agents-dashboard) (licences not checked)

### Inferences
- Forking Vibe Kanban means inheriting a large Rust and TypeScript codebase with 339 open issues and no upstream company, for features iStack only partly needs (kanban plus local worktree runner). It is a better source of patterns to copy (diff-comment-to-agent loop, per-workspace preview) than a base to maintain.
- AGPL bases (Claude Squad, Opcode, Mux) are fine for strictly internal use, but they complicate things if iStack's UI is ever offered to others over a network.

### Gaps
- Licences of Parallel Code and Agents Dashboard were not checked, nor was Sculptor's (sources conflict).
- Vibe Kanban's code quality and how easily its agent adapters extend to Devin's API were not assessed.

## Recommendation (buy / fork / build) for the iStack UI layer

**Build a thin custom UI. Buy the agent-native panels and the data layer, and fork nothing (copy patterns instead).**

1. **Buy/use as-is for driving agents:**
   - Claude Code agent view for local Claude sessions.
   - GitHub Agent HQ / Mission Control if cloud agents (Copilot, Claude, Codex) work through GitHub issues and PRs.
   - Devin's and Codex's own web UIs for their sessions.

   These are maintained by the vendors and stable compared with third-party wrappers.
2. **Buy/self-host the data layer:** Langfuse self-hosted (MIT) or a plain OTel collector, receiving Claude Code OTel and Codex/OpenAI `gen_ai.*` events. Run ccusage for local subscription-usage estimates. Add a small poller for the Anthropic Admin usage/cost API, OpenAI `/organization/costs`, and the Devin consumption API (Enterprise only; otherwise manual entry or estimates).
3. **Build only what nobody has:** a ticket-centric review inbox and handoff view. It covers the orchestrator brief → agent transcript/report → diff → proof artifacts → CodeRabbit/Greptile verdict → cost per ticket. That is likely a few screens over the event store, not a terminal multiplexer.
4. **Do not adopt Conductor** (Meta acquisition, cloud shut down 20 Nov 2026, local app horizon "early 2027"). Also avoid Crystal, Terragon, Omnara (remote product) and Opcode, all dead or pivoted.
5. **If a local multi-vendor runner is wanted now**, use Vibe Kanban or Claude Squad as a disposable tool, not as a foundation.

Reasons:
- **Churn:** this category churned hard in 2026, so keep the replaceable parts replaceable.
- **Nobody solves the real problem:** no product does cross-vendor cost or handoff visibility.
- **The bottleneck is review:** practitioners consistently report review, not visibility, as the bottleneck, so the custom UI should be optimised for review throughput.

## Pushback

- **A "live dashboard of every agent" layer is probably the wrong thing to build first.** Evidence: the consistent practitioner complaint is review bandwidth ([Willison](https://simonwillison.net/2025/Oct/5/parallel-coding-agents/), [HN](https://news.ycombinator.com/item?id=47219229)). "Which agent needs me" is already solved by free tools and by Claude Code itself ([agent view](https://code.claude.com/docs/en/agent-view)). Recommend merging the "control plane UI" into a review/proof inbox rather than a separate monitoring layer.
- **Do not build agent-running/orchestration plumbing in the UI layer.** Vendors now ship background sessions (Claude Code `--bg`), cloud VMs (Codex, Cursor, Devin) and multi-agent assignment (Agent HQ). The UI should observe and review; it should not own process management. Third-party tools that tried to own it mostly died in 2026 (Conductor, Terragon, Crystal, Vibe Kanban's company).
- **"Aggregate cost across vendors" is weaker than it sounds for a solo founder.**
  - Devin's consumption API needs the Enterprise plan ([Devin docs](https://docs.devin.ai/api-reference/v2/consumption/daily-consumption)).
  - Anthropic's Admin API needs a Console organization and is not on the claude.ai Team plan ([Anthropic docs](https://platform.claude.com/docs/en/build-with-claude/usage-cost-api)).
  - Subscription usage only gives estimates ([Langfuse](https://langfuse.com/resources/engineering/coding-agent-cost-tracking)).

  Either move agents to API billing (more accurate cost, possibly higher spend) or accept imputed costs and label them. Decide this before designing the cost UI.
- **Observability and UI may be one layer, not two.** A self-hosted Langfuse already provides trace browsing and cost per agent/session. The custom part may only be the ticket/handoff view on top of it, so consider merging the "observability" and "control plane" layers if they are separate in the iStack design.
- **Per-ticket cost and handoff graphs depend on iStack's orchestrator emitting structured events** (ticket ID, brief, report, parent/child session). This is a schema decision upstream of any UI; without it, no off-the-shelf or custom dashboard can show handoffs.

### Open questions (ambiguities for the coordinator/user)
- **Billing mode:** will Claude and Codex run on subscriptions (Max/Pro) or API billing? This decides whether cost is billed or imputed.
- **Devin plan:** is iStack on Devin Enterprise (programmatic ACU data) or Pro/Teams (no consumption API found)?
- **Where agents work:** in GitHub issues and PRs (making Agent HQ relevant) or mainly in local worktrees?
- **Who uses the UI:** solo use only, or eventually exposed to teammates or customers? This affects AGPL acceptability and auth needs.
- **The iStack layer list itself was not provided to this researcher.** The pushback above assumes separate "control plane UI" and "observability" layers.
