# Agent setup practices: instruction files, skills, hooks, memory (as of Dec 2026)

Scope note: the three in-hand sources (Anthropic "Unhobbling agent harnesses" 2026-12-08; the friend's agent-setup-public repo; the engineer's own ~150-line global CLAUDE.md) are not re-summarized here; they are referenced only where they line up with or diverge from the wider evidence. All dates are publication dates; vendor doc pages carry no date and were read on 2026-12-16.

## 1. What the labs and tool vendors say now about instruction files

### Takeaway
Every vendor now converges on: a short, hand-written root file holding only what the agent cannot discover from the code (commands to verify work, misleading spots, unwritten decisions), scoped or on-demand files for everything else, and deterministic enforcement (hooks, deny rules, CI) for anything that must never be skipped. Anthropic's target is under 200 lines; OpenAI's own Codex team runs ~100 lines as a map into `docs/`.

### Cited Findings
**Anthropic / Claude Code (docs, undated, read 2026-12-16)**
- Root principle: "tell Claude what it can't see, give it a check to run, and enforce the rules that can't have exceptions." Defaults (auto mode, self-delegation to subagents, auto-compaction) are meant to be good enough until a task costs too much. — [Claude Code best practices](https://code.claude.com/docs/en/best-practices)
- CLAUDE.md should hold only: exact test/typecheck/lint commands; places where the code is misleading; decisions not in the repo; "anything you've had to correct twice already." Every line "takes a little of Claude's attention on every task." — [Best practices](https://code.claude.com/docs/en/best-practices)
- Size: "target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence." Imports organize but "don't reduce its context cost." Contradicting instructions get picked "arbitrarily." — [Memory docs](https://code.claude.com/docs/en/memory)
- On emphasis: "If Claude keeps ignoring a line that is in CLAUDE.md, adding IMPORTANT probably won't fix it"; either the file is too long or the rule belongs in a hook. "If you keep adding emphasis to a CLAUDE.md line and Claude still misses it, that's a sign the line belongs in a hook. The reverse holds too: if you have hooks for things that are only preferences, delete them." — [Best practices](https://code.claude.com/docs/en/best-practices)
- Two classes of instruction: non-deterministic (prompt, CLAUDE.md, skills: "Claude is allowed to decide a guideline doesn't apply") vs deterministic (hooks, deny rules, managed settings). "Keep the enforced set small... If you ever find yourself at forty of them, most are probably preferences." — [Best practices](https://code.claude.com/docs/en/best-practices)
- Placement ladder: path-only rules go in `.claude/rules/` with a `paths:` filter; team procedures go in skills (only name+description is always loaded); personal prefs in gitignored `CLAUDE.local.md`; side-effecting skills get `disable-model-invocation: true`. "The CLAUDE.md rule applies to skills too: only write down what Claude can't find on its own." — [Best practices](https://code.claude.com/docs/en/best-practices)
- Maintenance tools: `/init` then "the work is mostly removing lines"; `/doctor` suggests cuts; `/doctor prompt-audit` flags instructions "written for older models," dead file references and contradictions across CLAUDE.md, AGENTS.md, rules, skills, agents and output styles. — [Memory docs](https://code.claude.com/docs/en/memory)
- Claude Code team practice (secondhand): a shared, git-checked team CLAUDE.md (~2.5k tokens) updated when Claude errs; Boris Cherny's personal file reportedly "basically two lines" pointing to the team file; setup largely default. Jan 2026. — [InfoQ, Jan 2026](https://www.infoq.com/news/2026/01/claude-code-creator-workflow); [Linas's Newsletter](https://linas.substack.com/p/claudemd). Primary X thread not verified.

**OpenAI / Codex**
- Harness engineering post (Ryan Lopopolo, 2026-02-11): one big AGENTS.md failed (crowded out task context, went stale, couldn't be checked mechanically). Replaced by ~100-line AGENTS.md as a "map," with `docs/` as system of record (design docs, exec plans with decision logs, ARCHITECTURE.md, QUALITY_SCORE.md, etc.). Linters and CI check the docs are current and cross-linked; custom lint messages include remediation text that lands in agent context; a recurring "doc-gardening" agent opens PRs for stale docs; "When documentation falls short, we promote the rule into code." Encode invariants, not implementation details. — [OpenAI, Harness engineering](https://openai.com/index/harness-engineering/)
- Same post: before automated "garbage collection" agents, the team spent every Friday (20% of the week) cleaning "AI slop." — [OpenAI](https://openai.com/index/harness-engineering/)
- Codex AGENTS.md mechanics: global `~/.codex/AGENTS.md` (or `AGENTS.override.md`), then one file per directory from repo root down to cwd, concatenated, closer files later and winning; combined cap `project_doc_max_bytes` = 32 KiB by default; fallback filenames configurable. Guidance: keep review rules concise, "leave formatting and lint checks to CI." — [Codex AGENTS.md docs](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

**Cursor**
- Rules: focused, actionable, scoped; keep each rule under 500 lines; `.mdc` files with frontmatter (description, globs, alwaysApply); `.cursorrules` is legacy. AGENTS.md supported at root and nested; Cursor also reads CLAUDE.md. — [Cursor rules docs](https://cursor.com/docs/rules) (summarized via search; not fetched in full)

**GitHub Copilot**
- Three layers: `.github/copilot-instructions.md` (repo-wide), `.github/instructions/**/*.instructions.md` (path-scoped), AGENTS.md (nearest one wins). Copilot coding agent added AGENTS.md support 2025-08-28. Precedence order differs between GitHub and Microsoft docs. — [GitHub docs](https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions); [GitHub changelog 2025-08-28](https://github.blog/changelog/2025-08-28-copilot-coding-agent-now-supports-agents-md-custom-instructions)

### Inferences
- The labs now say outright what the engineer's 150-line global file breaks: the global layer is paid on every task in every repo, so process-heavy global rules (interview protocols, playback pages, review tiers) cost the most and are hard to justify unless each one fixes a failure you actually saw.
- "Global vs project vs skill vs hook" has a clear answer across vendors: global = personal invariants that hold in every repo; project = verify commands + traps + decisions; skill = procedures used sometimes; hook/deny/CI = musts.

### Gaps
- Google (Gemini CLI `GEMINI.md`, Jules) guidance was not researched this session.
- Boris Cherny's primary posts were not fetched; team-file details are secondhand.
- Cursor's 500-line figure came from a search summary, not a full fetch.

## 2. What respected practitioners recommend (agreement and disagreement)

### Takeaway
Practitioners broadly agree: short, hand-written files where each line traces to a real failure; move enforcement into tools and hooks; give the agent a way to check its own work. They disagree on how much process to give the agent (grilling and specs before code vs. prototyping first) and on whether skills are reliable enough to carry important knowledge.

### Cited Findings
- HumanLayer, "Writing a good CLAUDE.md" (Kyle, 2025-11-25): frontier models follow ~150-200 instructions reasonably consistently; Claude Code's system prompt already uses ~50; consensus under 300 lines, theirs under 60; Claude Code wraps CLAUDE.md in a reminder that it "may or may not be relevant," so non-universal content gets skipped; don't use it as a linter (use a Stop hook running linters); don't auto-generate it; progressive disclosure via `agent_docs/` files listed with one-line descriptions; prefer `file:line` pointers over code snippets. — [HumanLayer](https://www.humanlayer.dev/blog/writing-a-good-claude-md). Note: the 150-200 figure is HumanLayer's estimate, not a cited study.
- Mitchell Hashimoto, "My AI Adoption Journey" (2026-02-05): coined/popularized "harness engineering": each agent mistake becomes a permanent fix, either a line in AGENTS.md ("each line in that file is based on a bad agent behavior," Ghostty) for simple issues like wrong commands/APIs, or a programmed tool (screenshots, filtered test runs), usually paired with a one-line AGENTS.md pointer. When agents can verify their own work they fix their mistakes. Runs background agents with notifications off. — [mitchellh.com](https://mitchellh.com/writing/my-ai-adoption-journey)
- Addy Osmani, "Agent harness engineering" (2026-04-19): his file under 60 lines, "Pilot's checklist, not style guide"; each line traces to a past failure or hard constraint; remove rules newer models make redundant; hooks for must-never-skip things, "quiet on success and verbose on failure"; separate generator from evaluator because agents grade themselves too favorably; agree a "done" condition before coding. — [addyosmani.com](https://addyosmani.com/blog/agent-harness-engineering/)
- Simon Willison, "Claude Skills are awesome, maybe a bigger deal than MCP" (2025-10-16): skills = markdown + optional scripts, with only metadata always loaded; CLI tools are often better than MCP. — [simonwillison.net](https://simonwillison.net/2025/Oct/16/claude-skills/)
- Armin Ronacher (via Willison): prefers a script or Makefile target plus a note telling the agent to use it over new MCP tools. Date not confirmed from primary. — [Simon Willison tag page](https://www.simonwillison.net/tags/coding-agents/). An AI Hero conversation (2026-11-24) with Mario Zechner covers "why verification is overrated" and "dark factories"; content not fetched. — [AI Hero](https://www.aihero.dev/posts?type=workshop)
- Every, compound engineering: after each task, a review step "updates the system" (new patterns into CLAUDE.md, ask whether the learning could be caught automatically); the `ce-compound` skill writes solved problems into `docs/solutions/` and checks that AGENTS.md/CLAUDE.md make that store discoverable; `ce-compound-refresh` prunes and merges stale learnings. — [Every guide](https://every.to/guides/compound-engineering); [commonplace review](https://zby.github.io/commonplace/agent-memory-systems/reviews/compound-engineering-plugin/)

**Matt Pocock (TypeScript educator; "Matt Peacock" in the transcript)**
- `mattpocock/skills` (in Claude Code's official marketplace): small, composable skills instead of a framework that owns the process (explicitly contrasted with GSD, BMAD, Spec-Kit). Key skills: `/grill-me` (interviews you until every branch of the plan is settled), `/grill-with-docs` (also maintains GLOSSARY.md and ADRs), `/to-spec`, `/tdd` (red-green-refactor in vertical slices), `/writing-for-agents`, `/handoff`; `/setup-matt-pocock-skills` writes a short "Agent skills" block into AGENTS.md/CLAUDE.md plus `docs/agents/`. Philosophy: alignment before code, a shared glossary, tight feedback loops (types, browser, tests), deep modules. Undated README. — [mattpocock/skills README](https://raw.githubusercontent.com/mattpocock/skills/main/README.md)

**Lauren Tan (@poteto; "Lauren Tan" confirmed)**
- pstack: open-source skills, playbooks and subagents for coding agents, published in the Cursor plugins repo (v0.15.1, MIT); `/poteto-mode` is a router that picks a workflow and calls specialist skills (`/interrogate` multi-model diff review, `/arena`/`/architect` competing designs judged separately, `/swarm` parallel agents only after single-agent trust is established, `/create-verification-skill`). Principles: "Build the Lever" (agents act on the real product and produce evidence), "Prototyping is planning, but with code," a regularly refreshed "Feature Map" as product memory. In one third-party test, pstack took ~1 h vs 30 min for the baseline but caught three false claims the agent had made; takeaway: "Spend more agent compute where being wrong is expensive." Article dated 2026-09-10. — [The Neuron explainer](https://www.theneuron.ai/explainer-articles/pstack-explained-lauren-tans-system-for-trustworthy-ai-agents/); repo [cursor/plugins/pstack](https://github.com/cursor/plugins/tree/main/pstack) (not fetched)

**Andrej Karpathy ("Andre Ozpathy" in the transcript)**
- Reported Jan 2026: moved from ~80% manual to ~80% agent-written code; agents "crossed some kind of threshold of coherence around December 2025." — [Yahoo/Benzinga summary](https://tech.yahoo.com/ai/chatgpt/articles/ai-agents-wrote-80-karpathys-175030864.html) (secondary)
- Feb 2026: prefers "agentic engineering" to "vibe coding" for professional work; the human orchestrates and oversees. — [The New Stack](https://thenewstack.io/vibe-coding-is-passe-karpathy-has-a-new-name-for-the-future-of-software/) (headline only retrievable)
- Sequoia AI Ascent 2026 interview (commentary dated 2026-05-01): "You can outsource your thinking, but you can't outsource your understanding"; humans own taste, design and spec; models improve fastest where results are verifiable; he finds agent code bloated and brittle; tooling should treat agents as primary users. — [Philipp Dubach commentary](https://philippdubach.com/posts/karpathys-software-3.0-playbook/) (quotes as reproduced there, not from transcript)

### Inferences
- Agreement: short, earned, hand-written; mistakes go into tools first; verification is the main lever. Hashimoto, Osmani, OpenAI, Anthropic and the friend's ladder all say this.
- Disagreement 1, alignment: Pocock and the engineer's own file put heavy alignment up front (grilling); Tan says prototype first; Unhobbling and Anthropic say give goal, reasons and done criteria and let the model work. A way to reconcile them: grilling as an opt-in skill for vague or expensive work, not a global rule.
- Disagreement 2, verification spend: Tan and Osmani want independent evaluators; Ronacher reportedly calls verification "overrated" (content unverified). Pstack's own numbers (2x time, 3 false claims caught) suggest scaling review to the risk.
- Karpathy offers no setup recipe; what he contributes is a principle for this layer: put effort where results can be verified, and the human keeps understanding and taste.

### Gaps
- Not researched this session: Geoffrey Huntley (Ralph loop), Steve Yegge, Kent Beck (augmented coding / "genie" notes), Latent Space, HumanLayer's 12-factor agents and "Skill issue" harness post, Lauren Tan's primary X guides.
- Karpathy's Software 3.0 talk (YC AI Startup School, June 2025: "autonomy slider," keep AI "on a leash," small verifiable increments) is recalled, not verified this session; it is also older than mid-2025 and should be flagged as such if used.
- Ronacher's actual position on verification is unverified.

## 3. Evidence on what works

### Takeaway
The hard evidence is thin but consistent. LLM-generated context files hurt or do nothing and cost 20%+ more; minimal human-written files help a little; agents do follow what files mention (so every line steers behavior, wanted or not); always-loaded compact indexes beat on-demand skills for knowledge the agent must have; deterministic hooks beat prose for musts. No rigorous study on memory on vs off was found.

### Cited Findings
- ETH Zurich / LogicStar, "Evaluating AGENTS.md" (arXiv 2602.11988, Feb 2026; ICLR 2026): on SWE-bench Lite (300 tasks) and AGENTbench (138 tasks with dev-written files), testing Claude Code + Sonnet-4.5, Codex + GPT-5.2 / GPT-5.1 mini, Qwen Code. LLM-generated files cut resolution by ~0.5 pp (SWE-bench Lite) and ~2 pp (AGENTbench) and raised cost ~20-23% (+2.45 to +3.92 steps). Developer-written files improved success ~4% on average (but not for Claude Code) at up to 19% more cost. Codebase overviews did not help agents reach the right files faster. Agents follow mentions: `uv` used 1.6x per task when mentioned vs <0.01 when not. With repo docs removed, LLM files helped ~2.7%, which suggests they mostly repeat existing docs. Recommendation: skip LLM-generated files; "human-written context files should describe only minimal requirements." — [arXiv 2602.11988](https://arxiv.org/html/2602.11988v1); [ICLR listing](https://iclr.cc/virtual/2026/10018749)
- Agent READMEs empirical study (Nov 2025) catalogs what real context files contain. — [arXiv 2511.12884](https://arxiv.org/html/2511.12884v1) (not fetched)
- Vercel, "AGENTS.md outperforms skills in our agent evals" (Jude Gao, 2026-01-27), Next.js 16 tasks: baseline 53%; skill with default behavior 53% (skill never invoked in 56% of cases); skill plus explicit instruction to use it 79%; compressed 8 KB docs index in AGENTS.md 100% (down from 40 KB with no loss). The wording of the instruction to use the skill mattered. Authors call the mechanism a "working theory," say the gap "may close as models get better at tool use," and position skills for action-specific workflows. — [Vercel](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)
- Instruction count: HumanLayer estimate of ~150-200 followable instructions (not a controlled study). — [HumanLayer](https://www.humanlayer.dev/blog/writing-a-good-claude-md)
- Hooks vs prose: Anthropic states that prose is followed "nearly every time" but never guaranteed; Stop hooks (exit 2) force the agent back to work, with a block limit of eight consecutive stops. — [Best practices](https://code.claude.com/docs/en/best-practices)
- Memory: Claude Code auto memory is on by default locally; it loads the first 200 lines / 25 KB of MEMORY.md; it is machine-local; turn it off with `autoMemoryEnabled: false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Anthropic frames it as Claude's own learnings, distinct from instructions. — [Memory docs](https://code.claude.com/docs/en/memory)
- OpenAI practice evidence: moving rules into linters and structural tests, plus doc-gardening agents, replaced a 20%-of-week manual cleanup. — [OpenAI](https://openai.com/index/harness-engineering/)

### Inferences
- The ETH result ("agents follow what's mentioned") cuts both ways for heavy process files: a rule like "every question through a multiple-choice tool" will be followed even when it hurts the task. That is the mechanism behind Unhobbling's advice.
- Vercel and ETH together: what must be known on every task (a compact index, verify commands) goes in the always-loaded file; procedures go in skills; and if a skill must fire, say when in the root file (or make it user-invoked).
- Memory on vs off is a judgment call, not settled by evidence. Auto memory gives an unreviewed, machine-local channel that can conflict with curated instructions, which supports the friend's "memory off" if instructions are well maintained, at the cost of losing small learnings.

### Gaps
- No controlled study found on instruction length vs adherence for 2026 models, on memory on vs off, or on hooks vs prose adherence rates.
- ETH tested late-2025 models; whether Dec 2026 models show the same penalty is unknown.

## 4. Multi-tool setups, versioning and sharing, keeping rules fresh

### Takeaway
AGENTS.md is the common format (Codex, Cursor, Copilot, and now Claude Code natively). Keep one canonical file, with tool-specific files only for tool-specific features. Keep rules fresh with deletion audits, mechanical doc checks and a "fixed by a tool? delete the prose" habit.

### Cited Findings
- Claude Code reads AGENTS.md natively (v2.1.277+) only when no CLAUDE.md/CLAUDE.local.md exists in cwd or above; if both exist it reads CLAUDE.md only, unless CLAUDE.md imports AGENTS.md or the "Project instructions" setting changes. `~/.claude/CLAUDE.md` and `.claude/rules/` still load alongside. `.claude/rules/` supports symlinks for shared rule sets (external targets need approval). — [Memory docs](https://code.claude.com/docs/en/memory)
- Codex: global + per-directory AGENTS.md, 32 KiB cap, override files for temporary changes. — [Codex docs](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- Cursor and Copilot read AGENTS.md (nested; nearest wins), with their own scoped-rule formats for glob targeting. — [Cursor](https://cursor.com/docs/rules); [GitHub docs](https://docs.github.com/en/copilot/concepts/prompting-and-context/custom-instructions)
- Freshness: Anthropic `/doctor prompt-audit` (stale, dead-reference, contradiction checks); OpenAI doc-gardening agent plus CI checks on docs; Every `ce-compound-refresh`; Osmani "remove them when a newer model makes them redundant." — sources above.
- Sharing: team CLAUDE.md in git, edited several times a week (Claude Code team, secondhand). — [InfoQ](https://www.infoq.com/news/2026/01/claude-code-creator-workflow)

### Inferences
- For a multi-tool solo setup: one `AGENTS.md` per repo as canonical; a `CLAUDE.md` that only contains `@AGENTS.md` plus Claude-only notes (or no CLAUDE.md, now that native reading exists); a global `~/.agents/AGENTS.md`-style file linked into `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. The friend's symlink approach matches this; the native AGENTS.md reading in Claude Code makes it simpler.
- Watch the gotcha: adding any CLAUDE.md silently stops Claude reading AGENTS.md unless imported.
- Put the setup in its own git repo (dotfiles-style) with a scheduled prompt-audit; date each rule or tie it to the incident that caused it, so pruning is easy.

### Gaps
- No evidence found on how often rule sets go stale in practice.

## 5. Review and verification rules; when subagents pay off

### Takeaway
Everyone agrees verification is the biggest lever. Independent review pays off for risky or hard-to-observe changes because it gives fresh eyes, not a smarter answer, and costs tokens and often time. Fixed review ceremonies on every change (or a reviewer per subagent) are not supported. Scale review to the risk, and prefer deterministic checks (tests, Stop hooks, CI) to model reviewers.

### Cited Findings
- Anthropic: subagents pay off for parallel independent work, keeping long output out of the main context, a reviewer that hasn't seen the code being written, and tool-restricted roles. Costs: tokens, and sometimes time ("can end up slower than doing the task where you are"); "by default it's the same model... You get parallelism or a fresh pair of eyes out of it, but not a smarter answer." Claude already delegates on its own. Ask for evidence (the command and its output), not "all tests pass." — [Best practices](https://code.claude.com/docs/en/best-practices)
- Anthropic: three escalating checks: `/goal` (separate model checks a condition each turn), Stop hook (harness-enforced), `/code-review` in a fresh subagent; a review prompt against the SPEC beats a generic bug hunt. — [Best practices](https://code.claude.com/docs/en/best-practices)
- OpenAI: review is now "almost entirely agent-to-agent"; Codex self-reviews, asks for extra agent reviews, iterates until they're satisfied; agents often merge their own PRs; invariants enforced by linters and structural tests. — [OpenAI](https://openai.com/index/harness-engineering/)
- Osmani: separate generator from evaluator because self-grading is lenient; agree on done before coding. — [addyosmani.com](https://addyosmani.com/blog/agent-harness-engineering/)
- Tan/pstack: independent multi-model review and competing designs; parallel swarms only after single-agent trust; reported 2x time to catch three false claims. — [The Neuron](https://www.theneuron.ai/explainer-articles/pstack-explained-lauren-tans-system-for-trustworthy-ai-agents/)
- Pocock: `/tdd` red-green-refactor with tests written by the same agent in vertical slices (no separate tester). — [mattpocock/skills](https://raw.githubusercontent.com/mattpocock/skills/main/README.md)
- Hashimoto: self-verification alone cut mistakes and regressions. — [mitchellh.com](https://mitchellh.com/writing/my-ai-adoption-journey)

### Inferences
- On the user's question ("is there a reviewer attached to every subagent? isn't that redundant?"): the current global file does not literally attach a reviewer to every subagent. It has tiers: strong = builder, then tester, then reviewer; standard = builder plus one reviewer pass; light = suite only. But it does require at least one reviewer pass on every behavior change and a separate tester on anything "risky" (and "if unsure, it is"), which in practice triggers often. The evidence supports one independent, read-only review against the spec for risky or hard-to-observe changes, plus deterministic checks always. It does not support a separate tester agent by default (Pocock, Hashimoto and Anthropic all let the builder write tests, with the check's output as proof) or review on routine changes. Unhobbling's cost numbers point the same way.
- The "tests come from someone other than the builder" rule has some backing (Osmani's self-grading point, pstack's false-claim catches), but a cheaper version is the friend's "a check counts only once you've seen it fail," plus a reviewer that reads the test as well as the code.

### Gaps
- No controlled data on bug catch rate for independent tester agents vs builder-written tests.

## 6. Popular public setups worth looking at

### Takeaway
The setups people rate most highly are small, composable skill collections with a short root file (Pocock, pstack, Every), not giant rule dumps. Curated "awesome" lists are useful for discovery but vary a lot in quality.

### Cited Findings
- hesreallyhim/awesome-claude-code: de facto community hub (skills, hooks, slash commands, status lines, plugins), CC0. Variants: subinium (repos with 1k+ stars only), travisvn/awesome-claude-skills. — [GitHub](https://github.com/hesreallyhim/awesome-claude-code); [DEV](https://dev.to/tienbku/the-github-repository-every-claude-code-user-needs-to-bookmark-2b6f)
- mattpocock/skills: composable skills, in the official marketplace, anti-framework stance. — [README](https://raw.githubusercontent.com/mattpocock/skills/main/README.md)
- pstack (Lauren Tan): router plus verification-first skills; reportedly used 10,000 times in one week inside Cursor's engineering team. — [The Neuron](https://www.theneuron.ai/explainer-articles/pstack-explained-lauren-tans-system-for-trustworthy-ai-agents/)
- EveryInc/compound-engineering-plugin: plan, work, review, compound loop with a learnings store. — [Every guide](https://every.to/guides/compound-engineering)
- addyosmani/agent-skills has its own AGENTS.md. — [raw AGENTS.md](https://raw.githubusercontent.com/addyosmani/agent-skills/main/AGENTS.md) (not fetched)
- Community reconstructions of Boris Cherny's setup (e.g. 0xquinto/bcherny-claude) are not official. — [GitHub](https://github.com/0xquinto/bcherny-claude)

### Inferences
- What sets the well-regarded setups apart: procedures live in skills invoked on demand; the root file stays tiny; verification is a first-class skill (pstack `/create-verification-skill`, Anthropic `/verify`); a learnings loop writes to docs, not to the always-loaded file.

### Gaps
- No star counts or adoption data pulled; quality of awesome-list entries not assessed.

## 7. Synthesis: principles, agree/conflict with in-hand sources, recommended structure

### Takeaway
Strongest-evidence principles: minimal hand-written context; give the agent a check it can run and demand evidence; enforce musts in hooks and CI, not prose; disclose detail progressively, with a compact always-on index for must-know facts; turn repeated mistakes into tools first, prose last; prune constantly. The engineer's own global file conflicts most with this; the friend's setup and Unhobbling mostly match it.

### Cited Findings
- Minimal, human-written: [ETH](https://arxiv.org/html/2602.11988v1), [Anthropic memory](https://code.claude.com/docs/en/memory), [HumanLayer](https://www.humanlayer.dev/blog/writing-a-good-claude-md), [Osmani](https://addyosmani.com/blog/agent-harness-engineering/), [OpenAI](https://openai.com/index/harness-engineering/).
- Checks and evidence: [Anthropic](https://code.claude.com/docs/en/best-practices), [Hashimoto](https://mitchellh.com/writing/my-ai-adoption-journey), [pstack](https://www.theneuron.ai/explainer-articles/pstack-explained-lauren-tans-system-for-trustworthy-ai-agents/), Karpathy on verifiability ([Dubach](https://philippdubach.com/posts/karpathys-software-3.0-playbook/)).
- Hooks for musts: [Anthropic](https://code.claude.com/docs/en/best-practices), [OpenAI](https://openai.com/index/harness-engineering/), [Codex docs](https://learn.chatgpt.com/docs/agent-configuration/agents-md).
- Index beats lazy skills for must-know knowledge: [Vercel](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals).
- Mistakes go into tools, prose last: [Hashimoto](https://mitchellh.com/writing/my-ai-adoption-journey), [OpenAI](https://openai.com/index/harness-engineering/), [Every](https://every.to/guides/compound-engineering).

### Inferences
**(a) Principles with the strongest evidence**
1. Write the always-loaded file by hand, keep it minimal (under ~60-100 lines in practice, under 200 max), and include only what the agent can't discover. Evidence: ETH study (controlled), plus Anthropic, OpenAI, HumanLayer, Osmani.
2. Every line steers behavior (ETH: mentioned tools get used), so process rules are followed even when they hurt the task.
3. Give a runnable check and ask for its output as proof (Anthropic, Hashimoto, pstack).
4. Musts go in hooks, deny rules and CI; preferences stay prose; keep the enforced set small (Anthropic, OpenAI).
5. Progressive disclosure: skills for procedures, path-scoped rules for local conventions, but a compact always-on index for knowledge needed on most tasks (Vercel, Anthropic).
6. Treat mistakes as signals and fix them in this order: tool or structure, then check, then prose (Hashimoto, OpenAI, friend's ladder).
7. Prune: rules expire as models improve (Anthropic prompt-audit "written for older models," Osmani).
8. Independent review scales with risk; it gives fresh eyes, not intelligence (Anthropic, pstack).

**(b) Where the in-hand sources agree or conflict**
- Unhobbling: agrees with everything above (less scaffolding, goal / why / done, one end check, no forced delegation, no booster words; Anthropic's docs say the same about IMPORTANT). Possible tension: "one end check" vs OpenAI's continuous agent-to-agent review loops and pstack's multi-model review. Different contexts: a solo interactive setup vs a high-volume autonomous factory.
- Friend's setup: strongly aligned (short AGENTS.md linked across tools, the fix ladder, "seen it fail," plain output). Pushback: (1) "memory off" is defensible but has no evidence either way, and it loses cheap learnings; the Every/OpenAI pattern (learnings written to repo docs and reviewed) is a middle path. (2) A brain-dump skill that "says what it heard and carries on" is fine for low-stakes work, but Pocock's grilling and Osmani's "agree done before coding" suggest it should stop for vague, expensive work. (3) Vercel's data says important knowledge shouldn't depend on a model choosing to invoke a skill.
- Engineer's own global CLAUDE.md: conflicts most. (1) ~150 lines of global process loaded into every repo is above every practitioner's number and near Anthropic's 200-line ceiling, paid on every task. (2) "Every question through a multiple-choice tool," mandatory interview, HTML plan-playback pages and proof tables are taste-driven process; per ETH they will be followed even when wasteful. They belong in opt-in skills (`/grill-me`, `/playback`) or project-specific docs. (3) The builder/tester/reviewer tiers go beyond what the evidence supports for routine work; keep one independent read-only reviewer for risky changes, use hooks/CI for the rest, and drop the separate tester by default. (4) What it gets right and others share: goal / reasons / done criteria (Unhobbling, Osmani), "docs are a map," "a change can't edit its own judges" (a real failure mode; ideally enforced with a hook protecting test/lint config), no flaky-test re-runs, demand evidence over claims.
- Karpathy, Pocock and Tan: Karpathy's "you can't outsource your understanding" supports the engineer's "I read evidence, not code" only if the evidence is real (pstack's false claims show self-reports are unreliable). Pocock supports interviewing, but as a skill the user starts, not a global mandate. Tan supports verification-first and independent review, but scaled to risk, with parallel swarms only after trust is established.

**(c) Recommended structure for a revamped setup**
- **Global rules (`~/.agents/AGENTS.md`, linked as `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`; ~30-60 lines).** Only cross-repo personal invariants: state goal / why / done when unclear; report evidence (command plus output), not claims; read before editing, code beats docs; don't loosen the checks that judge a change; no attribution in git; plain-English, brief output; ask when a choice is irreversible or a matter of taste. Reason: paid on every task in every repo (Anthropic, ETH).
- **Project rules (`AGENTS.md` per repo, with `CLAUDE.md` = `@AGENTS.md` only if needed; <100 lines).** Verify commands (test, single test, typecheck, lint, run app), misleading spots, unwritten decisions, a compact index of `docs/` (architecture, vision, plans), and pointers to project skills. Path-specific conventions in `.claude/rules/` with `paths:`. Reason: the highest-value lines per Anthropic; the index pattern per Vercel and OpenAI.
- **Skills (on demand).** Move the heavy process here: `grill-me`/interview, plan playback page, phase proof table, PR body, research brief, benchmark checklist, verify (start/drive/inspect the app), release. Side-effecting ones get `disable-model-invocation: true`. If a skill must fire in a situation, put a one-line trigger in project rules. Reason: process costs nothing when unused (Anthropic, Pocock); Vercel shows lazy invocation is unreliable without a trigger.
- **Hooks / deny rules / CI (deterministic; keep under ~10).** Stop hook running typecheck+lint+fast tests (quiet on success); PostToolUse formatter; PreToolUse block on edits to test config/lint rules/REVIEW.md without an explicit flag (enforces "can't edit its own judges"); deny reads of `.env`/secrets; block pushes to main. Reason: musts can't depend on the model's judgment (Anthropic, OpenAI, Osmani).
- **Subagents.** Let the model delegate on its own; define one read-only `reviewer` (tools: Read/Grep/Glob) used for risky changes against the spec, Explore for wide searches, Haiku for simple jobs. No mandatory tester agent; the builder writes tests that must be seen failing first. Reason: fresh eyes, not intelligence; token and time cost (Anthropic, Unhobbling).
- **Memory.** Either keep auto memory on but audit MEMORY.md monthly (consolidate into project docs or rules), or turn it off and run a "compound" step that writes learnings into repo docs through a reviewed diff. Lean: off for repos (learnings belong in versioned docs), on only for the personal home directory. Reason: unreviewed, machine-local memory can contradict curated rules (Anthropic memory docs; Every pattern).
- **Maintenance.** Setup in its own git repo; tie each rule to the incident that caused it; monthly `/doctor prompt-audit`; when a tool or hook covers a rule, delete the prose; re-test after model upgrades by deleting rules and seeing what breaks. Reason: staleness and model drift (Anthropic, OpenAI, Osmani).

### Gaps
- Open questions for the engineer: which of the global process rules came from failures they actually saw (keep those) and which from taste (move to skills); whether iStack must support non-Claude tools on day one (this decides AGENTS.md vs CLAUDE.md as canonical); how much autonomous, unattended running is planned (that would justify OpenAI-style agent-to-agent review loops over "one end check").
- Unhobbling's specific cost numbers were not re-checked here; the report writer should take them from the in-hand source.
