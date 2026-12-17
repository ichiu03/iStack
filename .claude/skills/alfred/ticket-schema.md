# Ticket schema

The one place Alfred's ticket shape is defined for Alfred. It follows the issue form,
`.github/ISSUE_TEMPLATE/ticket.yml`, which wins over this file: same `###` headings in the same
order, same options. When the form changes, change this file and nothing else in Alfred;
`file-drafts.sh` reads only the title and the two label lines below.

The format is lean (`docs/plans/layer-goals.md`, Layer 2): the conductor gets enough to route, the
agent gets enough to work without asking, but no more. The agent gets the ticket plus `AGENTS.md`,
nothing else, so link context rather than pasting it, and state outcomes, not methods. The
conductor derives independence and uncertainty, so don't hand-set them.

## Draft file format

One file per ticket in the drafts folder, named `NN-<slug>.md`. Front matter holds only the title;
the rest is the issue body. Refer to another ticket in the same folder as `#T<NN>` (e.g. `#T01`), in
any order; filing swaps it for the real issue number. `file-drafts.sh` derives labels from the body
sections on the first line (section=label prefix) and adds the fixed labels on the second, which
the form also applies:

Label sections: Type=type, Risk=risk, Complexity=complexity, Size=size
Fixed labels: status:triage

```markdown
---
title: <imperative, names the outcome, e.g. Add rate limit to /login>
---
### Type
<feature | bugfix | refactor | chore | test | docs | research | migration>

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
<Paths, each in backticks.>

### Depends on
<#T01, #123, or none.>

### Risk
<low | medium | high>

### Risk reason
<Which rule in `.istack/risk.yaml` matched. Check every path in Files likely touched against its `paths` lists first, then the areas. The highest match wins; when unsure, go up a level. `file-drafts.sh` refuses a draft whose Risk is below a path rule it matches.>

### Complexity
<low | medium | high>, from the signals in SKILL.md's "Rate complexity". Not size: how much the worker must work out.

### Complexity reason
<The signals present with their points and total, e.g. "B, C, E (3): script, test and prompt; six cases; the user runs it live", or "none (0)".>

### Size
<S | M>. S is under an hour of human work, M is a few hours; anything bigger gets split.

### Blockers and approvals
Stop and report if: <hard blockers>. Push through: <ordinary obstacles>.
Needs the user's approval before: <risky or irreversible actions, or none>.

### Working setup
<Only overrides of `AGENTS.md` (effort, time and spend, subagents, report format). Usually empty.>

### Readiness
Score: <N>/13 against Alfred's readiness checklist. Cold read: <result in one line>.
<details><summary>Item by item</summary>

<13-row table: item, met or not, where it is met (a section here, or the `AGENTS.md` line).>
</details>
```

## Where the defaults live
- `AGENTS.md`: effort, time and spend by size, subagents, report format, verification rules, and
  when to stop and report. Readiness items 6, 7, 10, 12 and 13 are usually met there.
- `.istack/risk.yaml`: risk levels and what each means downstream (review tier, plan approval).
- Size: the form's Size description, repeated above.
