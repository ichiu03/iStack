# Readiness checklist

A ticket is ready when it meets all 13 items. Source and reasoning:
`research_notes/iStack software factory landscape/09_unhobbling_alfred_checklist.md`.

Each item is met either in the ticket or by a default the worker will actually see. Durable
defaults (items 6, 10, 12 and 13 especially) belong in the repo's `AGENTS.md` once it holds them;
then the ticket points to it and only states overrides. Until `AGENTS.md` holds a default, the
ticket states it. A pointer to a file that doesn't say it doesn't count.

| # | Item | Met when |
|---|---|---|
| 1 | Goal stated as an outcome, with the reason | The goal names the end state someone sees, and the why says what it is for. |
| 2 | Completion criteria can be tested, ideally end to end | Each criterion is an observable outcome a command, test or real run can show. |
| 3 | Verification method named, no extra "double-check" steps | Each criterion says how it is proved; one check at the end, no review rituals. |
| 4 | Scope and out-of-scope listed, including files not to touch | In scope, non-goals and do-not-touch paths are listed. |
| 5 | Code ownership stated | Restructuring allowed, or minimal change only. |
| 6 | Effort level chosen, no booster words | An effort level is set; no IMPORTANT, MUST, CRITICAL. |
| 7 | Real time and token limits shown, plus finish fast or use what's available | A wall-time and spend limit and which way to lean, from `AGENTS.md` or the schema's size defaults. |
| 8 | Hard blockers told apart from ordinary obstacles; approvals listed for risky or irreversible actions | Says what to stop and report on, what to push through, and what needs the user's approval. |
| 9 | Relevant context attached, no step scripts unless order matters | Links a cold reader needs, each one existing on the default branch (a file only on this machine doesn't count); decisions already made are listed; no method unless order matters. |
| 10 | Guidance on whether subagents are worth using | When they would pay off, never a requirement. |
| 11 | Verification tools available to the agent | The agent can run every check from its own branch with what it has. Where a check needs more (a merge to the default branch, a secret, a deploy, the user's hands), the ticket says how that step happens and who approves it. |
| 12 | Stale rules removed; every rule says when and why | Each rule in the ticket carries its reason and when it applies. |
| 13 | Final report format defined | What the worker's report contains, readable by someone with little context. |

Optional for unattended runs: how to report a broken task or environment.
