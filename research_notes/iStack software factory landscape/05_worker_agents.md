# Worker agents: capability profiles for routing (as of 2026-12-16)

Scope: the coding agents and models a solo founding engineer can dispatch tickets to, with strengths, how to drive each from code, sandbox, how results come back, and cost. Every claim is dated. Benchmark versions changed during 2026 (Terminal-Bench 2.0 -> 4.x, SWE-bench Verified -> Pro, FrontierCode), so **scores from different versions cannot be compared**. Most December 2026 numbers are vendor-reported.

Method note: about 22 searches and fetches. Primary sources fetched: anthropic.com/claude/fable, OpenAI Codex pricing (learn.chatgpt.com), OpenAI latest-model guide, the Cognition plans blog, and docs.devin.ai search results. Several third-party aggregators were used for cross-checks and are labelled as such. A morphllm SWE-bench Pro leaderboard fetch failed (HTTP 429).

## Q1. What is "Astra 6.3"?

### Takeaway
**Near-certain (about 97%): it is OpenAI's GPT-6.3 Astra (`gpt-6.3-astra`), released 2026-12-11, five days ago.** It is OpenAI's current flagship reasoning model and is available in Codex and the API. It is not a mishearing. The user's belief that it is "best for deep architecture reasoning on very hard problems" is only **partly** supported. On coding it roughly ties Claude Fable 5.2 and leads on some vendor benchmarks. It is much cheaper and faster per task. Independent evidence on architecture-grade reasoning specifically does not exist yet, because the model is five days old.

