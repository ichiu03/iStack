# Intake and Alignment Layer ("Alfred"): turning a brain dump into an aligned spec

Research date: 2026-12-16. About 17 search/fetch calls. Most product claims come from third-party write-ups, because vendor docs were thin or wouldn't fetch; each one is labeled. Anything dated before mid-2025 is marked **[possibly stale]**.

## 1. Spec-driven development (SDD) tools: how they structure requirements and stay in sync with a vision/steering doc

### Takeaway
SDD is now a crowded, commoditized category. Spec Kit (open source, agent-neutral, ~156k stars), Kiro (an AWS IDE with paid credits), BMAD (multi-agent agile roles), OpenSpec (lightweight, for changes to existing code) and the plan modes built into Claude Code, Cursor, Devin and Factory all follow the same shape: a persistent project-principles file (constitution or steering), then per-feature files (requirements, design, tasks), then implement. The only independent-ish benchmark found shows a modest merge-rate gain over no spec (80-84% vs 72%), mostly within its own noise band. In that benchmark, how good the spec was mattered more than which framework produced it.

### Cited Findings
**GitHub Spec Kit**
- Workflow: Constitution, then Specify, Plan, Tasks, Implement, with optional clarify and analyze steps. Each feature gets a folder under `specs/` holding spec.md, plan.md and tasks.md. The constitution lives at `.specify/memory/constitution.md` and holds non-negotiable project principles that constrain the plan. Official docs last updated May 27, 2026 — [Spec Kit docs](https://github.github.com/spec-kit/); [Augment guide](https://www.augmentcode.com/guides/github-spec-kit-practical-guide-sdd-workflow); [DEV deep dive](https://dev.to/x4nent/github-spec-kit-deep-dive-spec-driven-development-the-constitution-speckit-slash-commands-1m71)
- The current README (fetched Dec 2026) uses hyphenated commands: `/speckit-constitution`, `-specify` ("what to build and why"), `-plan`, `-tasks`, `-implement`, and a newer `/speckit-converge` that you repeat with implement until it reports `Converged`. Extensions add a bug workflow and an **idea-assessment** workflow (`/speckit-assess-intake`, `-research`, `-define`, `-shape`, `-decide`) that ends in a decision of `go`, `needs-clarification` or `kill`. About 155.9k stars — [github/spec-kit README](https://github.com/github/spec-kit)
- Command naming has drifted: early `/specify`, then `/speckit.specify`, now `/speckit-specify`. One guide says v1.0.6 was tagged Sept 10, 2026 (not verified against Releases) — [Spec Kit docs search summary](https://github.github.com/spec-kit/); [DEV 2026](https://dev.to/rams901/github-spec-kit-how-104k-developers-are-making-ai-plan-before-it-codes-in-2026-5p2)
- Reported to hit 1.0 in August 2026 and to integrate with 40+ agents, Claude Code included — [CodeMySpec roundup](https://codemyspec.com/blog/best-spec-driven-development-tools); [SecurityBoulevard, June 2026](https://securityboulevard.com/2026/06/7-spec-driven-development-tools-spec-kit-kiro-openspec-tessl-more/)
- Original launch, Sept 2025 **[possibly stale]** — [Microsoft dev blog](https://developer.microsoft.com/blog/spec-driven-development-spec-kit/); [Visual Studio Magazine](https://visualstudiomagazine.com/Articles/2025/09/03/GitHub-Open-Sources-Kit-for-Spec-Driven-AI-Development.aspx)
- Price: free, open source.

**AWS Kiro**
- Three files per spec under `.kiro/specs/`: requirements.md, design.md and tasks.md. Requirements are written in **EARS** syntax ("WHEN ... THE SYSTEM SHALL ...") — [Kiro docs: spec concepts](https://kiro.dev/docs/specs/concepts); [Kiro feature specs](https://kiro.dev/docs/specs/feature-specs/)
- **Steering** is standing project context in `.kiro/steering/` as markdown (product.md, tech.md, structure.md). Each file can be included always, only when matching files are touched, or manually. Steering rules can also shape specs, for example by capping how many acceptance criteria a spec has — [CodeMySpec: Kiro specs explained](https://codemyspec.com/blog/kiro-specs-explained); [DEV Kiro review 2026](https://dev.to/pickuma/amazon-kiro-review-awss-spec-driven-agentic-ide-in-2026-4f48)
- Critique: EARS standardizes the wording but does not make acceptance criteria executable — [CodeMySpec](https://codemyspec.com/blog/kiro-specs-explained)
- Pricing (fetched Dec 2026): Free $0 (50 credits/mo); Pro $20 (1,000); Pro+ $40 (2,000); Pro Max $100 (5,000); Power $200 (10,000); Teams $20/seat (500 pooled); overage $0.04/credit. Work in spec mode uses credits. The page doesn't say whether specs are on the free tier — [kiro.dev/pricing](https://kiro.dev/pricing/)

**BMAD Method**
- A role-based agile method. The Analyst agent ("Mary" in v4) handles brainstorming, elicitation and the project brief; the PM agent ("John") writes the PRD; and so on. v4's brainstorming target was "100 ideas in 60 minutes". **Advanced elicitation** offers a numbered menu of critique methods after each drafted section — [BMAD v4 analyst.md via unpkg](https://app.unpkg.com/bmad-method@4.35.0/files/bmad-core/agents/analyst.md)
- Newer docs repackage these as skills. `bmad-brainstorming` produces an HTML record plus a `brainstorm-intent.md` that feeds the brief, PRD or spec skills. `bmad-advanced-elicitation` offers pre-mortem, first-principles and red-team critiques at pause points. The docs recommend a product brief when you already believe in the idea and a **PRFAQ** when you want it tested customer-first — [docs.bmad-method.org: explore and validate an idea](https://docs.bmad-method.org/plan/explore-and-validate-an-idea/)
- V7 still in preview alpha as of Nov 2026 — [SDD comparison roundup](https://agentscamp.com/guides/comparisons/best-spec-driven-development-tools-2026)
- Price: free, open source.

**Tessl**
- Launched the Spec Registry (10,000+ library-usage specs) in open beta on Sept 16, 2025, with its Framework in closed beta **[possibly stale]** — [Tessl blog](https://tessl.io/blog/tessl-launches-spec-driven-framework-and-registry/)
- Repositioned around Jan 29, 2026 as a **skills registry** / "agent enablement platform". Several reviewers say it has "walked away from spec-as-source". The skills registry listed 3,000+ skills as of June 2026. No official Tessl post announcing a pivot was found — [CodeMySpec Tessl review](https://codemyspec.com/blog/tessl-review); [Ry Walker research](https://rywalker.com/research/tessl); [Tessl skills blog](https://tessl.io/blog/my-coding-agent-needed-a-package-manager-for-its-own-brain-and-i-gave-it-one-using-a-skills-registry)

**OpenSpec**
- MIT licensed and aimed at changes to existing codebases. Each change gets proposal.md, specs, design.md and tasks.md — [agentscamp comparison](https://agentscamp.com/guides/comparisons/best-spec-driven-development-tools-2026)

**Plan modes built into agents**
- **Claude Code**: plan mode uses the `AskUserQuestion` tool (multiple-choice questions to the user) to clarify requirements, then `ExitPlanMode` for approval. AskUserQuestion also works outside plan mode. A bug report says it sometimes didn't fire unless plan mode was toggled — [Cyrus guide](https://www.atcyrus.com/stories/claude-code-ask-user-question-tool-guide); [community source dump of tool prompt](https://tangled.org/oppi.li/claude-code/blob/main/tools/AskUserQuestionTool/prompt.ts); [GH issue](https://github.com/anthropics/claude-code/issues/15865)
- **Cursor**: plan mode (Shift+Tab) researches the codebase, reads docs and **asks clarifying questions**, then writes an editable plan. Cursor suggests plan mode on its own for complex tasks. Clarifying questions reportedly arrived in v2.1 (2025-11-21; secondary source) — [Cursor blog: Plan Mode](https://cursor.com/blog/plan-mode); [Cursor agent best practices](https://cursor.com/blog/agent-best-practices)
- **Devin**: Devin 2.0 added "interactive planning" (review and edit the approach before spending ACUs). **Ask Devin** queries the codebase, plans tasks and creates "high-context sessions". Since Apr 14, 2026 parts of Ask Devin are usage-billed; sources disagree on whether that covers all of it or only Deep Mode. Pro reported at $20/mo — [Cognition: new self-serve plans, Apr 2026](https://www.cognition.ai/blog/new-self-serve-plans-for-devin); [Devin docs](https://docs.devin.ai/_llms/en/cloud.txt); [VentureBeat](https://venturebeat.com/business/devin-2-0-is-here-cognition-slashes-price-of-ai-software-engineer-to-20-per-month-from-500)
- **Factory**: "Spec Mode" investigates a task and drafts an implementation plan before editing. Pricing is reported inconsistently (GA-era $40/team + $10/user; an Aug 2026 comparison says Pro $20, Max $200, Teams $80 base + $40/seat) — [Factory GA](https://www.factory.ai/news/ga); [alphasignal](https://alphasignal.ai/news/factory-launches-droids-teams-plan-for-small-developer-groups-at-46-per-seat); [andrew.ooo comparison, Aug 2026](https://andrew.ooo/answers/warp-factories-vs-factory-ai-vs-devin-august-2026)

**Evidence that SDD works**
- Uvik benchmark (Q4 2026, published Oct 15, updated Dec 13): 50 brownfield Python tickets, claude-sonnet-5 in every arm, five engineers, blind senior reviewer.

  | Arm | Merge rate | Cost per merged ticket | Median time to merge | Review defects per merged ticket |
  |---|---|---|---|---|
  | OpenSpec | 84% | $2.71 | 36 min | 0.40 |
  | Kiro | 82% | $2.35 | 41 min | 0.39 |
  | BMAD | 82% | $4.23 | 55 min | 0.49 |
  | Spec Kit | 80% | $3.33 | 44 min | 0.57 |
  | No-spec control (Claude Code) | 72% | $2.43 | 29 min | 0.86 |

  Noise band is about ±10 points. **Specs covering 6 or more of 8 checklist items merged 89.3% of the time vs 60.0% for weaker specs.** Gains were concentrated in feature and data-pipeline tickets and tickets touching 3+ files; bug fixes, refactors and test writing barely benefited. **Claude Code plan mode was not tested.** The authors sell engineering services; it's one team, one language, one model — [Uvik SDD benchmark](https://uvik.net/spec-driven-development-benchmark/)
- Böckeler (Thoughtworks) taxonomy: spec-first, then spec-anchored, then spec-as-source. Tools were tested Sept 2025 **[possibly stale]** — [martinfowler.com](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html); [Thoughtworks Radar](https://www.thoughtworks.com/radar/techniques/spec-driven-development)
- Critics argue that spec/code sync is the old documentation-drift problem under a new name, and that SDD risks combining model-driven development's rigidity with LLM non-determinism — [DZone](https://dzone.com/articles/spec-driven-development); [DEV: "renamed an old problem"](https://dev.to/sam_curatedmcp/spec-driven-development-renamed-an-old-problem-it-didnt-solve-it-tags-ai-productivity-347a)

### Inferences
- Every tool uses the same two-tier pattern: a slow-changing project file (constitution, steering, AGENTS.md) plus disposable per-feature spec folders. None of them **actively checks** a new spec against the vision. The constitution and steering files are context fed into generation, not a gate that flags conflicts. The closest thing to a gate is Spec Kit's `analyze` and `converge` steps and its `assess` extension's `go / needs-clarification / kill` verdict.
- The 89% vs 60% finding suggests the lever is a **spec-completeness rubric** (an 8-item checklist), not which framework you pick. Uvik published the ticket text and acceptance criteria as CSV; the rubric's exact items would be worth pulling.
- Spec-as-source looks like a dead end for now (Tessl backed away). Treat specs as per-feature working documents, and treat the vision doc plus the code as the truth.

### Gaps
- Couldn't confirm what Spec Kit's `/speckit.clarify` does today (question count, format). The current README doesn't mention it.
- Augment Code's spec or planning product wasn't researched (only its Spec Kit guide came up).
- No head-to-head of SDD frameworks vs Claude Code or Cursor plan mode exists that I found.
- No primary Tessl statement on the pivot.
- Factory and Devin current pricing conflicts across sources; check the vendor pages.

## 2. Interviewing and clarifying-question patterns: guidance and evidence

### Takeaway
There is solid evidence that clarifying questions help on underspecified coding tasks. Ambig-SWE recovers up to 80-89% of full-information performance, with gains up to 74% over not interacting. The same work shows **models almost never ask unless prompted**, and most can't reliably tell when a task is underspecified. The "interview me" pattern is now a folk standard in the Claude Code community (AskUserQuestion-driven `/interview` commands and skills).

### Cited Findings
- **Ambig-SWE** (CMU; arXiv 2502.13069, v3 dated Feb 21, 2026): underspecified variants of SWE-Bench Verified, with a simulated user (GPT-4o) holding the full spec. Interaction gives "up to 74%" over non-interactive. Claude Sonnet 4 recovers 89% of full-spec performance and Sonnet/Haiku 3.5 up to 80%; open models do worse (DeepSeek-v2 59%, Llama 3.1 70B 54%). Models "almost never interact" without explicit prompting. Even when prompted, only Claude Sonnet 4 (89%, strong encouragement) and Sonnet 3.5 (84%) reliably told underspecified issues from well-specified ones; Qwen 3 Coder was at chance. Actionable questions drive the gains — [arXiv 2502.13069v3](https://arxiv.org/html/2502.13069v3)
- **LHAW** (arXiv 2602.10525, 2026): controllably underspecified long-horizon agent tasks. It argues earlier clarification benchmarks (ClariQ, AmbigQA) work in short contexts "where asking questions carries negligible cost" — [arXiv 2602.10525](https://arxiv.org/pdf/2602.10525)
- **ClarEval** (arXiv 2603.00187, Feb/Mar 2026): code-agent benchmark that injects missing goals, missing premises and ambiguous terms — [arXiv 2603.00187](https://arxiv.org/html/2603.00187)
- **ClarifyMT-Bench** (arXiv 2512.21120): multi-turn ask-or-answer decisions with a five-dimension ambiguity taxonomy and simulated user personas — [arXiv 2512.21120](https://arxiv.org/html/2512.21120v1)
- **QuestBench** (arXiv 2503.22674): tests whether a model can pick the single right question in underspecified reasoning tasks — [arXiv 2503.22674](https://arxiv.org/html/2503.22674v2)
- **ClarQ-LLM** (2024) **[possibly stale]**: the best information-seeking agent (LLaMA3.1 405B) reached only 60.05% success — [arXiv 2409.06097](https://arxiv.org/html/2409.06097v2)
- **The "interview me" pattern**: credited to Thariq Shihipar (Anthropic, Claude Code). Write a minimal spec, have Claude interview you through AskUserQuestion, then start a **fresh session** to execute the spec. Community `/interview` slash commands and skills followed — [VelvetShark](https://velvetshark.com/stop-prompting-claude-code-let-it-interview-you); [spec-interview plugin notes, Feb 2026](https://jaykim88.github.io/AI-LEARNING-NOTE/learnings/2026-02-03-spec-interview-plugin-implementation); [skills.sh interview skill](https://skills.sh/aviflombaum/claude-code-in-avinyc/interview); [Very Good Ventures on AskUserQuestion](https://verygood.ventures/blog/stop-guessing-start-asking-how-askuserquestion-improves-ai-assisted-flutter-development.md)
- Note: one blog dates the original Thariq post to "December 28, 2024". AskUserQuestion shipped later, so that date is likely a typo for 2025. Unverified.
- The Uvik checklist result (89.3% vs 60.0% merge for complete vs weak specs) is indirect evidence that what a good interview captures matters — [Uvik](https://uvik.net/spec-driven-development-benchmark/)

### Inferences
- The well-supported design rule: **detection is the hard part, not asking.** An intake agent needs an explicit "is this underspecified?" step, with prompting that strongly encourages questions, because models won't ask by default.
- The literature (LHAW, ClarifyMT) treats each question as having a cost. So Alfred should rank questions by expected impact and stop early, not ask exhaustively. This fits the "stop when you could predict my next three answers" heuristic.
- The "fresh session to execute" pattern cleanly separates intake from execution: the spec file is the handoff artifact. That supports Alfred being a front door that emits a spec, not part of the executor.

### Gaps
- Couldn't find official, dated Anthropic, OpenAI or Google guidance documents specifically on "ask until clear" for agents. Anthropic's prompt-engineering docs likely cover it but weren't fetched.
- No controlled study found on the "goal / why / definition of done" prompt pyramid specifically.
- Simon Willison, Every.to ("compound engineering"), Latent Space and HN threads were not reached within the tool budget.

## 3. Voice front-ends for coding agents: tools, latency and turn-taking

### Takeaway
Two distinct modes exist. **Push-to-talk dictation** (Wispr Flow, Superwhisper, Claude Code `/voice`) is mature and cheap. **Full-duplex voice agents** (Claude app voice mode, OpenAI Realtime with semantic VAD) still cut people off during pauses. That is exactly the failure mode for an interview where the engineer stops to think. Users and vendors both recommend push-to-talk as the workaround.

### Cited Findings
- Claude Code's `/voice` is **dictation only** (speech to prompt text, no spoken replies). The Claude app's voice mode is two-way and separate — [MetaWhisp: Claude voice mode](https://metawhisp.com/blog/claude-voice-mode/)
- Reported problems: "Claude keeps interrupting me" (Anthropic's help guidance reportedly suggests pausing less, push-to-talk, or a quieter place). A bug report says voice mode stops listening mid-word and processes incomplete input, and asks for push-to-talk. Another issue says voice mode ignores "don't respond until trigger word" and interrupts mid-turn — [anthropics/claude-code #4542](https://github.com/anthropics/claude-code/issues/4542); [anthropics/claude-ai-mcp #1145](https://github.com/anthropics/claude-ai-mcp/issues/1145); [MetaWhisp](https://metawhisp.com/blog/claude-voice-mode/)
- Noise or echo as false turns: in the Paseo agent client, a detected sound with no transcript (likely the reply's own audio or background noise) aborted the agent's turn. A proposed fix pauses on sound and resumes if no words come — [getpaseo/paseo #6939](https://github.com/getpaseo/paseo/issues/6939); [paseo #2234](https://github.com/getpaseo/paseo/issues/2234)
- Interrupt mechanics: a voice turn has to explicitly stop the running agent turn (Escape) or it queues behind it — [claude-pwa-client PR #90](https://github.com/Synforger/claude-pwa-client/pull/90); [PR #109](https://github.com/Synforger/claude-pwa-client/pull/109)
- Turn-taking research: systems usually detect turns via voice-activity detection on "emerging silence", which is the root of the pause problem — [arXiv 2510.22610](https://arxiv.org/pdf/2510.22610)
- **OpenAI Realtime API**: `turn_detection: {type: "semantic_vad", eagerness: low|medium|high|auto}` uses a semantic classifier to judge whether the user has finished. Forum reports say semantic VAD still cuts off mid-sentence. LiveKit's plugin defaults to semantic VAD — [OpenAI Realtime VAD guide](https://developers.openai.com/api/docs/guides/realtime-vad); [OpenAI community thread](https://community.openai.com/t/realtime-semantic-vad-issues/1360239); [LiveKit docs](https://docs.livekit.io/agents/models/realtime/plugins/openai.md); [Latent Space: Realtime API missing manual](https://latent.space/p/realtime-api)
- **Wispr Flow** pricing (official page, 2026): Free; Pro $12/user/mo; Growth $18/user/mo; Enterprise custom. Third parties cite Pro at $15 monthly or $12 billed annually, and a 2,000 words/week free cap — [wisprflow.ai/pricing](https://wisprflow.ai/pricing); [eesel](https://www.eesel.ai/blog/wispr-flow-pricing)
- **Superwhisper**: free plan; Pro about $8.49/mo or $84.99/yr; $249.99 lifetime (third-party figures) — [Voibe](https://www.getvoibe.com/resources/superwhisper-pricing/); [superwhisper plans doc](https://superwhisper.com/docs/billing/plans.md)

### Inferences
- An interview is the worst case for pause-based turn detection: the person thinks out loud and pauses mid-thought. A voice Alfred should default to **push-to-talk or an explicit "over" cue**, or to semantic VAD at `eagerness: low`, rather than trusting silence.
- A cheap, robust v1: dictate with Wispr Flow, Superwhisper or `/voice`, and get answers back as text plus AskUserQuestion multiple-choice. Speech goes in, structured choices come out. That avoids building real-time duplex voice at all.
- In this research session's own context, the coordinator relays a phone-style voice call that transcribes and passes on several utterances joined together. That is a working "voice relay" pattern, not a live duplex agent.

### Gaps
- Nothing found on Omnara's voice feature, or on Wispr Flow's specific integrations with Cursor or other coding agents.
- No measured latency numbers (ms to first token or turn-switch time) for any coding-voice setup.

## 4. Living vision/product docs that agents consult

### Takeaway
The de facto standard is a markdown file loaded automatically at the repo root. AGENTS.md is now governed by the Linux Foundation; CLAUDE.md is Claude Code's equivalent. SDD tools add their own: Spec Kit's constitution and Kiro's steering files with conditional inclusion. All of these are **passive context**. None found treats a vision doc as a versioned contract that new specs are checked against and that is updated through a proposal flow.

### Cited Findings
- AGENTS.md was released by OpenAI in Aug 2025 and contributed to the Linux Foundation's Agentic AI Foundation (AAIF) on Dec 9, 2025, alongside Anthropic's MCP and Block's goose. The LF calls it "a simple, universal standard" for project-specific guidance to coding agents — [Linux Foundation press release](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation); [OpenAI: AAIF](https://openai.com/index/agentic-ai-foundation/)
- One Nov 2026 article says AGENTS.md spread to more than 60,000 projects in about three months and still has no schema (unverified figure) — [SoftwareSeni](https://www.softwareseni.com/why-agents-md-spread-before-a-standard-existed-and-who-owns-it-now/)
- Spec Kit's constitution is a "persistent memory bank"; Böckeler likens it to a very powerful rules file — [martinfowler.com](https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html); [WiLine summary](https://wec.wiline.com/docs/news/spec-driven-development-solution-to-vibe-coding/)
- Kiro steering: product.md, tech.md and structure.md, each included always, conditionally by file match, or manually — [CodeMySpec](https://codemyspec.com/blog/kiro-specs-explained)
- BMAD splits product intent across a project brief or PRFAQ and a PRD, written by separate agent roles — [BMAD docs](https://docs.bmad-method.org/plan/explore-and-validate-an-idea/)

### Inferences
- A sensible layout for iStack: `AGENTS.md` (with CLAUDE.md pointing to it, or both) for engineering rules; `docs/vision.md` for product intent, users, non-goals and a decisions log; and per-feature `docs/plans/` or `specs/` files. That matches the steering split (product / tech / structure) every tool converged on.
- The gap Alfred could fill: **actively checking a draft spec against the vision** (flag conflicts with non-goals or past decisions), plus **proposing edits to the vision** when an interview surfaces a new decision. Nothing found does this as a first-class step.

### Gaps
- Couldn't confirm Cursor, Devin or Codex AGENTS.md support from vendor docs in this pass. It is widely asserted, but I didn't cite it here.
- No data on how teams prevent drift in the vision doc itself (staleness detection).

## 5. What is solved vs. novel

### Takeaway
Solved or commoditized: per-feature spec templates, a constitution or steering file, plan-then-approve gates, multiple-choice clarifying questions, dictation. Open or novel: (a) calibrated "should I ask, and what?" detection, (b) checking a spec against the vision with a write-back proposal, (c) scoring spec completeness before handoff, (d) voice turn-taking suited to thinking-aloud interviews, (e) triage that skips the interview for small tasks.

### Cited Findings
- Models rarely ask unprompted, and few detect underspecification reliably — [Ambig-SWE](https://arxiv.org/html/2502.13069v3)
- Spec completeness (6 or more of 8 checklist items) predicts merge: 89.3% vs 60.0% — [Uvik](https://uvik.net/spec-driven-development-benchmark/)
- SDD helps multi-file features but not small bug, refactor or test tickets — [Uvik](https://uvik.net/spec-driven-development-benchmark/)
- Spec Kit's `assess` extension already does go / needs-clarification / kill triage of ideas — [github/spec-kit](https://github.com/github/spec-kit)
- Voice turn-taking cutoffs are still reported in Dec 2026-era issues — [claude-code #4542](https://github.com/anthropics/claude-code/issues/4542); [OpenAI community](https://community.openai.com/t/realtime-semantic-vad-issues/1360239)

### Inferences
- Alfred's real value is judgment and glue, not templates. It decides how much to interview, holds the vision, scores the spec and hands a clean artifact to the executor.

### Gaps
- No product found that ships a measured "ambiguity detector" for coding intake. Absence in roughly 17 searches is weak evidence that none exists.

## Pushback (per the user's addendum: the layer design is intent, not truth)

1. **Alfred probably shouldn't be a heavyweight separate system at first.** Claude Code plan mode plus AskUserQuestion, an `/interview` (grill) skill, and a spec template (Spec Kit or OpenSpec) already covers most of the intake flow. The user's own global Claude config already encodes an interview-first protocol (AskUserQuestion, a grill-me skill, a reframe skill, `docs/vision.md`, `docs/plans/`). That is effectively Alfred v0. Recommend building Alfred as a **skill pack plus a small set of files on top of existing agents**, not a new app, until a measured gap appears.
2. **Don't adopt a full SDD framework wholesale.** The benchmark gap between frameworks sits inside the noise band. Spec Kit and BMAD cost more per merged ticket ($3.33, $4.23) than no-spec ($2.43). The no-spec control was fastest, and bug, refactor and test tickets barely benefited. The measurable lever was spec completeness. So adopt a **completeness rubric and a lightweight template** (OpenSpec-style per-change folders, or Spec Kit's templates only), not BMAD's multi-agent ceremony.
3. **Alfred must triage, not always grill.** The evidence says interviews pay off for ambiguous, multi-file features and not for small, well-specified tasks. A front door that always interviews will slow the engineer down and get bypassed.
4. **A voice-first butler is the riskiest part, and the least differentiated.** Duplex voice cuts people off during thinking pauses, and dictation tools for this already exist for $0-12/mo. Recommend push-to-talk dictation in, text or multiple-choice out, for v1. Only build real-time voice if dictation measurably fails, and even then use semantic VAD at low eagerness or an explicit end-of-turn cue.
5. **Don't make the spec the source of truth.** The spec-as-source bet was effectively abandoned by its main proponent (Tessl's repositioning to skills), and critics frame sync as unsolved documentation drift. Keep specs per-feature and disposable once shipped; fold durable facts into the vision, architecture and AGENTS files.

## Recommendation: buy / adopt / build

- **Adopt (free):** the AGENTS.md convention (plus CLAUDE.md) and a `docs/vision.md` with Non-goals and Decisions sections. Claude Code plan mode with AskUserQuestion as the interview mechanism. OpenSpec's or Spec Kit's per-feature folder template (goal / why / acceptance criteria / out of scope), borrowing Kiro's EARS wording for acceptance criteria and Spec Kit's `assess` verdicts (go / needs-clarification / kill).
- **Buy (cheap, optional):** Wispr Flow (~$12-15/mo) or Superwhisper (~$85/yr or $250 lifetime) for push-to-talk dictation. Or use the free Claude Code `/voice`. Skip Kiro unless you want an IDE-integrated spec flow ($20+/mo, credits); its spec format is easy to replicate.
- **Build (the novel 20%):** (1) an **ambiguity/triage step** deciding whether to skip, ask a few questions or run a full interview, prompted to ask because models don't by default; (2) a **spec-completeness rubric gate**, modeled on the 8-item checklist idea, run before handoff; (3) a **vision-consistency check** that flags conflicts with non-goals or past decisions and drafts a proposed vision update; (4) a clean **handoff artifact** that the execution layer consumes in a fresh session. Build voice duplex only later, if ever.

### Open questions for the engineer
- Is voice a must-have for v1, or is dictation in and text out acceptable?
- Is Alfred meant to drive one coding agent (Claude Code) or stay agent-neutral (Spec Kit-style 40+ agent support)? That decides whether skills or a standalone service is the right shape.
- Where should the spec live: repo files (git-reviewed) or an external tracker (Linear and so on)?
- What does "aligned with vision" mean operationally: flag conflicts only, or block until resolved?
