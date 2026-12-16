# "Unhobbling agent harnesses" and Alfred's readiness checklist

Source A: "Unhobbling agent harnesses", Lance Martin, Anthropic, 2026-12-08, https://claude.dev/blog/unhobbling-agent-harnesses/ (read directly). Its numbers come from a toy support-desk benchmark, and the article itself calls them illustrative.

The pages linked from A that were followed (one level deep, 6 fetches):
- BP: Prompting best practices, https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- O5: Prompting Claude Opus 5, https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5
- F52: Prompting Claude Fable 5.2, https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2
- V: How the Claude Code team thinks about verification (2026-11-16), https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/
- The claude-api skill (SKILL.md, plus the harness-audit and prompt-audit subcommands), https://github.com/anthropics/skills/tree/main/skills/claude-api. Not yet read: shared/prompt-audit.md and shared/harness-audit.md, which hold the official audit criteria.

## A's closing guidance (paraphrased)
- **Verification:** check finished work once against clear completion criteria. Send specific failures back, cap retries, and drop redundant intermediate reviews.
- **Effort:** use the effort setting rather than booster words like IMPORTANT or MUST, or scripted reasoning. If the output is shallow, raise effort before adding instructions.
- **Process:** state the goal, the reasons and the completion criteria. Prescribe steps only where order or completeness matters. Remove stale rules; for each rule you keep, say when it applies and why.
- **Tools:** prefer general tools with simple interfaces. Keep a narrow tool only if it enforces a boundary or tests show it helps.
- **Multi-agent:** say when delegating is worth it, but never require it. Split work by the context each part needs, not by org-chart roles.
- **Resource signals:**
  - Show the real time and token limits, and say whether to finish fast or use what's available.
  - If the agent stops early, name the stopping points to avoid, while keeping required approvals.
  - Don't set budgets too small for the task; keep hard limits as a backstop.
- **Applying it:** run evals before and after any change. Give unattended agents a way to report a broken task or environment.

## Scenarios in A and the recommendation for each
| Scenario | Recommendation |
|---|---|
| "Double-check" rituals | Drop them (+23% cost, no gain). |
| A reviewer on every tool call | Replace with one final completion check (+89% cost, no gain). |
| Reasoning scaffolds | Drop them; the model's built-in thinking covers it. |
| Fixed step-by-step process | Give goal and criteria instead. Claude Code cut more than 80% of its system prompt with no measured coding loss. |
| Narrow single-purpose tools | Prefer general tools. |
| Required delegation | Make it optional, with criteria for when (+55% cost when forced). |
| Token budgets too small | Size them to the task (late-shift resolution fell from 100% to 41% with a small budget). |
| No sense of time | Show elapsed time against the limit. |
| Booster words | Use the effort setting instead (+11% cost). |
| Unattended runs | Give the agent a way to report problems. |
| Stopping early on long tasks | Name the stopping points to avoid; keep approvals for risky actions (F52). |

Budget caveat: F52 reports that removing a large token-budget line cut cost with no loss of performance. Treat budgets as a setting to tune, not a fixed rule.

## Proposed Alfred readiness checklist (13 items, source in brackets)
1. The goal is stated as an outcome, with the reason behind it. [A, BP]
2. Completion criteria can be tested, ideally end to end. [A, V]
3. The verification method is named, with no extra "double-check" steps. [A, O5]
4. Scope and out-of-scope are listed, including files not to touch. [O5]
5. Code ownership is stated: restructuring allowed, or minimal change only. [F52]
6. An effort level is chosen, with no booster words. [A]
7. Real time and token limits are shown, plus whether to finish fast or use what's available. [A]
8. Hard blockers are told apart from ordinary obstacles, and approvals are listed for risky or irreversible actions. [F52, A]
9. Relevant context is attached: conventions, past failures, related files. No scripts unless order matters. [A, BP]
10. There is guidance on whether subagents are worth using. [A, O5]
11. Verification tools are available to the agent: test commands and an e2e harness. [V]
12. Stale rules are removed, and every rule kept says when and why. [A, F52]
13. The final report format is defined so a reader with little context can follow it. [F52]

Optional, for unattended runs: a way to report a broken task or environment. [A]

Also useful from V: the agent stops and asks a human after three failed rounds, and checks can't be changed by the change they judge. From the claude-api SKILL.md: a triage table (single call, workflow, or agent), a "start simple" rule, and four tests for whether to use an agent (complexity, value, viability, cost of error). These fit Alfred's triage step.

The overall shape of this checklist matches the user's existing global instructions (goal, why, done criteria; three failed rounds then escalate; a change can't edit its own judges).
