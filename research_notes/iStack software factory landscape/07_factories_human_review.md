# End-to-end software factories and the human-approval layer (as of Dec 2026)

Scope: (a) prior art for systems chaining intake -> tickets -> routing -> agents -> PR -> QA -> human approval; (b) how humans stay in control and keep a working mental model of the code when agents write it; cost control; failure modes. Audience: a solo founding engineer building "iStack" who wants to stay hands-on.

Source-quality note: many 2026 numbers come from vendor blogs or the companies themselves (OpenAI, Stripe, Warp, Every, Greptile). I flag those as self-reported. Anything dated 2025 or earlier is flagged as older.

---

## 1. Prior art: who has built full factories, which layers they cover, what worked and what failed

### Takeaway
By late 2026 the pattern is well established. The tracker is the control plane, each ticket gets an isolated workspace, agents do the work, agent review plus CI gate it, and a "proof packet" goes to a human. The serious public write-ups (OpenAI harness engineering, Symphony, Stripe Minions) all keep humans in charge of intent and acceptance. The fully "lights-off" attempts that were documented in public (HumanLayer, Gas Town) degraded or collapsed within months. StrongDM is the one well-known lights-off holdout, and it replaces human review with heavy scenario validation and spends a lot on tokens.

### Cited Findings

**OpenAI: "Harness engineering" (Feb 11, 2026, Ryan Lopopolo). Internal product, about 5 months old at time of writing**
- About 1M lines of code, "0 lines of manually-written code," roughly 1,500 merged PRs, an average of 3.5 PRs per engineer per day. The team grew from 3 to 7 engineers, and the build took an estimated 1/10th of the hand-written time. — [OpenAI](https://openai.com/index/harness-engineering/)
- Humans prioritize work, turn user feedback into acceptance criteria and validate outcomes. Review has moved "almost all... agent-to-agent." Agents respond to review feedback and often squash-merge their own PRs. Merge gates are minimal, and flaky tests get rerun ("corrections are cheap, and waiting is expensive"). — [OpenAI](https://openai.com/index/harness-engineering/)
- Failure and lesson: before automation the team spent every Friday (20% of the week) cleaning up "AI slop," because Codex copies existing patterns, including bad ones. The fix was "golden principles" encoded as mechanical rules, plus recurring background agents that open small refactor PRs, most reviewable in under a minute and automerged. — [OpenAI](https://openai.com/index/harness-engineering/)
- A single big AGENTS.md failed: it crowded out context, made everything "important," and rotted. It was replaced by an AGENTS.md of about 100 lines that acts as a table of contents, with `docs/` (design-docs, exec-plans, tech-debt-tracker, QUALITY_SCORE.md, ARCHITECTURE.md) as the system of record. CI and linters check that the docs are fresh and cross-linked. — [OpenAI](https://openai.com/index/harness-engineering/)
- Legibility: each worktree boots its own app instance. The agent drives the Chrome DevTools Protocol and queries an ephemeral log and metrics stack (LogQL/PromQL). Custom linters enforce layer dependency directions, with remediation text written for the agent. "Anything Codex can't see in the repo... effectively doesn't exist." — [OpenAI](https://openai.com/index/harness-engineering/)
- Open question the team admits: they don't know how architectural coherence evolves over years. — [OpenAI](https://openai.com/index/harness-engineering/)

**OpenAI: Symphony (open-source orchestrator, Apr 27, 2026)**
- Turns Linear into the control plane: one agent workspace per open task, stalled agents restarted, dependencies respected. Agents file follow-up issues, watch CI, rebase and retry flaky checks. Humans get a "proof-of-work packet," which can include a video of the feature running. The core is a `SPEC.md` plus a repo-owned `WORKFLOW.md`, and the reference implementation is in Elixir. — [OpenAI](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Self-reported: landed PRs rose 500% in 3 weeks on some teams. Human attention was the bottleneck: engineers could manage only 3-5 sessions comfortably. — [OpenAI](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Failures: mid-flight steering was lost, and agents sometimes "completely missed the goal." Rigid state-machine nodes limited the agents, so the team moved to objectives plus tools ("let them cook"). Ambiguous or expertise-heavy work still needs interactive sessions. It is a reference implementation, not a maintained product. The example high-trust config auto-approves commands and file changes. — [OpenAI](https://openai.com/index/open-source-codex-orchestration-symphony/)

**Stripe: Minions (2025-2026)**
- More than 1,300 PRs per week, up from about 1,000 in early trials. Changes contain no human-written code but are human-reviewed. — [InfoQ, Mar 2026](https://www.infoq.com/news/2026/03/stripe-autonomous-coding-agents); [Stripe blog](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents)
- Built on a fork of Block's open-source goose agent (late 2024). "Blueprints" mix deterministic steps with agent loops. They depend on isolated, parallel, predictable cloud dev environments, and engineers trigger runs from Slack. — [Stripe Part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2); [ZenML summary](https://www.zenml.io/llmops-database/ai-powered-developer-productivity-with-minions-and-machine-to-machine-payments)
- Conflict: one secondary source says humans remain a required merge gate. Whether any merges are automated is not clear from the secondary sources. — [Towards AI](https://pub.towardsai.net/stripes-ai-software-factory-how-1-300-minion-prs-get-merged-each-week-1adf9fa17cd2)

**StrongDM: "Software Factory" (described Feb 7, 2026; team founded Jul 2025, 3 people)**
- Charter: "Code must not be written by humans" and "Code must not be reviewed by humans." Humans write specs, curate scenarios and watch scores. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/); [Stanford Law CodeX, Feb 2026](https://law.stanford.edu/2026/02/08/built-by-agents-tested-by-agents-trusted-by-whom/)
- How validation replaces review: end-to-end scenarios are kept outside the codebase like a holdout set, an LLM judges them, and the score is a probabilistic "satisfaction" fraction rather than pass/fail. A "Digital Twin Universe" of agent-built behavioral clones of Okta, Jira, Slack and Google Docs/Drive/Sheets lets thousands of scenarios run per hour without rate limits. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/)
- Cost: the CTO's benchmark is at least $1,000 of tokens per human engineer per day. Willison puts that at about $20k per month per engineer and doubts the economics outside well-funded teams. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/)
- Criticism: building security software with no human review is questioned, as is fit for regulated industries. — [Stanford Law](https://law.stanford.edu/2026/02/08/built-by-agents-tested-by-agents-trusted-by-whom/)

**HumanLayer (Dex Horthy): "Why Software Factories Fail" (essay series about Jul 2026; AI Engineer World's Fair talk about Jun 30, 2026)**
- HumanLayer went "full lights-off" in July 2025. After repeated incidents they decided around November to rewrite, and a cofounder spent 2 weeks restoring patterns by hand. Agents couldn't fix gnarly bugs in code nobody had read for months. — [Developers Digest summary (Jul 24, 2026, updated Oct 14)](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering); [Pragmatic Engineer, Dec 8, 2026](https://newsletter.pragmaticengineer.com/p/what-is-a-software-factory)
- The thesis is that the models, not the harness, are the limit. RL rewards fast pass/fail, while maintainability has no fast oracle: "If the tests pass, we win, but there is no penalty for eroding codebase maintainability." He admits there are no good benchmarks and that his firm sells human-in-loop tooling, so he may be biased. — [PostHog, Aug 11, 2026](https://posthog.com/newsletter/software-factories); [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering)
- Advice: front-load human planning ("30 minutes of planning saves hours of review"), keep humans on design and architecture, and use "dark loops" only for narrow fixes such as feeding review comments back to a builder agent. — [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering); [Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/what-is-a-software-factory)

**Steve Yegge: Gas Town (launched about Jan 2026) and Gas City**
- Architecture: the human "Overseer" talks to a "Mayor" coordinator, which dispatches "Polecat" workers, each in its own git worktree. "Beads" is a git-versioned task, handoff and message ledger stored in `.beads/`. — [dehora.net](https://dehora.net/journal/2026/2/initial-thoughts-on-welcome-to-gas-town); [Rutigliano](https://daviderutigliano.github.io/portfolio-website/posts/2026/01/gas-town-the-industrial-revolution-of-vibe-coding/) (secondary sources; Yegge's original post was not fetched)
- Cost: Yegge reportedly calls it a "Cash Guzzler," with about 20 concurrent Claude instances costing hundreds of dollars a weekend. One user reported about $800 for 50+ specs, "not sustainable." — [Rutigliano](https://daviderutigliano.github.io/portfolio-website/posts/2026/01/gas-town-the-industrial-revolution-of-vibe-coding/); [Latent Space comments](https://www.latent.space/p/ainews-reality-checks-on-ai-news/comments)
- Failure: Yegge says Gas Town "effectively burned down" after Opus 4.7. A "just two more things" tic kept agents from converging, and they fiddled with Gas Town itself. It "ended up being used only to build itself." He has said most devs should not use it. — [Simon Willison, Aug 4, 2026](https://simonwillison.net/2026/aug/4/steve-yegge); [O'Reilly](https://www.oreilly.com/radar/steve-yegge-wants-you-to-stop-looking-at-your-code/)
- Reported problems from users: agents merged broken code, duplicated fixes, and designs went missing. — [Gadget Byte Nepal](https://www.gadgetbytenepal.com/steve-yegge-gas-station) (low-quality source)
- Successor: "Gas City," an SDK for building custom factories in which Gas Town is one "pack." — [dark-factory-kb](https://dark-factory-kb.pages.dev/steve-yegge-gas-city.html) (unofficial)

**Every: Compound Engineering (plugin and guide, late 2025 onward; the guide is undated)**
- Loop: Plan -> Work -> Review -> Compound. The original split was 80% plan plus review and 20% work plus compound, later revised to "50/50": half on features, half on improving the system. — [Every guide](https://every.to/guides/compound-engineering)
- Review runs 14+ parallel specialist agents (security, performance, architecture, data integrity) and merges findings into P1/P2/P3. "Compound" writes every solved problem to `docs/solutions/` as markdown with YAML frontmatter and adds a CLAUDE.md note after each mistake. — [Every guide](https://every.to/guides/compound-engineering)
- Self-reported: five products, each mostly built by a one-person engineering team. They say first attempts have "a 95 percent garbage rate." Warnings: parallel agents on similar work collide, and `--dangerously-skip-permissions` is risky without rollback. No measured productivity data is given. — [Every guide](https://every.to/guides/compound-engineering)
- Command names changed across versions (`/workflows:*` became `ce-*`, and brainstorm/simplify steps were added). — [Mintlify mirror](https://www.mintlify.com/EveryInc/compound-engineering-plugin/plugin/workflow)

**Anthropic: internal use of Claude Code (data from Aug 2025; older, flagged)**
- Survey of 132 engineers plus 53 interviews and 200k transcripts (Feb vs Aug 2025). Claude was used for about 59-60% of work, up from 28%. Self-reported productivity was up about 50%. Merged PRs per engineer per day rose 67%. Consecutive tool calls rose from 9.8 to 21.2, and human turns fell from 6.2 to 4.1. — [Anthropic research](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)
- More than half of engineers can "fully delegate" only 0-20% of their work. 42% use Claude daily to understand code. One engineer's job shifted "70%+ to being a code reviewer/reviser." — [Anthropic research](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)
- Team-level practices (Jul 2025 case study): CLAUDE.md, custom commands, hooks, subagents. — [Anthropic](https://www.anthropic.com/news/how-anthropic-teams-use-claude-code)

**GitHub Agent HQ / Mission Control (announced Oct 28, 2025; older, flagged)**
- One dashboard to assign, steer and track Copilot coding agent tasks plus third-party agents (OpenAI, Anthropic, Google, xAI) across github.com, VS Code, CLI and mobile. It includes an admin control plane with policies and audit logs. — [GitHub blog](https://github.blog/news-insights/company-news/welcome-home-agents/); [GitHub changelog Nov 27, 2025](https://github.blog/changelog/2025-11-27-a-mission-control-to-assign-steer-and-track-copilot-coding-agent-tasks/)

**Factory.ai (Droids)**
- Assigning a Linear issue or @-mentioning Factory triggers investigation, implementation, tests and a PR. Status and PR links are posted back to the ticket. — [Linear integration page](https://linear.app/integrations/factory); [Factory AI PM page](https://factory.ai/product/ai-project-manager)
- A 2026 buyer's guide says ticket-to-merged-PR exists from Factory, Augment and GitHub, but "throughput figures are vendor claims until your pilot reproduces them." — [Unblocked buyer's guide](https://getunblocked.com/blog/what-is-an-ai-software-factory-buyers-guide/)

**Sourcegraph Amp (spun out as Amp Inc., about Dec 2025)**
- Persistent, shareable "threads." Teams can see prompts and tool activity. Pricing in 2026 is pass-through on model costs plus tiers, and a free "bring your own keys" agent mode arrived around Sep 2026. Sources conflict and are mostly aggregators. — [rywalker research](https://rywalker.com/research/amp-sourcegraph); [makerstack review](https://makerstack.co/reviews/amp-review/)

**Cognition / Devin**
- Devin Review (Jan 21, 2026): groups logically connected hunks, orders them, explains each one, flags issues by severity (red/yellow/gray) and offers codebase-aware chat. It was free in early release. — [Cognition](https://cognition.ai/blog/devin-review); [Devin docs](https://docs.devin.ai/work-with-devin/devin-review)
- Windsurf Codemaps (Nov 4, 2025): AI-annotated structural maps for "shared understanding" between humans and AI. — [Cognition](https://cognition.ai/blog/codemaps)

**Open-source factories on GitHub**
- OpenAI Symphony (above). LangChain Open SWE (triggers from GitHub issues, Slack and Linear comments). Automattic's Symphony-style repo, with an issue-clarity gate before dispatch. Vercel "Foreman" template (4 agent "stations", GitHub/Linear to draft PRs). Mastra Factory. — [Open SWE](https://github.com/langchain-ai/open-swe); [Automattic/symphony](https://github.com/Automattic/symphony); [Vercel eve guide](https://vercel.com/kb/guide/eve-software-factory); [Composio roundup](https://composio.dev/blog/best-ai-software-factories) (maturity of these is unverified)

**Landscape overviews (late 2026)**
- PostHog: agents write about 70% of its PRs, and humans still skim at least 80% of them. Ramp, Cursor and Uber run background agents near the middle of the spectrum. — [PostHog, Aug 11, 2026](https://posthog.com/newsletter/software-factories)
- Pragmatic Engineer: modern factories are mostly "improved developer tooling," not a new paradigm. The historical analogue is SDC's 1970s factory, which "broke" on an ambiguous-requirements project and reverted to a job shop. Hitachi succeeded through standardization and training. There is "renewed appetite for formal verification." — [Pragmatic Engineer, Dec 8, 2026](https://newsletter.pragmaticengineer.com/p/what-is-a-software-factory) (partly paywalled)
- Addy Osmani: a "light factory" has a human read output before it ships, and a "dark factory" does not. Agents hold up for about 3-10 steps and lose the thread past about 20. Review plans (about 200 lines) rather than about 2,000 lines of diff. — [Addy Osmani, Jul 20, 2026](https://addyosmani.com/blog/software-factories/)

### Inferences
- Every factory that lasted kept a human owning intent (tickets, acceptance criteria, plan approval) and moved per-line code review to agents. What separates success from collapse is investment in mechanical guardrails (linters with agent-readable errors, golden principles, docs-freshness CI, background cleanup agents), not more agents.
- The ticket as the unit of work (Symphony, Factory, Foreman, Stripe's Slack triggers) is now the consensus over sessions or PRs.
- Lights-off results are bimodal. StrongDM works with an expensive validation layer, a narrow domain and a lot of token spend. HumanLayer and Gas Town decayed within about 4-6 months. Willingness to build validation infrastructure, not model quality alone, looks like the deciding variable.
- Model-specific behavior is a real dependency risk (Gas Town died on a model upgrade). A factory needs a model-eval harness so upgrades can be rolled back.

### Gaps
- Factory.ai, Devin enterprise and Amp: no primary, dated case studies with failure data were found, only vendor and aggregator material.
- Anthropic's 2026 internal practices: only a 2026 conference session page was found. The quantitative data is from Aug 2025.
- Yegge's primary "Welcome to Gas Town" post was not fetched, so architecture details are second-hand.
- Ramp "Inspect," Uber and Monzo factories are mentioned in overviews, but their primary write-ups were not read.

---

## 2. Human review of agent output: proof not code, walkthroughs, explainers, and the evidence on comprehension debt and skill atrophy

### Takeaway
Industry practice has converged on reviewing a proof packet (video, test and scenario results, agent-review summary) and the plan, rather than every diff line. Tools now exist to restructure diffs into a narrative with diagrams (CodeRabbit, Devin Review) and to map codebases (Codemaps, DeepWiki/Greptile). The 2026 research is consistent: delegating without comprehension measurably hurts understanding, especially debugging skill. How you use the AI matters more than whether you use it.

### Cited Findings

**Proof-not-code in practice**
- Symphony gives humans a "proof-of-work packet," optionally with a video of the feature working. — [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)
- OpenAI harness: agents produce "video evidence," reproduce bugs via CDP, and validate before PR. Human review is optional. — [OpenAI](https://openai.com/index/harness-engineering/)
- StrongDM: scenario "satisfaction" scores against digital twins replace review entirely. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/)
- Osmani: review the about-200-line plan, not the about-2,000-line diff. Keep humans where a wrong call is expensive (auth, billing, public API contracts, decisions that shape a year of work). Automate only checks that are "cheap, high-frequency, and hard to fake" (types, property tests, rubric review agents). — [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- Warp (vendor): "verification, not code generation, is the bottleneck." — [Warp, Dec 5, 2026](https://www.warp.dev/articles/why-internal-software-factories-fail)
- Survey of 239 respondents: perceived AI authorship changes the basis on which reviewers decide a PR is safe to approve. — [arXiv 2610.21144, "Plausible Is Not Enough"](https://arxiv.org/pdf/2610.21144)

**PR walkthroughs and explainers**
- CodeRabbit posts a walkthrough comment on each PR, with Mermaid sequence diagrams for PRs that change component interactions (`sequence_diagrams`, default true). The newer "CodeRabbit Review" UI regroups files into logical layers and adds diagrams only where warranted: sequence diagrams for new call flows, state machines for lifecycle changes, ERDs for data-model changes. — [CodeRabbit docs](https://docs.coderabbit.ai/pr-reviews/walkthroughs); [CodeRabbit blog](https://coderabbit.ai/blog/coderabbit-review-reads-a-pr-how-author-would-explain-it)
- Devin Review groups and orders hunks into a top-to-bottom narrative with severity-tagged findings. — [Cognition](https://cognition.ai/blog/devin-review)
- Bug-finding benchmarks conflict and are vendor-run. Greptile claims 82% vs CodeRabbit's 44% recall on 50 PRs. A third party found F1 of 51.5% (CodeRabbit) vs 50.2% (Greptile). CodeRabbit is described as lower-noise, Greptile as catching more cross-file bugs with more false positives. — [Greptile](https://greptile.com/greptile-vs-coderabbit); [Morph comparison](https://www.morphllm.com/comparisons/coderabbit-vs-greptile); [dynalord](https://dynalord.com/blog/coderabbit-vs-greptile)
- Windsurf Codemaps: annotated structural maps for human/AI shared understanding. — [Cognition](https://cognition.ai/blog/codemaps)
- OpenAI keeps the architecture map in-repo (ARCHITECTURE.md, design-docs, QUALITY_SCORE.md graded per domain and layer), with background agents updating the grades and CI checking freshness. This is effectively "an architecture map that updates with each PR," built in-house. — [OpenAI](https://openai.com/index/harness-engineering/)
- Nx argues design docs alone fail, so the factory should record what was actually built after implementation. — [Nx, Aug 6, 2026](https://nx.dev/blog/software-factory-workflow-not-product) (vendor)

**Comprehension, cognitive debt and skill atrophy research**
- Anthropic RCT (Shen & Tamkin, Jan 29, 2026, arXiv 2601.20245; preprint, about 52 mostly junior devs learning the Trio library). The AI group scored 50% on the quiz vs 67% for the hand-coding group, with the biggest gap on debugging. The speed gain was not significant. Usage pattern mattered: "generation-then-comprehension" scored 86%, conceptual inquiry 65%, full delegation 39%, iterative AI debugging 24%. Limits: comprehension was measured immediately afterwards, on a new library only. — [Anthropic](https://www.anthropic.com/research/AI-assistance-coding-skills); [InfoQ](https://www.infoq.com/news/2026/02/ai-coding-skill-formation)
- METR original RCT (Jul 2025, older): experienced OSS devs were 19% slower with AI (CI +2% to +39%) while believing they were faster. — [METR uplift update](https://metr.org/blog/2026-02-24-uplift-update/)
- METR follow-up (Feb 24, 2026; 57 devs, 143 repos, 800+ tasks). Point estimates: -18% (CI -38% to +9%) for 10 returning devs and -4% (CI -15% to +9%) for new devs, which METR reads as likely speedup. METR calls this "very weak evidence." Selection bias: many devs refused to participate without AI, 30-50% withheld tasks, and time tracking is unreliable when running multiple agents. A redesign is underway. — [METR](https://metr.org/blog/2026-02-24-uplift-update/)
- Anthropic internal: the "paradox of supervision." Overseeing Claude needs the skills that heavy use erodes. Some engineers deliberately code without AI sometimes to stay sharp, and some report time sinks debugging and understanding AI-written code. — [Anthropic research (Aug 2025 data)](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)
- Comprehension debt study: 621 reflective diaries from 207 students over 8 weeks. — [arXiv 2604.13277](https://arxiv.org/html/2604.13277)
- Epistemic debt: unrestricted AI lets novices outsource the cognitive load needed for schema formation. The paper proposes metacognitive scripts. — [arXiv 2602.20206](https://arxiv.org/abs/2602.20206)
- Practitioner review of 76 sources: AI both causes cognitive debt and can help address it. There is no longitudinal measurement yet. — [arXiv 2610.37888](https://arxiv.org/pdf/2610.37888) (ID not independently verified)
- Osmani defines "comprehension debt" as the gap between code that exists and code humans understand. Dark factories accrue it "as fast as [they] can," with tests green throughout. — [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- HumanLayer's concrete version: agents couldn't fix bugs in code no human had read for months, which forced a rewrite. — [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering)

### Inferences
- For a solo engineer who insists on understanding the code, the Anthropic RCT points to a concrete design rule: make the review step "generation-then-comprehension." The agent explains and the human asks and answers questions. Rubber-stamping or re-prompting to fix ("iterative AI debugging") is the worst pattern for retention.
- The best walkthrough format seen is diff regrouped into logical layers, a diagram only where the structure changed, and severity-ranked findings. This can be generated in-house by a review agent, or bought (CodeRabbit, Devin Review).
- An in-repo, CI-checked architecture doc that a background agent updates per PR (OpenAI's pattern) is cheaper and more controllable than an external wiki for a single repo.

### Gaps
- DeepWiki, Devin Wiki, Swimm and Greptile's codebase-wiki features: no 2026 primary material was retrieved, so they couldn't be compared.
- Video-demo-as-proof: Symphony and OpenAI mention it, but no data on reviewer accuracy with video vs diff was found.
- No study measures whether walkthroughs or diagrams improve defect catch rate or retention.
- No longitudinal (6+ month) skill-atrophy study for professional developers using agents exists yet.

---

## 3. Techniques to keep the human engaged and learning: quizzes, risk tiers, risk scoring, stacked PRs

### Takeaway
Risk-tiered review is the most proven lever. Low-risk PRs auto-merge after agent review, and humans deep-review high-risk areas. Vercel reports 58% of PRs in its biggest monorepo merging without human review and zero reverts across 671 low-risk PRs. Several vendors offer risk-scored auto-approve. Quiz-before-merge tools exist, but there is no evidence they work. Graphite's "Diamond" name is retired.

### Cited Findings
- Vercel: "58% of PRs in our largest monorepo merge without human review." 671 low-risk PRs skipped review with zero reverts (self-reported, one company). — [Vercel blog](https://vercel.com/blog/58-percent-of-prs-in-our-largest-monorepo-merge-without-human-review) (page returned 404 on fetch; figures from search snippet)
- Risk-tiered auto-merge products: Gitar auto-approves low and medium risk and auto-merges low only. CodeRabbit can merge PRs whose "Merge risk" is Minimal/Low and "Review depth" is Light. Greptile has a configurable maximum risk level it may auto-approve (beta). Cursor has a workflow to assess PR risk and assign reviewers. — [Gitar/Sonar](https://www.sonarsource.com/products/gitar/features/risk-triage/); [CodeRabbit docs](https://docs.coderabbit.ai/triage/guides/merge-low-risk-pull-requests); [Greptile docs](https://www.greptile.com/docs/code-review/auto-approve-prs); [Cursor](https://cursor.com/workflows/autonomous-agents/assign-pr-reviewers)
- OpenAI auto-merges small, background "golden-principle" refactor PRs that take under a minute to review. — [OpenAI](https://openai.com/index/harness-engineering/)
- Osmani: "uniform switches," meaning every loop all-dark or all-lit, fail in opposite ways. Tier by blast radius. — [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- Graphite: the "Diamond" name was deprecated on Oct 8, 2025, and AI review is now "Graphite Agent." Graphite's platform is stacked PRs, a merge queue and a unified inbox. No risk-based auto-merge was documented. — [Graphite docs](https://www.graphite.dev/docs/diamond); [Graphite blog](https://graphite.dev/blog/making-ai-code-review-accessible)
- Quiz-before-merge tools: PR Quiz (a GitHub Action that blocks merge until passed; the author found reasoning models wrote better questions), Commit Comprehension Gate, sphinx-ci. Critiques: the approach "assumes LLMs know what they're coding," devs can paste agent answers, and there is "no evidence yet" that quizzes reduce escaped defects. — [dkamm/pr-quiz](https://github.com/dkamm/pr-quiz); [Show HN](https://hn.svelte.dev/item/44726672); [DEV (vikassri)](https://dev.to/vikassri/quizzing-developers-on-ai-generated-code-30o7)
- The Anthropic RCT's high scorers asked conceptual questions and requested explanations after generation. That is the behavior a quiz or "explain-back" step tries to force. — [Anthropic](https://www.anthropic.com/research/AI-assistance-coding-skills)
- Anthropic engineers keep skills by periodically doing tasks without AI on purpose. — [Anthropic research](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)

### Inferences
- A defensible iStack design: (1) deterministic risk score (paths touched such as auth/billing/migrations/public API, diff size, new dependencies, test coverage delta) plus an LLM risk label. (2) Low risk auto-merges after agent review and CI. (3) Medium risk gets a proof packet and walkthrough, with a human skim. (4) High risk gets plan approval before code, a deep walkthrough, and an "explain-back" or quiz. Keep the quiz light, at about 3 questions on the riskiest change, and treat it as a learning aid, not a gate. Its effect is unproven.
- Stacked PRs suit agents producing many small dependent changes, but for a solo dev, small single-purpose PRs plus a merge queue may be enough. Graphite is optional.

### Gaps
- No controlled study of risk-tiered auto-merge across multiple companies. Vercel's figure is a single self-report, and the primary page couldn't be fetched.
- No evidence on whether quizzes improve retention in professional settings.
- No public validated change-risk scoring model for agent PRs was found.

---

## 4. Cost control for the whole pipeline

### Takeaway
Spend scales roughly linearly with concurrent agents and model tier. Solo and small-team reports range from a flat $100-$200/month subscription, which often covers thousands of dollars of API-equivalent work, to $800 per weekend for Gas Town-style swarms. StrongDM's "$1k per engineer per day" sits at the extreme. The useful KPI is cost per merged PR, not total tokens. Warp reports tuning that took this from about $80 to about $15.

### Cited Findings
- Claude plans: Pro $20, Max 5x $100, Max 20x $200 per month. Max 20x suits parallel sessions and subagents. — [gauravtiwari.org](https://gauravtiwari.org/claude-code-pricing/)
- A $200 Max plan ran about $8,400 of API-priced work in 23 days. This is API-equivalent value, not out-of-pocket. — [Level Up / gitconnected](https://levelup.gitconnected.com/my-200-claude-max-plan-ran-8-400-of-api-priced-work-in-23-days-76d9cd88697e)
- A 7-week log showed $147-$1,065 per week API-equivalent ($3,412 total). The peak came from parallel agents plus heavy Opus use. — [dev.to receipts](https://dev.to/dibi8/ai-coding-agent-monthly-bill-2026-real-30-day-receipts-from-claude-max-chatgpt-plus-cursor-pro-3c2d)
- Anthropic's reported enterprise average is about $13 per developer per active day. CloudZero estimates 5 concurrent agents at $50-65 per day. — [CloudZero](https://cloudzero.com/blog/claude-code-agents/)
- Gas Town: about 20 concurrent Claude instances cost hundreds of dollars per weekend. 50+ specs cost about $800. — [Rutigliano](https://daviderutigliano.github.io/portfolio-website/posts/2026/01/gas-town-the-industrial-revolution-of-vibe-coding/); [Latent Space comments](https://www.latent.space/p/ainews-reality-checks-on-ai-news/comments)
- StrongDM: at least $1,000 per engineer per day, or about $20k per month. Willison uses a $200 per month plan for experiments. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/)
- Warp (vendor, self-reported): cost per merged PR fell from about $80 to about $15 through per-stage model choice and sandbox sizing. Engineers default to frontier models for routine stages, and overspend is found after the fact. Track cost per merged PR, cost per resolved issue, and the share of runs finished without human takeover. — [Warp](https://www.warp.dev/articles/why-internal-software-factories-fail)
- A cheaper model (GLM-5) was reported to score comparably at about 1/6 of Opus's price for factory work (anecdotal). — [Latent Space comments](https://www.latent.space/p/ainews-reality-checks-on-ai-news/comments)
- "Everyone benchmarks cost-per-task but ignores that you burn way more tokens overall" (commenter). — [Latent Space comments](https://www.latent.space/p/ainews-reality-checks-on-ai-news/comments)
- Every reports a 95% "garbage rate" on first attempts, so retries are a major hidden cost. — [Every guide](https://every.to/guides/compound-engineering)
- StrongDM's digital twins remove third-party API costs and rate limits from validation runs. — [Simon Willison](https://simonwillison.net/2026/Feb/7/software-factory/)

### Inferences
- Where spend goes, from these sources: parallel frontier-model workers, then retries and failed attempts, then multi-agent review (14+ reviewers per PR at Every adds up), then long-context research and planning fan-out. The levers are per-stage model routing (cheap models for triage, lint fixes and summaries), capping concurrency at what the human can review (Symphony: 3-5), killing non-converging runs, and caching context.
- For a solo founder, a realistic budget is $200-$600 per month: one or two flat-rate subscriptions plus a capped API budget for CI-triggered agents and a review-bot seat. That covers a disciplined 3-5 agent setup. Swarm-style designs push into the thousands per month.

### Gaps
- No rigorous, multi-respondent survey of solo or small-team factory spend was found. All figures are anecdotes or vendor numbers.
- No breakdown of spend by pipeline stage (intake/plan/code/review/QA) from any real factory.
- Subscription terms around automated or headless use of flat-rate plans were not checked. This matters if iStack runs agents from CI on a consumer subscription.

---

## 5. Biggest reported failure modes

### Takeaway
The recurring failures are slow architectural decay that green tests don't catch, humans losing the mental model and therefore losing the ability to debug, the human review bottleneck, agents missing the goal once mid-flight steering is gone, swarms that don't converge or that build themselves, dependence on one model's behavior, and unmeasured cost.

### Cited Findings
- Architectural decay and pattern-copying drift: OpenAI's 20% Friday cleanup. HumanLayer's rewrite after about 4 months lights-off. "No fast oracle" for maintainability. — [OpenAI](https://openai.com/index/harness-engineering/); [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering)
- Unfixable bugs in unread code and comprehension debt. — [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering); [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- Human attention as the bottleneck (3-5 sessions), plus a "surplus of bad PRs." — [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/); [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- Agents missing the goal entirely with no mid-flight steering. Rigid state machines limit agents. — [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Non-convergence ("just two more things"), the orchestrator becoming its own main product, and collapse after a model upgrade. — [Simon Willison on Yegge](https://simonwillison.net/2026/aug/4/steve-yegge)
- Context degradation past about 20 steps. — [Addy Osmani](https://addyosmani.com/blog/software-factories/)
- Planning separated from building: humans plan and hand agents context-poor tickets. Agents lack product, usage and production signals. — [PostHog](https://posthog.com/newsletter/software-factories)
- Internal-build failures: teams stop after codegen and PR creation and never build evals, baselines or cost governance. Key-person risk. Low trust because the system is not inspectable. Not enough well-specified backlog. — [Warp](https://www.warp.dev/articles/why-internal-software-factories-fail) (vendor)
- Parallel agents on overlapping work collide and conflict. — [Every guide](https://every.to/guides/compound-engineering)
- Historical precedent: SDC's factory "broke" on ambiguous requirements and reverted to a job shop. — [Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/what-is-a-software-factory)
- Flaky-test reruns as policy (OpenAI) are a deliberate trade-off that hides real failures. — [OpenAI](https://openai.com/index/harness-engineering/)

### Inferences
- Most failures happen at the edges: intake quality (ambiguous tickets) and long-horizon quality (decay). The middle (agent writes code, opens PR) is now largely solved. iStack should spend its effort on a ticket-clarity gate and a continuous "entropy" loop, not on the coding agent.

### Gaps
- No quantitative incident or revert data from the public factories except Vercel's zero-revert claim.

---

## 6. Synthesis: lessons to copy, mistakes to avoid, buy vs build

### Takeaway
Copy the OpenAI/Symphony shape (tracker as control plane, isolated workspace per ticket, plan approval, proof packet, agent review, risk-tiered merge, background entropy cleanup, in-repo docs as the map), plus Every's "compound" step. Avoid lights-off and swarm designs. Buy commodity layers and build only the thin glue and the parts that encode your taste and your review experience.

### Cited Findings
- Nx's three layers: (1) systems of record (VCS, CI, tracker), bought. (2) Agent capabilities (orchestration, memory, workspaces, adversarial review), bought or adopted. (3) Workflow glue, about 400 lines of script, built. — [Nx](https://nx.dev/blog/software-factory-workflow-not-product) (vendor)
- Warp: a prototype takes days. A production system with audit, evals and integrations takes much longer. Build vs buy matters less than verification, backlog quality, spec quality and having a baseline. Start with one workflow and record a baseline. — [Warp](https://www.warp.dev/articles/why-internal-software-factories-fail) (vendor)
- Symphony is open source and spec-first (`SPEC.md` plus `WORKFLOW.md`), offered as a reference to re-implement rather than a product. — [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)
- Buyer's guide: vendor throughput claims need your own pilot to confirm. — [Unblocked](https://getunblocked.com/blog/what-is-an-ai-software-factory-buyers-guide/)
- Every: an hour spent building a review agent saves 10 hours of review per year (claim). Every solved problem goes into `docs/solutions/`. — [Every guide](https://every.to/guides/compound-engineering)

### Inferences

Lessons to copy
1. The ticket is the unit of work, and an issue-clarity gate runs before dispatch (Automattic Symphony, PostHog critique).
2. Approve the plan, not the diff, on medium and high-risk work (Osmani, Dex, Symphony).
3. Proof packet per PR: what changed and why, a layered walkthrough with diagrams only where structure changed, test and scenario results, and a screenshot or video of the running feature (Symphony, OpenAI, CodeRabbit Review).
4. Risk-tiered merge: auto-merge low risk after agent review, with deep human review for auth, billing, data migrations and public contracts (Vercel, Gitar, CodeRabbit, Osmani).
5. Mechanical guardrails with agent-readable error messages, plus a weekly or nightly "golden principles" cleanup agent (OpenAI).
6. A short AGENTS.md or CLAUDE.md as a map, with `docs/` as the system of record and CI checking freshness, and an ARCHITECTURE.md updated per PR (OpenAI).
7. A compound step: write a lesson or doc after each fix (Every).
8. Comprehension by design: the agent explains, the human answers 2-3 explain-back questions on high-risk PRs, and some tasks are done by hand periodically (Anthropic RCT, Anthropic internal).
9. Measure cost per merged PR, takeover rate and revert rate from day one (Warp).
10. Cap concurrency at 3-5 agents per human (Symphony).

Mistakes to avoid
1. Lights-off or no human reading anything (HumanLayer rewrite, Gas Town collapse). StrongDM's version needs heavy validation investment and roughly $20k per month per engineer.
2. Building the orchestrator into the product (Gas Town "used only to build itself").
3. Rigid state-machine pipelines for agent steps (Symphony lesson). Use deterministic steps only where they are truly deterministic (Stripe blueprints).
4. One giant instruction file (OpenAI).
5. Frontier model on every stage, with unmeasured spend (Warp).
6. Many parallel agents on overlapping files (Every).
7. Relying on a single model's quirks, with no eval to gate model upgrades (Gas Town and Opus 4.7).
8. Quiz gates as a hard blocker. Unproven, and easy to game.

Buy vs build (for a solo founder)
- Buy or use: GitHub (repo, CI, Actions, possibly Agent HQ), Linear (tracker with agent integrations), coding-agent runtimes (Claude Code, Codex; cloud agents if you want hosted sandboxes), and an AI review or walkthrough bot (CodeRabbit, Greptile or Devin Review) unless your own review agent proves good enough.
- Adopt open source as a reference: Symphony's SPEC/WORKFLOW pattern, Every's compound-engineering plugin, Beads if you want an in-repo task ledger.
- Build (the thin, opinionated part): intake and clarity gate, risk scorer and merge policy, proof-packet and walkthrough format tuned to how you learn, the docs/architecture-freshness loop, cost and metrics dashboard, and the explain-back step. This is the part that encodes "stay hands-on and understand the code," and no vendor optimizes for it.
- Buying a full end-to-end platform (Factory, Devin, Warp) is reasonable if the goal is throughput. It works against the goal of understanding, because their UIs are built for delegation rather than comprehension. Re-check after a pilot.

### Gaps
- No head-to-head study of build vs buy for solo teams.
- Current pricing for Factory, Devin and CodeRabbit for a one-person team was not retrieved.

---

## Pushback (on the user's layer design: intake -> tickets -> routing -> agents -> PR -> QA -> human approval)

- **"Routing" probably shouldn't be its own layer for a solo dev.** Symphony found rigid state-machine dispatch limited agents ("give them tools and context and let them cook"), and its routing is just "one workspace per ticket, respect dependencies." For one human with 3-5 concurrent agents, routing reduces to a label-to-agent and model rule inside the orchestrator. Building a separate router adds a place to break with little gain. — [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/)
- **Merge "intake" and "tickets," and add a clarity gate.** The evidence says ambiguous tickets are where factories break (SDC history, PostHog's critique, Automattic's issue-clarity score). Intake should produce a ticket plus acceptance criteria plus a go/no-go clarity score, in one step. — [Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/what-is-a-software-factory); [PostHog](https://posthog.com/newsletter/software-factories); [Automattic/symphony](https://github.com/Automattic/symphony)
- **Human approval belongs in two places, not just at the end.** Every serious source puts the highest-leverage human checkpoint at plan approval, before code: Osmani's 200-line plan vs 2,000-line diff, Dex's "30 minutes of planning," Symphony's plan approval to task tree, and Every's 80% on plan plus review. An end-only approval layer means reviewing diffs, which is the expensive, non-scaling step. — [Addy Osmani](https://addyosmani.com/blog/software-factories/); [Developers Digest](https://www.developersdigest.tech/blog/software-factories-fail-harness-engineering)
- **"QA" and "human approval" should be one proof-packet step, risk-tiered.** Low-risk PRs shouldn't reach the human at all (Vercel 58%, OpenAI automerge of cleanup PRs). The approval layer should be designed around the packet, not the diff. — [Vercel](https://vercel.com/blog/58-percent-of-prs-in-our-largest-monorepo-merge-without-human-review); [OpenAI](https://openai.com/index/harness-engineering/)
- **The design is missing a layer: continuous entropy and garbage collection, plus docs/architecture freshness.** OpenAI found that without it the team lost 20% of its time to cleanup, and HumanLayer and Gas Town decayed. This loop matters more for long-term health than any linear-pipeline stage. — [OpenAI](https://openai.com/index/harness-engineering/)
- **The design is also missing measurement and evals as a layer.** Warp's main internal-build failure is stopping before evals, baselines and cost governance. Gas Town died on a model upgrade that no eval caught. — [Warp](https://www.warp.dev/articles/why-internal-software-factories-fail); [Simon Willison](https://simonwillison.net/2026/aug/4/steve-yegge)
- **Don't build the agent runtime or the review bot first.** These are commodities (Claude Code, Codex, CodeRabbit, Greptile, Devin Review). Build the parts that encode comprehension: the walkthrough format, explain-back, risk policy and docs loop. — [Nx](https://nx.dev/blog/software-factory-workflow-not-product)
- **"Stay hands-on" and "factory" are in tension, and the evidence says to resolve it on purpose.** The Anthropic RCT shows delegation without comprehension cuts understanding (39% vs 86% quiz score depending on pattern), and Anthropic engineers describe the "paradox of supervision." Plan for some tickets to be marked "human-driven, agent-assisted" on purpose, not everything going through the factory. — [Anthropic RCT](https://www.anthropic.com/research/AI-assistance-coding-skills); [Anthropic research](https://www.anthropic.com/research/how-ai-is-transforming-work-at-anthropic)

Open questions for the user (ambiguities, not asked)
- Is iStack a personal factory for one repo and product, or a product meant for others? That changes build vs buy a lot.
- Is the target throughput or understanding when they conflict? It decides the default risk tier and how much reaches the human.
- What is the monthly budget ceiling? $200-600 implies subscriptions plus 3-5 agents, while thousands enables swarms (not recommended).
- Is running agents headless from CI under flat-rate subscriptions acceptable under the provider's terms, or should CI agents use metered API keys?
- Which areas of their product count as "high risk" (auth, billing, data, customer-facing API)? This seeds the risk scorer.