### Cited Findings
- GPT-6.3 Astra launched 2026-12-11 as OpenAI's "newest flagship" model, rolling out in ChatGPT and Codex and on the standard and fast API endpoints. ChatGPT Plus, Pro and Business usage limits were tripled and API responses are about 25% faster (OpenAI claims). — [SD Times, 2026-12-11](https://sdtimes.com/ai/openai-unveils-gpt-6-3-astra-a-faster-smarter-ai-partner-for-complex-work/)
- It came 24 days after GPT-6.2 Astra, so OpenAI is shipping Astra point releases roughly monthly. — [DataCamp, Dec 2026](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2)
- The OpenAI model family (per the latest-model guide): GPT-6 Astra "for the most demanding work"; GPT-6.1 Sol for complex work at lower cost; GPT-6.1 Terra for visual reasoning and writing; GPT-6 Luna for focused, high-volume tasks. Astra does not support reasoning effort `none` (use `low`). The guide mentions multi-agent delegation, mid-turn steering over WebSockets and async tool calling. — [OpenAI docs: latest model guide](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra.md)
- Specs per Vercel AI Gateway: about 1.05M-token context, 128K max output, $8 / $40 per 1M input/output tokens. — [Vercel AI Gateway](https://vercel.com/ai-gateway/models/openai/gpt-6.3-astra.md)
- The official Codex pricing page confirms API-key pricing for GPT-6.3 Astra of $8 input / $0.40 cached / $40 output per 1M tokens. It is included in Codex Plus ($20/mo) at 18–150 local messages per 5 hours. — [OpenAI Codex pricing](https://learn.chatgpt.com/docs/pricing)
- Pricing above 272K input tokens rises to $16 / $60. — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2)
- Selected in Codex CLI with `codex -m gpt-6.3-astra`. — [toolcolumn (third-party)](https://www.toolcolumn.com/learn/what-is-gpt-6-3-astra)
- Vendor-reported benchmarks (OpenAI table), Astra vs Fable 5.2:
  - Terminal-Bench 4.1: 67.3% vs 65.8%
  - Vals Code Migration v1.1: 89.6% vs 85.8% (Opus 5.5: 80.5%)
  - FrontierCode-AA 2.0: 48.4% vs 48.8%
  — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2); [saifcodes](https://www.saifcodes.com/blog/gpt-6-3-astra-vs-claude-fable-5-2-vs-opus-5-5)
- Independent figures: Artificial Analysis Intelligence Index puts Fable 5.2 at 65 (#1 of 111) and Astra (max effort) at 64 (#2). — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2); [OpenRouter](https://openrouter.ai/openai/gpt-6.3-astra)
- Cost and time per Artificial Analysis index task:

  | Metric | Astra | Fable 5.2 |
  |---|---|---|
  | Cost | $6.13 | $26.54 |
  | Time | 11.7 min | 42.1 min |
  | Output tokens | 44.6K | 274K |
  | Input tokens | 6.7M | 42.8M |

  On Terminal-Bench 4.1 (vendor-run), cost per task was $4.40 for Astra vs $49.98 for Fable. — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2)
- Conflicting anecdotal evidence: one author's long agentic sessions on production code ranked Astra at 78.7%, 5.4 points behind Opus 5.5 and 2.3 behind Fable 5.2. This is a single, unverified tester. — summarized from [search over Dec 2026 comparisons](https://www.eachlabs.ai/blog/gpt-6-3-astra-vs-claude-fable-5-2-vs-opus-5-5)
- Early testers (OpenAI-selected): AMD said it "asks clarifying questions"; Datadog reported roughly half the usual token usage. — [SD Times](https://sdtimes.com/ai/openai-unveils-gpt-6-3-astra-a-faster-smarter-ai-partner-for-complex-work/)
- GPT-6 Astra lacks EU data residency in fast mode. — [OpenAI docs](https://developers.openai.com/api/docs/guides/latest-model/gpt-6-astra.md); [OpenRouter](https://openrouter.ai/openai/gpt-6.3-astra)

### Inferences
- The model is real and current. The likely source of the user's impression is its launch-week coverage, which emphasized hard multi-step and engineering work.
- Astra's edge is **efficiency**: about 4x cheaper and 3.6x faster per task than Fable at near-equal capability. For "deep architecture research" that matters less than answer quality, and Fable is level or slightly ahead on the one independent composite index. Route the hardest design questions to **both** and compare. With costs of a few dollars to tens of dollars per run, this is affordable.

### Gaps
- No independent SWE-bench Pro or METR time-horizon result for GPT-6.3 Astra yet.
- No head-to-head that measures architecture or design quality specifically.
- The OpenAI model page for 6.3 (as opposed to 6) was not found directly. The specs come from Vercel, OpenRouter and the Codex pricing page.

## Q2. Claude: Opus 5.5, Fable 5.2, Claude Code, subagents, Agent SDK, Managed Agents

### Takeaway
Anthropic's lineup:
- **Opus 5.5** (2026-09-22, $4/$20 per 1M tokens) is Anthropic's recommended default for everyday coding.
- **Fable 5.2** (2026-11-09, $8/$40) is its top generally available model for open-ended, multi-repo, long-running work and for orchestrating many subagents. It is #1 on the Artificial Analysis index, but token-hungry.
- For programmatic dispatch:
  - Claude Code headless (`claude -p --output-format json`) and the Claude Agent SDK (Python/TypeScript) run locally or in your CI.
  - Claude Managed Agents (public beta since 2026-04-08) adds a hosted sandbox at $0.08 per active session-hour plus tokens.

### Cited Findings
- Fable 5.2 basics:
  - Announced 2026-11-09, model ID `claude-fable-5-2`.
  - Pricing: $8 / $40 per 1M input/output tokens (down from $10 / $50 for Fable 5.1); cache reads $0.20/M; fast mode up to 2.5x faster at $16 / $80; US-only inference at 1.1x pricing.
  - Available on Pro, Max, Ultra, Team and Enterprise plans, and on AWS, Google Cloud and Microsoft Foundry.

  — [Anthropic: Claude Fable](https://anthropic.com/claude/fable)
- Anthropic's own positioning: Fable 5.2 is "our most capable generally available model for technical fields". It is aimed at large, loosely defined software engineering across multiple repos and long-running agentic work, including coordinating hundreds or more than a thousand subagents. **"For most everyday coding and knowledge work, Anthropic recommends starting with Opus 5.5."** — [Anthropic: Claude Fable](https://anthropic.com/claude/fable)
- Fable 5.2 benchmarks reported by Anthropic (table parsing was imperfect): FrontierCode 2.0 49.1% (xhigh effort); FrontierSWE v2 69.9%; OSWorld 2.1 89.3%. SWE-bench and METR are not listed. — [Anthropic: Claude Fable](https://anthropic.com/claude/fable)
- Fable 5.2 safeguards:
  - Cyber and biology queries flagged by safeguards are automatically routed to weaker models (Opus 4.8 and Opus 5), and API users must configure a "Fallback API".
  - 30-day data retention is the default.
  - A security product could hit the cyber fallback.

  — [Anthropic: Claude Fable](https://anthropic.com/claude/fable)
- Opus 5.5 launched 2026-09-22 (`claude-opus-5-5`), priced at $4 / $20 per 1M tokens, with a 50% batch discount and fast mode at $8 / $40. — [llm-stats](https://llm-stats.com/blog/research/claude-opus-5-5-launch); [prograsec](https://prograsec.com/insights/claude-opus-5-5)
- Opus 5.5's reported SWE-bench Pro score is 89.9% (Opus 5: 79.2%). Third-party pages disagree on the comparison figures (Fable 5.1 given as 81.2% vs 88.2%), so treat the numbers as provisional. Terminal-Bench 4.0 was reported at 66.4%. — [llm-stats](https://llm-stats.com/blog/research/claude-opus-5-5-launch); [respan](https://www.respan.ai/articles/opus-5.5-comparison)
- Claude Code 2.1.224 shipped alongside Fable 5.1 (2026-09-01). Separate coding sessions on the same machine can now message each other directly. — [search summary of Fable 5.1 coverage](https://www.firecrawl.dev/blog/is-fable-5-1-cheaper-than-fable-5)
- Headless/SDK:
  - From other languages, run the CLI as a subprocess with `-p` and `--output-format json`.
  - From 2026-06-15, Agent SDK and `claude -p` usage on subscription plans draws from a separate monthly Agent SDK credit.

  — [Claude Code docs: headless](https://code.claude.com/docs/en/headless.md); [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview.md)
- Claude Managed Agents:
  - Public beta since 2026-04-08, with a hosted secure sandbox and long-running sessions.
  - Billing: tokens at API rates plus $0.08 per active session-hour; idle sessions are free; web search costs $10 per 1,000 calls.
  - No batch or fast-mode discounts. Billed only through the Claude Platform (not Bedrock or Vertex).

  These figures come from third-party sources. — [wavespeed](https://wavespeed.ai/blog/posts/claude-managed-agents-pricing-2026/); [truefoundry](https://www.truefoundry.com/blog/claude-managed-agents-pricing)
- April 2026 snapshot (stale): Claude Code Remote Tasks (cloud, returns a PR, schedulable) was bundled in Pro ($20), Max 5x ($100) and Max 20x ($200), running Opus 4.7. — [Techsy, updated 2026-12-09](https://techsy.io/en/blog/background-coding-agents-compared)
- Practitioner consensus (Dec 2026 roundups): Claude Code is the default for experienced developers doing large multi-file terminal work and is the most customizable (hooks, skills). Its downsides are the highest token spend and tight limits on lower plans. — [AIToolsReview, Dec 2026](https://aitoolsreview.co.uk/insights/best-ai-coding-agents); [Firecrawl](https://www.firecrawl.dev/blog/best-ai-coding-agents)

### Inferences
- In the orchestrator, Claude has two roles:
  1. Opus 5.5 as the cost-effective workhorse for medium-to-hard implementation.
  2. Fable 5.2 for long-horizon, ambiguous, multi-repo work and for fan-out to subagents.
- Fable spends about 6x the tokens of Astra per task, so reserve it for tickets where depth pays.
- The Agent SDK in your own container or CI is the cheapest and most controllable dispatch path. Managed Agents removes the sandbox upkeep for $0.08 per session-hour, which is trivial next to token costs.

### Gaps
- Current Claude subscription prices (Pro, Max, Ultra) and Agent SDK credit amounts were not confirmed on an official page.
- No official SWE-bench Pro score for Fable 5.2.
- Claude Code's cloud/remote task offering for December 2026 was not re-verified (the Techsy data is from April 2026).

## Q3. OpenAI Codex (CLI, cloud, SDK)

### Takeaway
Codex is the cheapest strong option and best for parallel cloud tasks:
- **Plus at $20/mo** includes GPT-6.3 Astra, cloud tasks, GitHub auto-review and Slack.
- **Dispatch paths:** `@codex` on GitHub issues and PRs, the web UI, `codex exec` in CI, or the Codex SDK.
- **API-key mode** has no cloud features and is billed at API rates.

### Cited Findings
- Plans:

  | Plan | Price | Notes |
  |---|---|---|
  | Free | $0 | GPT-6 Luna only |
  | Go | $8 | GPT-6 Luna only |
  | Plus | $20 | Web, CLI, IDE, iOS, auto code review, Slack; GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Luna |
  | Pro | $100 / $200 / $500 | No 5-hour limit currently; Ultrafast on eligible tiers |
  | Business | $20–25/user | Larger cloud VMs, SSO |
  | API key | API rates | CLI, SDK or IDE; no GitHub review or Slack |

  — [OpenAI Codex pricing](https://learn.chatgpt.com/docs/pricing)
- Per-5-hour local message limits on Plus: Astra 18–150, Sol 17–180, Luna 350–3,000.
- Credits per 1M tokens (input / cached / output): Astra 200 / 10 / 1,000; Sol 50 / 2.5 / 250.
- A typical Sol task uses about 2–15 credits.
- GPT-6.2 Sol via API costs $2 / $0.10 / $10.

— [OpenAI Codex pricing](https://learn.chatgpt.com/docs/pricing)
- Cloud tasks run in the background, in parallel, in Codex's own cloud environment. Tagging `@codex` on GitHub issues or PRs starts tasks. — [OpenAI Codex web docs](https://developers.openai.com/codex/cloud)
- The SDK and GitHub Actions are the embedding paths. A community thread recommends `codex exec` for CI, or the SDK for custom automation. — [OpenAI: Codex GA](https://openai.com/index/codex-now-generally-available); [OpenAI community](https://community.openai.com/t/automatic-rules-as-triggers-for-codex-cloud-workflows/1381221)
- Older figures: Codex led Terminal-Bench 2.0 at 77.3% (GPT-5.3-Codex, Feb 2026) and a typical bug fix cost about $0.20–1. Weaknesses cited: unpredictable token billing and a loosely integrated CLI. — [Techsy, Apr/Dec 2026](https://techsy.io/en/blog/background-coding-agents-compared); [simonw gist, Feb 2026](https://gist.github.com/simonw/3bff274abcbbbf8766e9437a542db248)
- Practitioner note: the five-hour usage limit can cut tasks off mid-stream. — [Firecrawl](https://www.firecrawl.dev/blog/best-ai-coding-agents)

### Inferences
- **GPT-6.2 Sol at $2/$10 is about 4x cheaper than Astra** and the natural pick for small, isolated parallel tasks. Astra is for hard ones, and Luna for trivial ones.
- For programmatic routing, the SDK or `codex exec` with an API key gives predictable per-token billing. `@codex` on GitHub is the zero-code way in, but it draws from the ChatGPT plan.

### Gaps
- The Codex SDK and cloud API surface as of December 2026 (for example, whether cloud tasks can be created via a public REST API) was not verified on primary docs.
- The Pro tier quotas were not enumerated.

## Q4. Devin (Cognition)

### Takeaway
Devin is the most autonomous "assign a ticket, get a PR back" agent. It runs in a full VM with a browser and has a REST API (v3 sessions).
- **Self-serve plans (since 2026-04-14):** Free, Pro $20/mo, Max $200/mo, Teams (usage-based, $80/mo minimum). Enterprise is billed in ACUs.
- **Practitioner verdict:** excellent for well-specified backlog items, expensive and unpredictable for vague ones.

### Cited Findings
- Plans (2026-04-14): Free (limited); Pro $20/mo; Max $200/mo; Teams usage-based with an $80/mo minimum; Enterprise custom (ACUs). Self-serve overage is billed in dollars, not ACUs, but the rates are not published there. Models are not named. — [Cognition blog, 2026-04-14](https://cognition.com/blog/new-self-serve-plans-for-devin)
- Enterprise is billed in ACUs at the order-form rate. ACUs track actions and VM runtime but are not consumed while waiting for a user reply or a test run. Sessions sleep after about 5 minutes idle. Windows sessions cost about 9% more. — [Devin docs: usage](https://docs.devin.ai/admin/billing/usage)
- API:
  - Create session: `POST /v3/organizations/{org_id}/sessions`.
  - A separate endpoint sends messages to an active session and auto-resumes it if suspended.
  - The V3 consumption API returns ACU use per session per day.
  - Base URL `https://api.devin.ai`; authenticated with a service-user token.

  — [Devin API: create session](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions.md); [Devin API release notes](https://docs.devin.ai/api-reference/release-notes); [Devin docs: ACU limits](https://docs.devin.ai/admin/billing/acu-limits.md)
- Older pricing (pre-April 2026): $20/mo plus $2.25 per ACU; Team $500/mo with 250 ACUs. A typical bug fix cost $4.50–6.75 (2–3 ACUs). Strengths: highest autonomy; the browser reads docs unprompted. Weaknesses: unpredictable ACU cost; needs precise acceptance criteria. — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared)
- Devin is positioned as an async cloud engineer you delegate to, versus Claude Code as a synchronous partner you steer. Recommended for teams with clear issues and strong review processes. — [dupple / daily.dev roundups, 2026](https://dupple.com/learn/best-ai-coding-agents)

### Inferences
- For a solo engineer who already has Claude Code and Codex, Devin's marginal value is its turnkey VM, browser and PR loop, plus Slack/Linear assignment. That is real but overlaps with Codex cloud, Cursor Cloud Agents and Claude Managed Agents at lower cost.
- Use it as a trial lane for well-specified tickets, not as a primary worker.

### Gaps
- Underlying models, current concurrency limits per plan, and dollar overage rates are not published on the pages found.
- No 2026 independent benchmark of Devin found.

## Q5. Alternatives worth considering (December 2026 status)

### Takeaway
- **Google Jules is shutting down** (read-only since 2026-11-11, off 2026-12-31).
- **Gemini CLI was replaced by Antigravity CLI** (announced 2026-05-19). Gemini 4 Carbon and Neon are the current Google coding models.
- **Cursor Cloud Agents and the GitHub Copilot coding agent** are the cheapest PR-returning async options.
- **Factory Droids and Amp** are credible but add little for a solo developer.
- **OpenHands** is the self-hosted, open-source fallback.

### Cited Findings
- Google Jules: read-only since 2026-11-11, shut down 2026-12-31. Google Antigravity is its successor bet. — [Techsy, updated 2026-12-09](https://techsy.io/en/blog/background-coding-agents-compared)
- Gemini CLI to Antigravity CLI: the transition was announced 2026-05-19, and Gemini CLI stopped working for consumer accounts on 2026-06-18. — [Google Developers Blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/); [Terminal Trove](https://terminaltrove.com/ai-coding-agents/antigravity-cli/)
- Antigravity 2.0 (I/O 2026) added a desktop app, CLI and SDK. — [The Next Web](https://thenextweb.com/news/google-antigravity-2-desktop-cli-sdk-io-2026)
- Gemini 4 Carbon:
  - Google calls it its strongest model for long-horizon software engineering.
  - It reportedly placed #4 on Terminal-Bench 4.1 (64.5%) and #3 of 9 on Artificial Analysis's Coding Agent Index (55%).
  - Gemini 4 Neon is now the default model.

  — [Antigravity changelog](https://antigravity.google/docs/changelog?tab=extensions); [Terminal Trove](https://terminaltrove.com/ai-coding-agents/antigravity-cli/)
- Cursor:
  - Background agents were renamed Cloud Agents; they run in isolated VMs and work with GitHub, GitLab, Bitbucket and Azure DevOps.
  - The April snapshot had up to 8 parallel agents, dispatched from Slack, Linear, GitHub or the editor, with frontier-model usage burning the included budget fast.

  — [agentpedia](https://agentpedia.codes/blog/best-cloud-background-coding-agents-2026); [Techsy](https://techsy.io/en/blog/background-coding-agents-compared)
- GitHub Copilot coding agent:
  - You assign a GitHub issue like a teammate and it opens a PR. It runs on a GitHub-managed runner and works only with GitHub-hosted repos.
  - Pricing: Pro $10, Pro+ $39, Business $19/user, Enterprise $39/user, with premium-request budgets.
  - The cheapest paid entry, but Pro's budget runs out quickly.

  — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared); [dbggr](https://dbggr.dev/articles/ai-coding-agents-compared/)
- Factory Droids:
  - Multi-model routing; cloud or local, and the only on-prem-capable option in Techsy's list.
  - $20/mo; "Missions" coordinates Droids on multi-day work; reported $150M Series C in 2026.
  - Techsy says it adds overhead for solo developers.

  — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared); [ssojet](https://ssojet.com/blog/best-cloud-coding-agents); [newmarketpitch](https://newmarketpitch.com/blogs/news/agentic-ai-coding-agents-company)
- Amp (Sourcegraph): cloud machines called "orbs"; Individual plan $20/mo. — [agentpedia](https://agentpedia.codes/blog/best-cloud-background-coding-agents-2026)
- OpenHands: open source and self-hosted, suited to regulated environments, but you maintain the sandbox. Aider is the cheapest background-style option if you have CI. — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared)
- Terminal-Bench 2.0 (Feb 2026): Factory's Droid with GPT-5.3-Codex led at 77.3%. This is evidence that the harness matters as much as the model. — [simonw gist](https://gist.github.com/simonw/3bff274abcbbbf8766e9437a542db248)
- A Snorkel write-up says the top 10 on Terminal-Bench cluster within about 7 points, and that "gaps are smaller than they look". — [Snorkel](https://snorkel.ai/leaderboard/terminal-bench-2-0/)

### Inferences
- Copilot's coding agent can also run Claude or GPT models. At $10–39/mo it is a cheap GitHub-native "assign issue" lane for small, isolated tasks if the repo is on GitHub.
- Drop Jules and Gemini CLI from consideration. Revisit Antigravity only if Gemini 4 Carbon shows a clear lead.

### Gaps
- Augment: no 2026 data found.
- No December 2026 news found for Cursor, Copilot, Amp or Factory. Pricing and figures above are 1–8 months old.
- No 2026 entrant clearly displaced the big three (Claude, OpenAI, Devin) in sources found.
- YC credits and deals for any of these vendors could not be verified. Do not assume any.

## Q6. Practitioner guidance by task type, and head-to-heads

### Takeaway
Practitioners in 2026 converge on four points:
1. Async cloud agents (Devin, Codex cloud, Copilot, Cursor Cloud) suit well-scoped bug fixes, dependency upgrades, repetitive refactors and migrations.
2. Inline or steered agents (Claude Code, Cursor) suit exploration and novel work.
3. Codex or Cursor are cheaper per task than Devin for routine work.
4. No model wins everywhere, so test on your own repo.

### Cited Findings
- Decision matrix:
  - Use async agents for well-scoped bug fixes, dependency upgrades, repetitive refactors and multi-file migrations, especially tasks over 15 minutes or 3+ in parallel.
  - Use inline agents for exploration, prototyping and novel work.
  - For cost-sensitive routine work, Codex or Cursor are cheaper than Devin.

  — [Techsy, Dec 2026](https://techsy.io/en/blog/background-coding-agents-compared)
- Astra vs Fable recommendations (DataCamp, Dec 2026):
  - Astra is the default for general agentic coding on cost and speed ("coding is a tie").
  - Astra for migrations (Vals Code Migration +4 points).
  - Fable for requests over 272K input tokens and for cache-heavy loops.
  - Fable for computer-use agents (OSWorld 2.1).

  — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2)
- METR Q4 2026 update (2026-11-20): models are still improving fast but are weaker on tasks requiring judgment, and time-horizon doubling continues. An early METR evaluation reportedly gave Claude Mythos an 80% time horizon of about 3 hours and a 50% horizon of about 17 hours (secondary source; Mythos 5.2 access is gated behind verification programs). — [METR Q4 2026 update](https://metr.org/blog/2026-11-20-q4-2026-capability-update/); [MIT Technology Review, 2026-11-20](https://technologyreview.com/2026/11/20/1149399/the-most-misunderstood-graph-in-ai-just-got-a-major-update); [cryptobriefing](https://cryptobriefing.com/metr-ai-time-horizon-report-judgment-tasks/); [Anthropic: Claude Fable](https://anthropic.com/claude/fable)
- Bottom line from December 2026 comparison coverage: on vendor benchmarks Astra roughly ties the Claude models on coding and is cheaper, while independent results are mixed. "A repo-specific trial is probably the most reliable way to decide." — [search synthesis over bito, trendingtopics, DataCamp, eachlabs](https://www.trendingtopics.eu/gpt-6-3-astra-openai-model/)

### Recommended starting capability profile (draft; costs are rough, as of 2026-12-16)

| Task type | First choice | Fallback | Why | Rough cost |
|---|---|---|---|---|
| Deep architecture research / very hard design | **Run both, compare:** GPT-6.3 Astra (Codex, high/max effort) and Claude Fable 5.2 (Claude Code) | Opus 5.5 | They are statistically tied at the frontier (AA index 64 vs 65). Two independent takes beat one, and disagreement is signal. Fable is better on huge context (>272K) and long ambiguous multi-repo work. | Astra ~$5–10 per run; Fable ~$25–50 per run (AA/TB4.1 per-task figures) |
| Medium-to-hard implementation (multi-file feature) | **Claude Code + Opus 5.5** | Codex + GPT-6.3 Astra | Anthropic's recommended default for everyday coding. It is the strongest steerable harness (hooks, skills, subagents), and the practitioner default. | $4/$20 per M tokens, or a Max subscription |
| Small isolated parallel tasks | **Codex cloud / `codex exec` with GPT-6.2 Sol** | Copilot coding agent (assign issue); Cursor Cloud Agents | Cheapest strong model ($2/$10), native parallel cloud sandboxes, `@codex` on GitHub. | ~2–15 credits per task; cents to ~$1 |
| Bug reproduction (failing test first) | **Claude Code (Opus 5.5)** locally or in CI via the Agent SDK | Codex + Astra (OpenAI claims autonomous debugging of broken tests and build errors) | Needs a real environment and tight steering. The local harness sees your dev setup. | Low single dollars |
| Migrations (framework or language upgrades, codemods) | **Codex + GPT-6.3 Astra** | Devin (well-specified, long-running), or Fable 5.2 for huge codebases | Astra leads Vals Code Migration (89.6% vs 85.8% Fable and 80.5% Opus; vendor-reported). It is cheap enough to shard. | ~$4–6 per task-equivalent |
| Well-specified backlog ticket, "fire and forget" with PR | Codex cloud (Astra or Sol) | Devin | Same PR loop at a fraction of the ACU cost. Devin's edge is its browser plus VM autonomy. | Codex plan; Devin Pro $20 / Max $200 plus overage |

### Inferences
- Route on two axes: ambiguity (high: Fable or Astra; low: Sol, Luna or Copilot) and steerability needs (needs local env: Claude Code or Codex CLI; isolated: cloud).
- Because the top models are within noise of each other, the routing table should be **evidence-driven from your own tickets**. Log the outcome (merged, rework needed, cost) per agent and task type, and re-route monthly. Models change monthly; Astra had a point release every ~24 days.

### Gaps
- No published 2026 head-to-head covering bug reproduction specifically.
- No independent comparison of Devin vs Codex cloud vs Claude remote on the same ticket set in December 2026.

## Pushback

### Takeaway
The worker layer should **start with two vendors (Anthropic and OpenAI), not four or more**, with routing driven by measured outcomes on your own repo rather than a fixed belief about which model is "best". Devin is optional. Jules and Gemini CLI are dead ends. A custom-built dispatch/sandbox layer is likely unnecessary because vendors now sell it.

### Cited Findings
- **"Astra is best for deep architecture" is not established.** It ties Fable 5.2 on vendor coding benchmarks and is one point behind on the only independent composite. Its proven edge is cost and speed (about 4x cheaper and 3.6x faster per task). — [DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra-vs-claude-fable-5-2)
- **Benchmark gaps are within noise:** the Terminal-Bench top 10 sit within about 7 points, "smaller than they look"; Astra vs Fable on TB4.1 is 1.5 points (vendor-run). — [Snorkel](https://snorkel.ai/leaderboard/terminal-bench-2-0/); [saifcodes](https://www.saifcodes.com/blog/gpt-6-3-astra-vs-claude-fable-5-2-vs-opus-5-5)
- **Harness matters as much as model:** Factory's Droid topped Terminal-Bench 2.0 using an OpenAI model. — [simonw gist](https://gist.github.com/simonw/3bff274abcbbbf8766e9437a542db248)
- **Buy, don't build, the sandbox and dispatch plumbing:**
  - Claude Managed Agents: hosted sandbox at $0.08 per session-hour.
  - Codex cloud plus `@codex` on GitHub.
  - Devin v3 sessions API.
  - Copilot "assign issue".

  All return PRs already. — [wavespeed](https://wavespeed.ai/blog/posts/claude-managed-agents-pricing-2026/); [OpenAI Codex web](https://developers.openai.com/codex/cloud); [Devin API](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions.md)
- **Vendor churn is high:** Jules shut down after its pricing changed twice in 2026, and Gemini CLI was retired within the year. — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared); [Google Developers Blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)
- **Devin overlaps heavily** with Codex cloud, Cursor Cloud Agents and Claude Managed Agents. Its historic per-fix cost ($4.50–6.75) is several times Codex's ($0.20–1). — [Techsy](https://techsy.io/en/blog/background-coding-agents-compared)

### Inferences
- Make the routing table a config file the orchestrator reads, seeded from the draft above and updated from a per-ticket outcome log. Do not hard-code vendor preferences.
- Keep each worker behind a thin adapter: (ticket, repo, branch) in; (PR URL, log, cost) out. Swapping vendors is then a config change. This matters because flagship models turn over roughly monthly.
- If budget forces a single vendor, the evidence does not pick one decisively. Anthropic wins on harness maturity and steerability; OpenAI wins on cost per task.

### Gaps
- Without the user's full layer design, pushback is limited to the worker/dispatch layer.
