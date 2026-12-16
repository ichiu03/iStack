# Independent cold read: ticket C2

A fresh `claude -p` session in a clean clone (main for A, C2, D; the alfred-v1 branch for B and C1), given only the ticket text and the readiness checklist, read-only tools. Cost reported: $0.30.

**1. Can I start now? Yes.** The spec is complete and nothing blocks it (Depends on: none). GitHub's issue payload separates the close types: `issue.state_reason` is `completed`, `not_planned` or `duplicate`, and `issue.author_association` gives the owner, member or collaborator rule. So the one hard blocker the ticket names doesn't apply. Two things I couldn't confirm read-only, and I'd treat them as push-through, not blockers. First, this clone's `origin` is a local path (`~/iStack`), not GitHub, and the sandbox wouldn't let me check `gh` auth. Second, `actionlint` isn't installed. The ticket allows a YAML parse instead.

**2. Questions for the user**
- **Done criteria / Working setup:** Where does the PR open? `origin` is a local repo, so I'd need to know the GitHub repo name and whether I may push there with `gh`. If I can't reach GitHub, the run can't end at "PR opens" as the ticket says.
- **Done criteria (live runs):** Does the `type:chore` label already exist? #T01, which syncs labels, isn't built. Should the PR's commands create it with `gh label create type:chore --force`?
- **Done criteria (live runs):** Should the test issues be deleted afterwards, or left closed? The repo is public and the ledger will count them later.
- **Done criteria (duplicate check):** What counts as "already has a retro comment"? I'd guess any comment by `github-actions[bot]` whose body starts with `## Retro`. If the user deletes that comment, it would post again.

**3. Readiness score (my own)**
1. Met. The outcome is clear (a retro comment appears on close) and the reason is the ticket-schema dataset.
2. Met. Every criterion can be seen in a live run or a lint.
3. Met. Each criterion names its check, and there's no double-check step.
4. Met. In and out of scope are listed, including `.github/ISSUE_TEMPLATE/` and #T01.
5. Met. "New file only."
6. Met. Effort is low, with no booster words.
7. Met. 45 min, $10, lean "use what's available".
8. Met. Stop if close reasons can't be told apart, push through quirks, and merging needs the user's approval.
9. Met, mostly. `docs/plans/layer-goals.md` is on main. The build plan isn't, but the template is copied into the ticket. "#T01" is a ticket ID, not a real issue link.
10. Met. "Subagents: not worth it."
11. Not met, partly. The plan for the post-merge live runs is explicit. But it doesn't say how the worker reaches GitHub to open the PR, or whether the `type:chore` label exists for those runs.
12. Met. Each decision carries its reason.
13. Met. Two-line result, proof table, files changed, open items, doc notes.

**Total: 12/13**

**4. First three steps**
1. Write `.github/workflows/issue-retro.yml` with these pieces:
   - It triggers on `issues: [closed]` with `permissions: issues: write`.
   - It runs only if all three hold: `state_reason == 'completed'`, a label starting with `type:`, and author association `OWNER`, `MEMBER` or `COLLABORATOR`.
   - One `actions/github-script` step lists the issue's comments, skips if a bot comment starting with `## Retro` exists, and otherwise posts the exact template.
2. Prove the workflow file is valid from the branch: run `actionlint` through its Docker image or a downloaded binary if I can get one, otherwise a YAML parse.
3. Open the PR. Its body will hold the exact `gh` commands for the live checks: create the label, then create and close issues for completed, not planned, duplicate, unlabelled, and reopen plus re-close. Each command reads back the issue's comments. The report marks the four live criteria "pending merge".
