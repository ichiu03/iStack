# Ticket schema (draft)

The one place Alfred's ticket shape is defined. It follows the lean format the user confirmed in
`docs/plans/layer-goals.md` (Layer 2), which wins over this file. The issue form in
`.github/ISSUE_TEMPLATE/` is being built separately; when it lands, this file follows its headings.
Change the shape here and nowhere else; `file-drafts.sh` reads only the title and the
"Label sections:" line below.

What the format is for: the conductor gets enough to route (labels: type, risk, size, plus files
likely touched and depends-on), and the agent gets enough to work without asking, but no more. The
ticket states outcomes, not methods. Independence and uncertainty are derived later by the
conductor, so don't hand-set them. Budget and agent hints are deferred until the ledger shows they
help, and agent capabilities live in the agent registry, never in tickets.

## Draft file format

One file per ticket in the drafts folder, named `NN-<slug>.md`. Front matter holds only the title;
the rest is the issue body. Refer to another ticket in the same folder as `#T<NN>` (e.g. `#T01`), in
any order; filing swaps it for the real issue number. `file-drafts.sh` derives the labels from the
body sections named on this line (section=label prefix), so they are written once:

Label sections: Type=type, Risk=risk, Size=size

```markdown
---
title: <imperative, names the outcome, e.g. Add rate limit to /login>
---
### Type
<feature | bugfix | refactor | chore | test | docs | research>

### Goal
<One or two sentences: the end state someone sees.>

### Why
<What it is for, so the agent can handle cases the done criteria don't cover.>

### Done criteria
<Outcomes and how each is checked, not how to build it.>
- [ ] <Observable outcome>. Check: <the command, test or real run that shows it, runnable by the
  agent from its own branch; if a check needs something the agent can't do alone, such as a merge
  to the default branch or a secret, say how that step happens and who approves it>

### Scope
In: <what is in>.
Out: <what is out, including files or areas not to touch>.

### Decisions already made
<Choices the agent must not re-decide, each with who made it: the user, or Alfred when the user
handed it back. Include code ownership (restructuring allowed, or minimal change only), vision
clashes and how they were settled.>

### Context
<Links, not pasted dumps: files, docs, issues and PRs that exist on the default branch.>

### Files likely touched
<Paths.>

### Depends on
<#T01, #123, or none.>

### Risk
<low | medium | high>, and the reason, from the risk defaults in `docs/plans/layer-goals.md`
(Layer 3), or the project's risk config once it exists.

### Size
<S | M>, from the defaults below.

### Blockers and approvals
Stop and report if: <hard blockers>. Push through: <ordinary obstacles>.
Needs the user's approval before: <risky or irreversible actions, or none>.

### Working setup
<Only what `AGENTS.md` doesn't already say, or overrides of it: effort, time and spend limits and
which way to lean, whether subagents are worth it, report format. Once `AGENTS.md` holds a default,
drop it from here.>

### Readiness
Score: <N>/13 against Alfred's readiness checklist. Cold read: <result in one line>.
<details><summary>Item by item</summary>

<13-row table: item, met or not, where it is met (a section here, or the `AGENTS.md` line).>
</details>
```

## Defaults

Starting values, until `AGENTS.md` and the conductor's config hold them. State them in the
ticket's Working setup when the user hasn't said otherwise.

- **Size.** S: under an hour of human work. M: a few hours. Anything bigger is split.
- **Time and spend.** S: 45 min wall time, $10. M: 2 h, $25. Lean "use what's available" unless
  the ticket is urgent. These are size defaults, not per-ticket budget hints (which Layer 2
  defers); they move to `AGENTS.md` or the conductor's config once one exists.
- **Effort.** low for mechanical edits, medium by default, high for design-heavy work or the
  slow-down areas in `CLAUDE.md`.
- **Subagents.** Not worth it for an S ticket; an Explore agent for wide searches.
- **Report.** Result in two lines, a proof table (criterion, check, pass, fail or inconclusive),
  files changed, anything left open, and doc notes.
- **Blockers.** Stop and report when a criterion looks wrong or impossible, the checks seem flawed,
  or the work needs touching something out of scope. After two failed attempts on one criterion,
  stop and report (the conductor's rule in `docs/plans/layer-goals.md`, Layer 3).
